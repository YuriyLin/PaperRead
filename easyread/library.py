"""文獻庫：一個目錄裡放多篇論文，每篇一個子目錄（目錄名就是 id，取 PDF 的 SHA-256 前 12 位）。"""
from __future__ import annotations

import hashlib
import json
import re
import shutil
import time
from datetime import datetime
from pathlib import Path

from . import page_check, sources
from .i18n import tr
from .log import log
from .passage_search import PassageIndex
from .store import SCHEMA, DataReadError, Workspace, dir_lock, empty_discussion, empty_reader, now_iso, read_json, write_json_atomic



def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class Library:
    def __init__(self, root: Path):
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.passage_index = PassageIndex()

    def ws(self, pid: str) -> Workspace | None:
        if not re.fullmatch(r"[A-Za-z0-9_\-]{4,64}", pid or ""):
            return None
        p = self.root / pid
        return Workspace(p) if (p / "paper.json").exists() else None

    def all(self) -> list[Workspace]:
        return [Workspace(p) for p in sorted(self.root.iterdir()) if p.is_dir() and not p.name.startswith(".") and (p / "paper.json").exists()]

    # ---------- 清單摘要 ----------
    def summary(self, ws: Workspace) -> dict:
        paper = ws.load("paper") or {}
        meta = dict(paper.get("meta", {}))
        item = ws.load("item") or {}
        ov = item.get("meta_override") or {}
        meta.update({k: v for k, v in ov.items() if v or k == "doi"})
        if "title_zh" in ov and "short_zh" not in ov:
            meta["short_zh"] = _derive_short(meta.get("title_zh", ""))
        reader = ws.load("reader") or {}
        disc = ws.load("discussion") or {}
        job = ws.load("job") or {}
        overview = ws.load("overview")
        tr = paper.get("translation", {})
        if tr.get("done_pages") and not tr.get("gaps_checked"):  # 舊版本誤記成已譯的空頁改回沒譯（#55），每篇只查一次
            try:
                if page_check.repair_done(ws):
                    tr = (ws.load("paper") or {}).get("translation", {})
            except OSError:
                log.exception("核對已譯頁失敗 %s", ws.id)
        notes = [n for n in reader.get("notes", {}).values() if not n.get("deleted")]
        replied = {e.get("reply_to") for e in disc.get("entries", []) if e.get("reply_to")}
        blocks = paper.get("blocks", [])
        abs_parts = [
            (b.get("zh") or b.get("en") or "").strip()
            for b in blocks
            if b.get("role") == "abstract" and b.get("type") != "heading" and (b.get("zh") or b.get("en") or "").strip()
        ]
        if not abs_parts:
            for idx, b in enumerate(blocks[:-1]):
                if b.get("type") == "heading" and (b.get("role") == "abstract" or str(b.get("en") or "").strip().lower() == "abstract"):
                    nxt = blocks[idx + 1]
                    if nxt.get("type") == "para" and (nxt.get("zh") or nxt.get("en") or "").strip():
                        abs_parts = [(nxt.get("zh") or nxt.get("en") or "").strip()]
                        break
        abstract = "\n".join(abs_parts) or meta.get("abstract_en", "")
        return {
            "id": ws.id,
            "title_zh": meta.get("title_zh", ""), "title_en": meta.get("title_en", ""), "short_zh": meta.get("short_zh", ""), "target": meta.get("target", ""),
            "authors": meta.get("authors", ""), "affiliation": meta.get("affiliation", ""),
            "year": meta.get("year") or _year(meta.get("date", "")), "date": meta.get("date", ""),
            "venue": meta.get("venue", ""), "arxiv": meta.get("arxiv", ""), "url": _link(meta), "doi": meta.get("doi", ""),
            "pages": meta.get("page_count", 0), "done_pages": len(tr.get("done_pages", [])), "en_pages": len(tr.get("en_pages", [])),
            "pending_boundaries": len(tr.get("boundary_pending", [])),
            "todo": _todo(meta.get("page_count", 0), tr),
            "parsed_blocks": len(paper.get("blocks") or []),
            "abstract": abstract,
            "overview": overview if isinstance(overview, dict) and overview.get("about") else None,
            "meta_override": item.get("meta_override") or {},
            "tags": item.get("tags", []), "status": item.get("status", "unread"), "starred": bool(item.get("starred")),
            "archived": bool(item.get("archived")),
            "interested": bool(item.get("interested")), "reading_plan": item.get("reading_plan") or {},
            "paper_ref": item.get("paper_ref", ""),
            "manual_order": item.get("manual_order", 0), "openalex_id": meta.get("openalex_id", ""),
            "added": item.get("added", ""), "last_opened": item.get("last_opened", ""),
            "progress": (reader.get("progress") or {}).get("ratio", 0),
            "notes": len([n for n in notes if n.get("kind") != "highlight"]),
            "highlights": len([n for n in notes if n.get("kind") == "highlight"]),
            "open_questions": len([n for n in notes if n.get("kind") == "question" and n["id"] not in replied]),
            "discussions": len(disc.get("entries", [])),
            "has_paper_note": bool((reader.get("paper_note") or {}).get("body")),
            "job": {k: job.get(k) for k in ("type", "state", "message", "done", "total", "updated", "error", "failed", "boundary_failed", "scope", "read", "model", "target", "pages", "cap_check", "page_cap", "usage", "usage_total")} if job else None,
            "thumb": f"/p/{ws.id}/pages/page-001.webp" if (ws.root / "pages" / "page-001.webp").exists() else "",
        }

    def list(self) -> list[dict]:
        items = []
        for ws in self.all():
            try:
                items.append(self.summary(ws))
            except DataReadError as e:
                # Keep the entry visible without treating unreadable notes as
                # empty data, and without blocking unrelated papers.
                msg = tr("無法讀取資料檔案：{path}；已保留原檔案，請稍後重試或手動檢查", path=str(e.path))
                items.append({"id": ws.id, "title_en": ws.id, "tags": [], "status": "unread", "load_error": msg})
        return items

    # ---------- 匯入 ----------
    def create_from_pdf(self, data: bytes, filename: str, meta: dict | None = None) -> tuple[Workspace, bool]:
        """建目錄、落 PDF 和空資料檔案。渲染原頁、抽文字放到背景任務裡做。返回 (目錄, 是否新增)。"""
        if not data.startswith(b"%PDF"):
            raise ValueError(tr("不是 PDF 檔案"))
        digest = sha256_bytes(data)
        return self._create_pdf(digest, filename, meta, data=data)

    def import_pdf_path(self, source: str | Path, meta: dict | None = None, *, link: bool = False) -> tuple[Workspace, bool]:
        """Import a local PDF. Duplicate imports never change existing storage."""
        if not link:
            source = Path(source).expanduser()
            return self.create_from_pdf(source.read_bytes(), source.name, meta)
        source, digest = self._linked_pdf(source)
        return self._create_pdf(digest, source.name, meta, linked=source)

    def _linked_pdf(self, source: str | Path) -> tuple[Path, str]:
        if re.match(r"^[A-Za-z][A-Za-z0-9+.-]*://", str(source)):
            raise ValueError(tr("連結匯入僅支援本機 PDF 檔案"))
        path = Path(source).expanduser().resolve()
        if path.is_relative_to(self.root):
            raise ValueError(tr("連結的 PDF 必須在 PaperRead 文獻庫之外"))
        if not path.is_file():
            raise ValueError(tr("PDF 不存在或無法讀取：{path}", path=str(path)))
        try:
            return path, _pdf_digest(path)
        except OSError:
            raise ValueError(tr("PDF 不存在或無法讀取：{path}", path=str(path))) from None

    def convert_pdf_to_link(self, pid: str, source: str | Path, *, remove_copy: bool = False) -> Workspace:
        """Replace an equal stored PDF with an external reference."""
        ws = self.ws(pid)
        if not ws:
            raise KeyError(pid)
        source, digest = self._linked_pdf(source)
        with dir_lock(ws.root):
            paper = ws.load("paper")
            meta = paper.setdefault("meta", {})
            if digest[:12] != pid or meta.get("source_sha256") != digest:
                raise ValueError(tr("PDF 內容不同，無法轉換為連結"))
            copied = ws.root / "source.pdf"
            if copied.is_symlink():
                raise ValueError(tr("僅支援轉換文獻庫中的一般 PDF 複本"))
            if copied.exists() and (not copied.is_file() or _pdf_digest(copied) != digest):
                raise ValueError(tr("PDF 內容不同，無法轉換為連結"))
            if copied.exists() and not remove_copy:
                raise ValueError(tr("轉換為連結需要明確允許刪除文獻庫中的 PDF 複本"))
            if not copied.exists() and not meta.get("source_pdf_path"):
                raise ValueError(tr("僅支援轉換文獻庫中的一般 PDF 複本"))
            meta["source_pdf_path"] = str(source)
            write_json_atomic(ws.paper_path, paper)
            copied.unlink(missing_ok=True)
        return ws

    def _create_pdf(self, digest: str, filename: str, meta: dict | None, *, data: bytes | None = None,
                    linked: Path | None = None) -> tuple[Workspace, bool]:
        pid = digest[:12]
        ws = Workspace(self.root / pid)
        if (ws.root / "paper.json").exists():
            return ws, False
        ws.root.mkdir(parents=True, exist_ok=True)
        if linked is None:
            (ws.root / "source.pdf").write_bytes(data)
        base_meta = {"title_zh": "", "title_en": "", "authors": "", "source": filename, "source_sha256": digest, "pdf": "source.pdf"}
        base_meta.update(meta or {})
        base_meta.update(source_sha256=digest, pdf="source.pdf")
        base_meta.pop("source_pdf_path", None)
        if linked is not None:
            base_meta["source_pdf_path"] = str(linked)
        if not base_meta.get("title_en"):
            base_meta["title_en"] = _pdf_title(linked or ws.root / "source.pdf") or Path(filename).stem
        write_json_atomic(ws.paper_path, {
            "schema": SCHEMA, "meta": base_meta,
            "translation": {"scope": "未開始", "done_pages": [], "note": ""},  # i18n-ok 存進 paper.json
            "glossary": [], "references": [], "blocks": [],
        })
        write_json_atomic(ws.discussion_path, empty_discussion())
        write_json_atomic(ws.reader_path, empty_reader())
        write_json_atomic(ws.item_path, {"added": now_iso(), "tags": [], "status": "unread", "starred": False})
        return ws, True

    def fetch(self, ref: str) -> tuple[bytes, str, dict]:
        """連結、arXiv 編號、DOI、標題 → (PDF, 檔名, 後設資料)。見 sources.py。"""
        try:
            return sources.fetch(ref)
        except sources.SourceError as e:
            log.warning("匯入失敗 %s：%s", ref[:200], e)  # 使用者說「某個連結導不進來」時能查到原因
            raise

    def trash(self, pid: str) -> Path:
        ws = self.ws(pid)
        if not ws:
            raise KeyError(pid)
        dest = self.root / ".trash" / f"{pid}-{datetime.now():%Y%m%d%H%M%S}"
        dest.parent.mkdir(exist_ok=True)
        # 只整體改名，不用 shutil.move：改名失敗時它會退回「複製再刪」，刪到一半出錯就剩半個目錄。
        # 剛取消的翻譯要零點幾秒才停下（Claude Code 行程的工作目錄就在這裡），多等幾次
        for attempt in range(20):
            try:
                ws.root.rename(dest)
                return dest
            except PermissionError:
                if attempt == 19:
                    raise ValueError(tr("這篇論文的檔案還被佔用著（可能正在翻譯或產生圖片），等幾秒再刪")) from None
                time.sleep(0.25)
        return dest

    def find_by_sha(self, digest: str) -> Workspace | None:
        return self.ws(digest[:12])


def _todo(total: int, tr: dict) -> str:
    """還沒譯的頁，寫成 "3-5,9"（選頁翻譯用）。只讀原文整理過、沒譯的頁也算沒譯。"""
    done = set(tr.get("done_pages", [])) - set(tr.get("en_pages", []))
    out = []
    for n in range(1, (total or 0) + 1):
        if n in done:
            continue
        if out and out[-1][1] == n - 1:
            out[-1][1] = n
        else:
            out.append([n, n])
    return ",".join(str(a) if a == b else f"{a}-{b}" for a, b in out)


def _year(date: str) -> str:
    m = re.search(r"(19|20)\d{2}", date or "")
    return m.group(0) if m else ""


def _pdf_title(path: Path) -> str:
    try:
        import pypdf
        t = (pypdf.PdfReader(str(path)).metadata or {}).get("/Title", "") or ""
        return str(t).strip()
    except Exception:  # noqa: BLE001
        return ""


def _pdf_digest(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        header = stream.read(4)
        if header != b"%PDF":
            raise ValueError(tr("不是 PDF 檔案"))
        digest.update(header)
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def migrate_folder(src: Path, lib: Library) -> Workspace:
    """把舊版技能生成的「xxx-共讀」目錄搬進文獻庫。"""
    src = Path(src)
    data = (src / "source.pdf").read_bytes()
    pid = sha256_bytes(data)[:12]
    dest = lib.root / pid
    if not dest.exists():
        shutil.copytree(src, dest, ignore=shutil.ignore_patterns("server.json", "*.html", "開啟共讀.cmd", ".write.lock"))  # i18n-ok 舊版檔名
    ws = Workspace(dest)
    if not ws.item_path.exists():
        write_json_atomic(ws.item_path, {"added": now_iso(), "tags": [], "status": "reading", "starred": False})
    reader = read_json(ws.reader_path, {}) or {}
    reader.setdefault("paper_note", {})
    write_json_atomic(ws.reader_path, reader)
    return ws



def _derive_short(title: str, is_zh: bool = True) -> str:
    """由完整標題提取適合標籤與頂欄展示的短標題。"""
    if not title:
        return ""
    max_len = 16 if is_zh else 36
    for sep in ("：", ": "):  # i18n-ok: punctuation parsing
        if sep in title:
            first = title.split(sep, 1)[0].strip()
            if first and len(first) <= max_len:
                return first
    for sep in ("？", "?", "——", " - "):  # i18n-ok: punctuation parsing
        if sep in title:
            parts = [p.strip() for p in title.split(sep) if p.strip()]
            if len(parts) > 1 and len(parts[1]) <= max_len:
                return parts[1]
            if parts and len(parts[0]) <= max_len:
                return parts[0]
    return title if len(title) <= max_len else (title[:max_len - 1] + "…")


def _link(meta: dict) -> str:
    """論文主頁連結：填了就用；否則由 arXiv 編號或 DOI 推出來。"""
    if meta.get("url"):
        return meta["url"]
    m = sources.ARXIV_RE.search(meta.get("arxiv") or meta.get("source") or "")
    if m and (meta.get("arxiv") or re.fullmatch(r"\d{4}\.\d{4,5}(v\d+)?\.pdf", meta.get("source") or "")):
        aid = re.sub(r"v\d+$", "", m.group(1))  # f-string 裡不能有反斜槓（Python 3.10/3.11）
        return f"https://arxiv.org/abs/{aid}"
    return f"https://doi.org/{meta['doi']}" if meta.get("doi") else ""

if __name__ == "__main__":  # 除錯用：列印庫摘要
    import sys
    print(json.dumps(Library(Path(sys.argv[1])).list(), ensure_ascii=False, indent=1))
