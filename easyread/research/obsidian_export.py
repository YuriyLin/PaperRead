"""Safe, repeatable multi-file exports for an Obsidian research vault."""
from __future__ import annotations

import base64
import io
import json
import os
import re
import time
import zipfile
from pathlib import Path

from .. import i18n
from .store import atomic_replace, sha256_text, vault_path


EXPORT_FOLDERS = {
    "analysis": "01-論文分析",
    "mindmap": "02-心智圖",
    "annotations": "03-閱讀標註",
    "deep-analysis": "04-論文深度剖析",
    "comparison": "05-跨論文比較",
    "summary": "06-論文摘要",
}
PT_BR_EXPORT_FOLDERS = {
    "analysis": "01-Analise-de-Artigos",
    "mindmap": "02-Mapas-Mentais",
    "annotations": "03-Anotacoes-de-Leitura",
    "deep-analysis": "04-Analise-Profunda",
    "comparison": "05-Comparacao-entre-Artigos",
    "summary": "06-Resumos-de-Artigos",
}


def export_folders(lang: str | None = None) -> dict[str, str]:
    return PT_BR_EXPORT_FOLDERS if (lang or i18n.lang()) == "pt-BR" else EXPORT_FOLDERS


def _msg(zh: str, pt_br: str) -> str:
    return pt_br if i18n.lang() == "pt-BR" else zh
MANAGED_START = "<!-- paperread:managed:start -->"
MANAGED_END = "<!-- paperread:managed:end -->"
INDEX_NAME = ".paperread-index.json"
MAX_DOCUMENTS = 32
MAX_DOCUMENT_SIZE = 2_000_000


def _index_path(root: Path) -> Path:
    return root / "Research" / INDEX_NAME


def _load_index(root: Path) -> dict:
    path = _index_path(root)
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
        return value if isinstance(value, dict) and isinstance(value.get("documents"), dict) else {"version": 1, "documents": {}}
    except (OSError, UnicodeError, json.JSONDecodeError):
        return {"version": 1, "documents": {}}


def _safe_title(value: str, fallback: str) -> str:
    title = re.sub(r"[\r\n\t]+", " ", str(value or ""))
    title = re.sub(r"[<>:\"/\\|?*\x00-\x1f]", "-", title).strip(" .-")
    title = re.sub(r"\s+", " ", title)
    if len(title) > 80:
        title = (title[:80].rsplit(" ", 1)[0] or title[:80]).strip(" .-")
    if not title:
        title = fallback
    if title.upper() in {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}:
        title = "_" + title
    return title


def _safe_subfolder(value: str) -> Path | None:
    """Allow safe multi-level subfolder path without accepting path traversal."""
    raw = str(value or "").strip()
    if not raw:
        return None
    parts = [p.strip() for p in re.split(r"[/\\]+", raw) if p.strip()]
    for p in parts:
        if p in {".", ".."} or not p:
            raise ValueError("匯出資料夾名稱不受支援。")  # i18n-ok: export validation message is fixed Traditional Chinese.
    safe_parts = [_safe_title(p, "Folder") for p in parts]
    return Path(*safe_parts) if safe_parts else None


def _relative(root: Path, path: Path) -> str:
    return os.path.relpath(os.path.realpath(path), os.path.realpath(root)).replace(os.sep, "/")


def _contained_file(root: Path, raw_path: str) -> Path | None:
    """Resolve an index path only when it remains inside the configured Vault."""
    if not raw_path or Path(raw_path).is_absolute():
        return None
    candidate = root / raw_path
    try:
        root_real = os.path.realpath(os.fspath(root))
        candidate_real = os.path.realpath(os.fspath(candidate))
        if os.path.normcase(os.path.commonpath([root_real, candidate_real])) != os.path.normcase(root_real):
            return None
    except ValueError:
        return None
    resolved = Path(candidate_real)
    return resolved if resolved.suffix.lower() == ".md" else None


def _read_research_id(path: Path) -> str:
    try:
        text = path.read_text(encoding="utf-8-sig")
    except (OSError, UnicodeError):
        return ""
    match = re.search(r"(?m)^research_id:\s*[\"']?([^\"'\s]+)", text[:12000])
    return match.group(1) if match else ""


def _existing_path(root: Path, identity: str, index: dict) -> Path | None:
    entry = index.get("documents", {}).get(identity) or {}
    candidate = _contained_file(root, str(entry.get("path") or ""))
    if candidate and candidate.is_file() and _read_research_id(candidate) == identity:
        return candidate
    research = root / "Research"
    if research.is_dir():
        for path in research.rglob("*.md"):
            if _read_research_id(path) == identity:
                return path
    return None


def _identity(doc: dict) -> str:
    raw = str(doc.get("id") or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9:_-]{1,180}", raw):
        raise ValueError(_msg("匯出資料缺少有效的穩定 ID。", "Um item de exportação está sem ID estável válido."))  # i18n-ok
    return raw


def _links_for(doc: dict, paths: dict[str, str]) -> list[str]:
    links = []
    for target in doc.get("links") or []:
        rel = paths.get(str(target))
        if rel:
            links.append(f"[[{Path(rel).with_suffix('').as_posix()}]]")
    return list(dict.fromkeys(links))


def _managed_body(doc: dict, paths: dict[str, str]) -> str:
    body = str(doc.get("body") or "").strip()
    default_title = _msg("未命名研究筆記", "Nota de pesquisa sem título")
    title = re.sub(r"[\r\n]+", " ", str(doc.get("title") or default_title)).strip() or default_title
    links = _links_for(doc, paths)
    parts = [f"# {title}"]
    if body:
        parts.extend(["", body])
    if links:
        parts.extend(["", _msg("## 相關筆記", "## Notas relacionadas"), "", *[f"- {link}" for link in links]])
    return "\n".join(parts).rstrip()


def _frontmatter(doc: dict, identity: str) -> str:
    kind = str(doc.get("kind") or "analysis")
    paper_id = str(doc.get("paper_id") or "")
    default_title = _msg("未命名研究筆記", "Nota de pesquisa sem título")
    title = re.sub(r"[\r\n]+", " ", str(doc.get("title") or default_title)).strip() or default_title
    def quote(value: str) -> str:
        return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'
    lines = ["---", f"research_id: {quote(identity)}", f"type: {quote(kind)}", 'schema_version: "2"']
    if paper_id:
        lines.append(f"paper_id: {quote(paper_id)}")
    lines.append(f"title: {quote(title)}")
    lines.extend(["---", ""])
    return "\n".join(lines)


def _render_new(doc: dict, identity: str, paths: dict[str, str]) -> str:
    return _frontmatter(doc, identity) + MANAGED_START + "\n" + _managed_body(doc, paths) + "\n" + MANAGED_END + "\n"


def _merge_existing(existing: str, generated: str) -> str | None:
    start = existing.find(MANAGED_START)
    end = existing.find(MANAGED_END, start + len(MANAGED_START)) if start >= 0 else -1
    if start < 0 or end < 0:
        return None
    managed_start = generated.find(MANAGED_START)
    managed_end = generated.find(MANAGED_END, managed_start + len(MANAGED_START))
    if managed_start < 0 or managed_end < 0:
        return None
    return existing[:start] + generated[managed_start:managed_end + len(MANAGED_END)] + existing[end + len(MANAGED_END):]


def _plan(root: Path, documents: list[dict], index: dict) -> tuple[list[dict], dict[str, str]]:
    paths: dict[str, str] = {}
    planned = []
    used = set()
    folders = export_folders()
    for doc in documents:
        identity = _identity(doc)
        kind = str(doc.get("kind") or "")
        if kind not in folders:
            raise ValueError(_msg("匯出資料類型不受支援。", "Tipo de dado não suportado para exportação."))  # i18n-ok
        body = str(doc.get("body") or "")
        if len(body.encode("utf-8")) > MAX_DOCUMENT_SIZE:
            raise ValueError(_msg("單一匯出檔案過大，請拆分後再匯出。", "Um arquivo exportado é grande demais. Divida antes de exportar."))  # i18n-ok
        folder = root / "Research" / folders[kind]
        subfolder = _safe_subfolder(doc.get("subfolder"))
        if subfolder:
            folder /= subfolder
        filename = _safe_title(str(doc.get("filename") or doc.get("title") or ""), kind) + ".md"
        desired = folder / filename
        existing = _existing_path(root, identity, index)
        if desired.is_file() and _read_research_id(desired) == identity:
            existing = desired
        if existing:
            rel = _relative(root, existing)
        else:
            candidate = desired
            if candidate.exists() and identity not in used:
                candidate = candidate.with_name(candidate.stem + "-" + identity.replace(":", "-")[-12:] + candidate.suffix)
            rel = _relative(root, candidate)
        if rel in used:
            raise ValueError(_msg("同一匯出中出現重複的檔案位置。", "A exportação contém caminhos de arquivo duplicados."))  # i18n-ok
        used.add(rel)
        paths[identity] = rel
        planned.append({"doc": doc, "id": identity, "path": rel, "existing": existing})
    return planned, paths


def _render(planned: list[dict], paths: dict[str, str]) -> list[dict]:
    output = []
    for item in planned:
        doc, identity = item["doc"], item["id"]
        generated = _render_new(doc, identity, paths)
        existing = item["existing"]
        current = existing.read_text(encoding="utf-8-sig") if existing else ""
        content = generated if not current else _merge_existing(current, generated)
        output.append({**item, "generated": generated, "current": current, "content": content})
    return output


def _index_payload(index: dict, rendered: list[dict]) -> dict:
    docs = dict(index.get("documents") or {})
    now = time.time()
    for item in rendered:
        doc = item["doc"]
        docs[item["id"]] = {"path": item["path"], "kind": doc.get("kind"), "title": doc.get("title") or "", "updated_at": now}
    return {"version": 1, "documents": docs}


def register_document(root: Path, identity: str, kind: str, title: str, path: str) -> None:
    """Record a note written by the proposal workflow in the shared export index."""
    if not re.fullmatch(r"[A-Za-z0-9:_-]{1,180}", str(identity or "")):
        return
    safe_path = _contained_file(root, str(path))
    if safe_path is None:
        return
    index = _load_index(root)
    documents = dict(index.get("documents") or {})
    documents[str(identity)] = {"path": _relative(root, safe_path), "kind": str(kind or ""),
                                "title": str(title or ""), "updated_at": time.time()}
    destination = _index_path(root)
    destination.parent.mkdir(parents=True, exist_ok=True)
    atomic_replace(destination, (json.dumps({"version": 1, "documents": documents}, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))


def _validate_documents(value) -> list[dict]:
    if not isinstance(value, list) or not value or len(value) > MAX_DOCUMENTS:
        raise ValueError(_msg("請至少選擇一項匯出內容。", "Selecione pelo menos um item para exportar."))  # i18n-ok
    documents = [item for item in value if isinstance(item, dict)]
    if not documents:
        raise ValueError(_msg("請至少選擇一項匯出內容。", "Selecione pelo menos um item para exportar."))  # i18n-ok
    return documents


def export_to_vault(documents: list[dict]) -> dict:
    root = vault_path()
    if root is None:
        raise ValueError(_msg("請先設定 Obsidian Vault 資料夾。", "Configure a pasta do Obsidian Vault primeiro."))  # i18n-ok
    docs = _validate_documents(documents)
    index = _load_index(root)
    planned, paths = _plan(root, docs, index)
    rendered = _render(planned, paths)
    blocked = [{"id": item["id"], "path": item["path"], "reason": "existing_note_without_managed_block"}
               for item in rendered if item["content"] is None]
    if blocked:
        return {"written": [], "updated": [], "conflicts": blocked, "index": _relative(root, _index_path(root))}
    written, updated, conflicts = [], [], []
    for item in rendered:
        destination = root / item["path"]
        destination.parent.mkdir(parents=True, exist_ok=True)
        atomic_replace(destination, item["content"].encode("utf-8"))
        (updated if item["current"] else written).append(item["path"])
        doc = item["doc"]
        raw_attachments = doc.get("attachments")
        if isinstance(raw_attachments, list):
            attachments = [att for att in raw_attachments if isinstance(att, dict)]
        elif isinstance(doc.get("attachment"), dict):
            attachments = [doc["attachment"]]
        else:
            attachments = []
        for att in attachments:
            if att.get("content_base64"):
                raw_att_name = str(att.get("filename") or "image.png").replace("\\", "/")
                att_parts = [p.strip() for p in raw_att_name.split("/") if p.strip()]
                if any(p in {".", ".."} for p in att_parts):
                    continue
                safe_att_path = Path(*[_safe_title(p, "attachment") for p in att_parts])
                att_dest = destination.parent / safe_att_path
                att_dest.parent.mkdir(parents=True, exist_ok=True)
                try:
                    att_data = base64.b64decode(att["content_base64"])
                    atomic_replace(att_dest, att_data)
                except Exception:
                    pass
        if doc.get("image_base64") and not attachments:
            img_name = destination.with_suffix(".png").name
            try:
                img_data = base64.b64decode(doc["image_base64"])
                atomic_replace(destination.parent / img_name, img_data)
            except Exception:
                pass
    index_data = _index_payload(index, rendered)
    index_path = _index_path(root)
    index_path.parent.mkdir(parents=True, exist_ok=True)
    atomic_replace(index_path, (json.dumps(index_data, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    return {"written": written, "updated": updated, "conflicts": conflicts, "index": _relative(root, _index_path(root))}


def export_zip(documents: list[dict]) -> dict:
    root = vault_path()
    if root is None:
        raise ValueError("請先設定 Obsidian Vault 資料夾。")  # i18n-ok: export validation message is fixed Traditional Chinese.
    docs = _validate_documents(documents)
    index = _load_index(root)
    planned, paths = _plan(root, docs, index)
    rendered = _render(planned, paths)
    index_data = _index_payload(index, rendered)
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED) as archive:
        for item in rendered:
            if item["content"] is None:
                continue
            archive.writestr(item["path"], item["content"])
            doc = item["doc"]
            raw_attachments = doc.get("attachments")
            if isinstance(raw_attachments, list):
                attachments = [att for att in raw_attachments if isinstance(att, dict)]
            elif isinstance(doc.get("attachment"), dict):
                attachments = [doc["attachment"]]
            else:
                attachments = []
            for att in attachments:
                if att.get("content_base64"):
                    raw_att_name = str(att.get("filename") or "image.png").replace("\\", "/")
                    att_parts = [p.strip() for p in raw_att_name.split("/") if p.strip()]
                    if any(p in {".", ".."} for p in att_parts):
                        continue
                    safe_att_path = "/".join(_safe_title(p, "attachment") for p in att_parts)
                    zip_att_path = str(Path(item["path"]).parent / safe_att_path).replace("\\", "/")
                    try:
                        att_data = base64.b64decode(att["content_base64"])
                        archive.writestr(zip_att_path, att_data)
                    except Exception:
                        pass
            if doc.get("image_base64") and not attachments:
                img_name = Path(item["path"]).with_suffix(".png").name
                try:
                    img_data = base64.b64decode(doc["image_base64"])
                    zip_img_path = str(Path(item["path"]).parent / img_name).replace("\\", "/")
                    archive.writestr(zip_img_path, img_data)
                except Exception:
                    pass
        archive.writestr("Research/" + INDEX_NAME, json.dumps(index_data, ensure_ascii=False, indent=2) + "\n")
    return {"filename": "PaperRead-Research.zip", "content_base64": base64.b64encode(stream.getvalue()).decode("ascii"), "conflicts": [item["id"] for item in rendered if item["content"] is None]}
