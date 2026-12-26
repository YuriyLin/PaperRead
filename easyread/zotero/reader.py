"""讀 Zotero 的資料庫：先複製一份再讀，不碰 Zotero 自己的檔案，Zotero 開著也能讀。

讀出來的是一條條「條目」（論文、書、報告……，或者沒有父條目、單獨放著的 PDF），每條帶：
後設資料、所在分類的路徑、手動加的標籤、要匯入的 PDF 檔案。回收桶裡的不算。
分類路徑用「/」連起來（和 EasyRead 的分類層級一樣）；群組文獻庫的分類放在群組名下面。"""
from __future__ import annotations

import re
import shutil
import sqlite3
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

from ..i18n import tr
from . import locate

SKIP_TYPES = ("attachment", "note", "annotation")
VENUE_FIELDS = ("publicationTitle", "proceedingsTitle", "conferenceName", "bookTitle", "repository", "university", "institution", "publisher", "websiteTitle")
ARXIV = re.compile(r"(?:arxiv[:/ ]\s*|abs/|pdf/)(\d{4}\.\d{4,5})(v\d+)?", re.I)


@dataclass
class Entry:
    key: str
    meta: dict
    added: str = ""                                          # Zotero 里加進來的時間（ISO）
    cats: list[str] = field(default_factory=list)            # 分類路徑
    tags: list[str] = field(default_factory=list)            # 手動標籤
    pdf: Path | None = None
    missing: str = ""                                        # 沒有 PDF 的原因：「無 PDF 附件」或找不到的檔案路徑


@dataclass
class Snapshot:
    entries: list[Entry]
    collections: list[str]                                   # 全部分類路徑（含空分類），按 Zotero 裡的樹序
    from_backup: bool = False                                # 資料庫被佔用，讀的是 Zotero 的自動備份


def _copy(data_dir: Path, tmp: Path) -> tuple[Path, bool]:
    """複製資料庫到暫存目錄。複製失敗或副本打不開（Zotero 正在寫）就退到 zotero.sqlite.bak。"""
    for name, backup in ((locate.DB, False), (locate.DB + ".bak", True)):
        src = data_dir / name
        if not src.is_file():
            continue
        dst = tmp / name
        try:
            shutil.copyfile(src, dst)
            con = sqlite3.connect(f"file:{dst.as_posix()}?mode=ro", uri=True)
            con.execute("SELECT count(*) FROM items").fetchone()
            con.close()
            return dst, backup
        except (OSError, sqlite3.Error):
            continue
    raise ValueError(tr("無法讀取 Zotero 的資料庫。請先關閉 Zotero 再試。"))


def _date(raw: str) -> tuple[str, str]:
    """Zotero 存成「2021-06-00 June 2021」：前半是規範日期（不知道的部分是 00）。返回 (日期, 年份)。"""
    m = re.match(r"(\d{4})-(\d{2})-(\d{2})", raw or "")
    if not m:
        y = re.search(r"(1[89]|20)\d{2}", raw or "")
        return (raw or "").strip(), y.group(0) if y else ""
    y, mo, d = m.groups()
    date = y if mo == "00" else f"{y}-{mo}" if d == "00" else f"{y}-{mo}-{d}"
    return ("" if y == "0000" else date), ("" if y == "0000" else y)


def _author(first: str, last: str, mode: int) -> str:
    return (last or "").strip() if mode == 1 or not first else f"{first.strip()} {last.strip()}".strip()


def _meta(fields: dict, authors: list[str], type_name: str) -> dict:
    date, year = _date(fields.get("date", ""))
    m = ARXIV.search(" ".join(fields.get(k, "") for k in ("archiveID", "url", "extra", "number")))
    meta = {
        "title_en": fields.get("title", "").strip(),
        "authors": ", ".join(a for a in authors if a),
        "date": date, "year": year,
        "venue": next((fields[k].strip() for k in VENUE_FIELDS if fields.get(k, "").strip()), ""),
        "doi": re.sub(r"^(https?://(dx\.)?doi\.org/|doi:\s*)", "", fields.get("DOI", "").strip(), flags=re.I),
        "url": fields.get("url", "").strip(),
        "abstract_en": fields.get("abstractNote", "").strip(),
        "arxiv": f"arXiv:{m.group(1)}" if m else "",
        "zotero_type": type_name,
    }
    return {k: v for k, v in meta.items() if v}


def _iso(stamp: str) -> str:
    """Zotero 的 dateAdded 是 UTC 的「2023-01-02 03:04:05」。"""
    return stamp.replace(" ", "T") + "+00:00" if re.match(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$", stamp or "") else ""


def _pdf_path(data_dir: Path, base: str, att_key: str, link_mode: int, path: str) -> Path | None:
    if not path:
        return None
    if path.startswith("storage:"):  # 匯入到 Zotero 裡的檔案
        return data_dir / "storage" / att_key / path[len("storage:"):]
    if path.startswith("attachments:"):  # 連結的檔案，相對「連結附件根目錄」
        return Path(base) / path[len("attachments:"):] if base else None
    return Path(path) if link_mode == 2 else None


def read(data_dir: str | Path, base: str = "") -> Snapshot:
    data_dir = locate.resolve(str(data_dir))
    with tempfile.TemporaryDirectory(prefix="easyread-zotero-") as tmp:
        db, backup = _copy(data_dir, Path(tmp))
        con = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True)
        try:
            return _read(con, data_dir, base, backup)
        finally:
            con.close()


def _has(con, table: str) -> bool:
    return bool(con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone())


def _read(con: sqlite3.Connection, data_dir: Path, base: str, backup: bool) -> Snapshot:
    q = lambda sql, *a: con.execute(sql, a).fetchall()  # noqa: E731
    deleted = {r[0] for r in q("SELECT itemID FROM deletedItems")} if _has(con, "deletedItems") else set()
    dead_cols = {r[0] for r in q("SELECT collectionID FROM deletedCollections")} if _has(con, "deletedCollections") else set()
    fields_table = "fieldsCombined" if _has(con, "fieldsCombined") else "fields"
    groups = {lib: name for lib, name in q("SELECT libraryID, name FROM groups")} if _has(con, "groups") else {}

    # 分類：拼出完整路徑；群組庫的放在群組名下面。名字裡的「/」換成全形，免得被當成層級
    cols = {cid: (name, parent, lib) for cid, name, parent, lib in q("SELECT collectionID, collectionName, parentCollectionID, libraryID FROM collections")}
    paths: dict[int, str] = {}

    def col_path(cid: int) -> str:
        if cid not in paths:
            name, parent, lib = cols[cid]
            name = (name or "").strip().replace("/", "／") or "?"
            head = col_path(parent) if parent in cols else groups.get(lib, "").replace("/", "／")
            paths[cid] = f"{head}/{name}" if head else name
        return paths[cid]

    def alive(cid: int) -> bool:
        while cid in cols:
            if cid in dead_cols:
                return False
            cid = cols[cid][1]
        return True
    live = sorted((c for c in cols if alive(c)), key=lambda c: col_path(c).lower())
    in_col: dict[int, list[str]] = {}
    for cid, iid in q("SELECT collectionID, itemID FROM collectionItems"):
        if cid in live:
            in_col.setdefault(iid, []).append(col_path(cid))

    tags: dict[int, list[str]] = {}
    for iid, name, kind in q("SELECT it.itemID, t.name, it.type FROM itemTags it JOIN tags t USING(tagID)"):
        if kind == 0 and (name or "").strip():  # 只要手動標籤；自動標籤（type 1）多半是資料庫抓來的關鍵詞
            tags.setdefault(iid, []).append(name.strip())

    values: dict[int, dict] = {}
    for iid, fname, value in q(f"SELECT d.itemID, f.fieldName, v.value FROM itemData d JOIN {fields_table} f USING(fieldID) JOIN itemDataValues v USING(valueID)"):
        values.setdefault(iid, {})[fname] = str(value)
    creators: dict[int, list[tuple[str, str]]] = {}
    for iid, first, last, mode, ctype in q("SELECT ic.itemID, c.firstName, c.lastName, c.fieldMode, ct.creatorType FROM itemCreators ic "
                                           "JOIN creators c USING(creatorID) JOIN creatorTypes ct USING(creatorTypeID) ORDER BY ic.itemID, ic.orderIndex"):
        creators.setdefault(iid, []).append((ctype, _author(first, last, mode)))

    # 每個條目的第一個 PDF（按加入時間）；沒有父條目的 PDF 自己算一條
    pdfs: dict[int, tuple] = {}
    lone = []
    for iid, parent, mode, path, key, added in q("SELECT ia.itemID, ia.parentItemID, ia.linkMode, ia.path, i.key, i.dateAdded FROM itemAttachments ia "
                                                 "JOIN items i USING(itemID) WHERE ia.contentType = 'application/pdf' ORDER BY i.dateAdded"):
        if iid in deleted:
            continue
        att = (_pdf_path(data_dir, base, key, mode, path or ""), path or "")
        if parent is None:
            lone.append((iid, key, added, att))
        elif parent not in pdfs:
            pdfs[parent] = att

    def entry(iid: int, key: str, added: str, type_name: str, att) -> Entry:
        ppl = creators.get(iid, [])
        authors = [n for t, n in ppl if t == "author"] or [n for _, n in ppl]
        e = Entry(key=key, meta=_meta(values.get(iid, {}), authors, type_name), added=_iso(added),
                  cats=sorted(set(in_col.get(iid, []))), tags=sorted(set(tags.get(iid, []))))
        if not att:
            e.missing = tr("沒有 PDF 附件")
        elif att[0] and att[0].is_file():
            e.pdf = att[0]
        else:
            e.missing = str(att[0] or att[1])
        return e

    entries = []
    for iid, key, added, type_name in q("SELECT i.itemID, i.key, i.dateAdded, t.typeName FROM items i JOIN itemTypes t USING(itemTypeID) ORDER BY i.dateAdded"):
        if iid in deleted or type_name in SKIP_TYPES:
            continue
        entries.append(entry(iid, key, added, type_name, pdfs.get(iid)))
    for iid, key, added, att in lone:
        e = entry(iid, key, added, "attachment", att)
        if e.pdf and not e.meta.get("title_en"):
            e.meta["title_en"] = e.pdf.stem
        entries.append(e)
    return Snapshot(entries=entries, collections=[col_path(c) for c in live], from_backup=backup)
