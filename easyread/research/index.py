from __future__ import annotations

import json
import os
import re
import sqlite3
import struct
import threading
from pathlib import Path

import numpy as np

from .. import config, headings, prefs
from ..i18n import tr
from ..log import log
from . import store as _store
from .markdown import chunks, parse_note, readable
from .store import index_folders, library_index_path, sha256_text, state_dir, vault_path

MODEL = "intfloat/multilingual-e5-small"
MODEL_REVISION = "614241f622f53c4eeff9890bdc4f31cfecc418b3"
MODEL_VERSION = MODEL + "@" + MODEL_REVISION + ":onnx-model_O4"
MODEL_FILES = (
    "config.json",
    "tokenizer.json",
    "tokenizer_config.json",
    "special_tokens_map.json",
    "onnx/model_O4.onnx",
)
_MODEL = None
_MODEL_LOCK = threading.Lock()

_DEFAULT_STATE_DIR = state_dir
_DEFAULT_VAULT_PATH = vault_path

_VEC_CACHE_LOCK = threading.Lock()
_VEC_CACHE: dict[str, dict] = {}
_VEC_CACHE_GEN: dict[str, int] = {}

_WRITE_LOCKS_GUARD = threading.Lock()
_WRITE_LOCKS: dict[str, threading.RLock] = {}

_SYNC_LOCK = threading.Lock()
_SYNC_PENDING: dict[str, dict] = {}

_TOKEN_RE = re.compile(
    r"[\u3400-\u9fff\uf900-\ufaff]+|"
    r"[^\W_\u3400-\u9fff\uf900-\ufaff]+(?:[._-][^\W_\u3400-\u9fff\uf900-\ufaff]+)*\+{0,2}"
)


def _safe_int(value, default: int = 0) -> int:
    try:
        return int(value) if value not in (None, "") else default
    except (TypeError, ValueError):
        return default


def _state_dir() -> Path:
    if state_dir is not _DEFAULT_STATE_DIR:
        return state_dir()
    return _store.state_dir()


def _vault_path() -> Path | None:
    if vault_path is not _DEFAULT_VAULT_PATH:
        return vault_path()
    return _store.vault_path()


def _library_root(library_or_root=None) -> Path | None:
    if library_or_root is None:
        return None
    if isinstance(library_or_root, (str, os.PathLike)):
        return Path(library_or_root)
    root = getattr(library_or_root, "root", None)
    return Path(root) if root is not None else None


def _db_path(library_root: Path | None = None) -> Path:
    resolved_root = _library_root(library_root)
    if state_dir is not _DEFAULT_STATE_DIR:
        root = Path(resolved_root if resolved_root is not None else config.library_dir()).expanduser().resolve()
        norm = os.path.normcase(os.fspath(root))
        digest = sha256_text(norm)[:12]
        folder = state_dir() / "indexes"
        folder.mkdir(parents=True, exist_ok=True)
        return folder / f"{digest}.sqlite3"
    return library_index_path(resolved_root)


def _cache_key(db_path: Path) -> str:
    return os.path.normcase(os.fspath(Path(db_path).resolve()))


def _write_lock_for(db_path: Path) -> threading.RLock:
    key = _cache_key(db_path)
    with _WRITE_LOCKS_GUARD:
        lock = _WRITE_LOCKS.get(key)
        if lock is None:
            lock = threading.RLock()
            _WRITE_LOCKS[key] = lock
        return lock


def _db_file_path(db: sqlite3.Connection) -> Path | None:
    try:
        for row in db.execute("PRAGMA database_list"):
            if row[1] == "main" and row[2]:
                return Path(row[2])
    except sqlite3.Error:
        pass
    return None


def _invalidate_vec_cache(db_path: Path | None = None) -> None:
    with _VEC_CACHE_LOCK:
        if db_path is None:
            _VEC_CACHE.clear()
            for key in list(_VEC_CACHE_GEN):
                _VEC_CACHE_GEN[key] = _VEC_CACHE_GEN.get(key, 0) + 1
        else:
            key = _cache_key(db_path)
            _VEC_CACHE.pop(key, None)
            _VEC_CACHE_GEN[key] = _VEC_CACHE_GEN.get(key, 0) + 1


def _db(library_root: Path | None = None) -> sqlite3.Connection:
    path = _db_path(library_root)
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path, timeout=20)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA busy_timeout=20000")
    db.executescript("""
      CREATE TABLE IF NOT EXISTS files (
        path TEXT PRIMARY KEY, file_hash TEXT NOT NULL, mtime_ns INTEGER NOT NULL,
        size INTEGER NOT NULL, indexed_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS chunks (
        id TEXT PRIMARY KEY, path TEXT NOT NULL, file_hash TEXT NOT NULL, kind TEXT NOT NULL,
        title TEXT NOT NULL, section TEXT NOT NULL, content TEXT NOT NULL,
        embedding BLOB, model_version TEXT, source_id TEXT, pdf_sha256 TEXT, block_id TEXT, page INTEGER
      );
      CREATE INDEX IF NOT EXISTS chunks_path ON chunks(path);
      CREATE INDEX IF NOT EXISTS chunks_source_id ON chunks(source_id);
      CREATE INDEX IF NOT EXISTS chunks_kind ON chunks(kind);
      CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
        id UNINDEXED, title, section, content, tokenize='trigram'
      );
    """)
    columns = {row[1] for row in db.execute("PRAGMA table_info(chunks)")}
    for name, type_ in (("source_id", "TEXT"), ("pdf_sha256", "TEXT"), ("block_id", "TEXT"), ("page", "INTEGER")):
        if name not in columns:
            db.execute(f"ALTER TABLE chunks ADD COLUMN {name} {type_}")
    db.commit()
    return db


def _research_prefs() -> dict:
    data = prefs.load().get("research")
    return data if isinstance(data, dict) else {}


def semantic_enabled() -> bool:
    return bool(_research_prefs().get("semantic_enabled", False))


def _normalize_hf_endpoint(endpoint: str | None) -> str:
    clean = str(endpoint or "").strip().rstrip("/")
    if clean and not re.match(r"^https?://", clean, re.I):
        raise ValueError(tr("Hugging Face 鏡像位址必須以 http:// 或 https:// 開頭。"))
    return clean


def hf_endpoint() -> str:
    return str(_research_prefs().get("hf_endpoint") or "").strip().rstrip("/")


def _model_dir() -> Path:
    return _state_dir() / "models" / "multilingual-e5-small"


def _model_cached() -> bool:
    model_dir = _model_dir()
    return all((model_dir / filename).is_file() for filename in MODEL_FILES)


def _embedder(endpoint: str = ""):
    global _MODEL
    if _MODEL is not None:
        return _MODEL
    with _MODEL_LOCK:
        if _MODEL is not None:
            return _MODEL
        from fastembed import TextEmbedding
        from fastembed.common.model_description import ModelSource, PoolingType
        names = {item["model"] for item in TextEmbedding.list_supported_models()}
        if MODEL not in names:
            TextEmbedding.add_custom_model(
                model=MODEL,
                pooling=PoolingType.MEAN,
                normalization=True,
                sources=ModelSource(hf=MODEL),
                dim=384,
                model_file="onnx/model_O4.onnx",
                additional_files=["config.json", "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json"],
                license="mit",
                size_in_gb=0.25,
            )
        # FastEmbed's snapshot cache can leave small tokenizer files missing from
        # the snapshot directory on Windows when symlinks are unavailable. Fetch
        # each required file into a normal local directory so inference is reliable
        # on standard, non-Developer-Mode Windows installations.
        model_dir = _model_dir()
        if not _model_cached():
            from huggingface_hub import hf_hub_download
            resolved_endpoint = _normalize_hf_endpoint(endpoint) if endpoint else _normalize_hf_endpoint(hf_endpoint())
            model_dir.mkdir(parents=True, exist_ok=True)
            for filename in MODEL_FILES:
                if not (model_dir / filename).is_file():
                    kwargs = {
                        "repo_id": MODEL,
                        "filename": filename,
                        "revision": MODEL_REVISION,
                        "local_dir": str(model_dir),
                    }
                    if resolved_endpoint:
                        kwargs["endpoint"] = resolved_endpoint
                    hf_hub_download(**kwargs)
        _MODEL = TextEmbedding(
            model_name=MODEL,
            cache_dir=str(_state_dir() / "models"),
            threads=2,
            local_files_only=True,
            specific_model_path=str(model_dir),
        )
    return _MODEL


def status(library=None) -> dict:
    from . import tasks
    lib_root = _library_root(library)
    scope = tasks.scope_id(lib_root.resolve()) if lib_root is not None else None
    index_tasks = [t for t in tasks.list_tasks(scope=scope) if t.get("kind") == "index"]
    active_task = next((t for t in index_tasks if t["state"] in ("queued", "running", "cancelling")), None)
    latest_task = active_task or (index_tasks[0] if index_tasks else None)
    db = _db(lib_root)
    try:
        chunks_count = db.execute("SELECT count(*) FROM chunks").fetchone()[0]
        embedded_count = db.execute("SELECT count(*) FROM chunks WHERE embedding IS NOT NULL").fetchone()[0]
        papers_count = db.execute("SELECT count(*) FROM files WHERE path LIKE 'easyread/%'").fetchone()[0]
        files_count = db.execute("SELECT count(*) FROM files").fetchone()[0]
        vault_files = files_count - papers_count
    finally:
        db.close()
    vault = _vault_path()
    return {
        "semantic_enabled": semantic_enabled(),
        "model_cached": _model_cached(),
        "hf_endpoint": hf_endpoint(),
        "chunks": chunks_count,
        "embedded": embedded_count,
        "papers": papers_count,
        "files": files_count,
        "vault_files": vault_files,
        "vault_configured": bool(vault and vault.is_dir()),
        "indexing": active_task is not None,
        "task": latest_task,
    }


def enable_semantic(library=None, hf_endpoint: str = "") -> dict:
    from . import tasks
    clean_endpoint = _normalize_hf_endpoint(hf_endpoint) if hf_endpoint else ""
    patch = {"semantic_enabled": True}
    if hf_endpoint:
        patch["hf_endpoint"] = clean_endpoint
    prefs.save({"research": patch})

    lib_root = _library_root(library)
    scope = tasks.scope_id(lib_root.resolve()) if lib_root is not None else ""

    def runner(cancel_event, report):
        if cancel_event.is_set():
            raise InterruptedError(tr("索引工作已取消。"))
        report("loading-model", 0, 0, tr("載入本機多語向量模型（首次使用會下載）"))
        _embedder(endpoint=clean_endpoint)
        return index_library(
            library,
            rebuild=False,
            semantic=True,
            include_vault=True,
            cancel_event=cancel_event,
            progress=report,
        )

    task = tasks.submit("index", runner, retry_failed=True, scope=scope)
    return {
        "semantic_enabled": True,
        "hf_endpoint": globals()["hf_endpoint"](),
        "model_cached": _model_cached(),
        "task": task,
    }


def disable_semantic() -> dict:
    global _MODEL
    prefs.save({"research": {"semantic_enabled": False}})
    with _MODEL_LOCK:
        _MODEL = None
    return {
        "semantic_enabled": False,
        "hf_endpoint": hf_endpoint(),
        "model_cached": _model_cached(),
    }


def _vec_bytes(vector) -> bytes:
    values = np.asarray(vector, dtype=np.float32)
    return struct.pack("<I", len(values)) + values.tobytes()


def _vec_values(raw: bytes):
    size = struct.unpack("<I", raw[:4])[0]
    return np.frombuffer(raw, dtype=np.float32, count=size, offset=4)


def _get_vec_entry(db: sqlite3.Connection, db_path: Path) -> dict:
    key = _cache_key(db_path)
    with _VEC_CACHE_LOCK:
        entry = _VEC_CACHE.get(key)
        if entry is not None:
            return entry
        gen = _VEC_CACHE_GEN.get(key, 0)
    rows = db.execute(
        "SELECT id, path, kind, title, section, content, embedding, source_id, pdf_sha256, block_id, page "
        "FROM chunks WHERE embedding IS NOT NULL"
    ).fetchall()
    vecs = []
    meta_rows = []
    for row in rows:
        vec = _vec_values(row["embedding"])
        if len(vec) != 384:
            continue
        vecs.append(vec)
        meta_rows.append({
            "id": row["id"],
            "path": row["path"],
            "kind": row["kind"],
            "title": row["title"],
            "section": row["section"],
            "content": row["content"],
            "source_id": row["source_id"],
            "pdf_sha256": row["pdf_sha256"],
            "block_id": row["block_id"],
            "page": row["page"],
        })
    if vecs:
        matrix = np.ascontiguousarray(np.vstack(vecs), dtype=np.float32)
    else:
        matrix = np.empty((0, 384), dtype=np.float32)
    entry = {
        "matrix": matrix,
        "rows": meta_rows,
        "kinds": [item["kind"] for item in meta_rows],
        "source_ids": [item["source_id"] for item in meta_rows],
    }
    with _VEC_CACHE_LOCK:
        if _VEC_CACHE_GEN.get(key, 0) == gen and key not in _VEC_CACHE:
            _VEC_CACHE[key] = entry
        return _VEC_CACHE.get(key, entry)


def _source_files(root: Path):
    ignored = {".obsidian", ".git", ".trash", ".research-os", "node_modules"}
    root = root.resolve()
    seen = set()
    for configured in index_folders():
        base = root
        for part in configured.split("/"):
            exact = base / part
            if exact.exists():
                base = exact
                continue
            try:
                match = next((child for child in base.iterdir() if child.name.casefold() == part.casefold()), None)
            except OSError:
                match = None
            if match is None:
                base = root / ".__missing_research_folder__"
                break
            base = match
        if not base.is_dir() or not base.resolve().is_relative_to(root):
            continue
        for path in base.rglob("*.md"):
            relative = path.relative_to(root)
            if relative.as_posix() in seen:
                continue
            if any(part.casefold() in ignored or part.startswith(".") for part in relative.parts):
                continue
            if path.is_file() and path.resolve().is_relative_to(root):
                seen.add(relative.as_posix())
                yield path, relative.as_posix()


def _contains_cjk(text: str) -> bool:
    if not text:
        return False
    return sum("\u3400" <= char <= "\u9fff" for char in text) / len(text) > 0.08


def _embed_chunks(encoder, passages):
    return iter(encoder.embed(passages, batch_size=16)) if encoder and passages else None


def _index_one(db: sqlite3.Connection, root: Path, path: Path, relative: str, text: str, encoder, stat):
    note = parse_note(path, relative, text)
    content_hash = sha256_text(text)
    pieces = chunks(note, text)
    base_id = note.identity
    passages = []
    for index, (heading, piece) in enumerate(pieces):
        digest = sha256_text(f"{relative}\0{content_hash}\0{index}\0{piece}")[:24]
        chunk_id = f"{base_id}:{digest}"
        passage = f"passage: {note.title[:100]} | {heading[:100]} | {readable(piece)}"
        passages.append((chunk_id, note.kind, note.title, heading, piece, passage))

    vectors = _embed_chunks(encoder, [item[5] for item in passages])

    db.execute("DELETE FROM chunks_fts WHERE id IN (SELECT id FROM chunks WHERE path=?)", (relative,))
    db.execute("DELETE FROM chunks WHERE path=?", (relative,))
    for chunk_id, kind, title, heading, piece, _ in passages:
        vector = _vec_bytes(next(vectors)) if vectors else None
        db.execute("""INSERT INTO chunks(id,path,file_hash,kind,title,section,content,embedding,model_version)
                      VALUES(?,?,?,?,?,?,?,?,?)""",
                   (chunk_id, relative, content_hash, kind, title, heading, piece, vector,
                    MODEL_VERSION if vector else None))
        db.execute("INSERT INTO chunks_fts(id,title,section,content) VALUES(?,?,?,?)",
                   (chunk_id, title, heading, readable(piece)))
    db.execute("INSERT OR REPLACE INTO files(path,file_hash,mtime_ns,size,indexed_at) VALUES(?,?,?,?,datetime('now'))",
               (relative, content_hash, stat.st_mtime_ns, stat.st_size))
    db.commit()
    db_path = _db_file_path(db)
    if db_path is not None:
        _invalidate_vec_cache(db_path)


def _split_chunk_text(text: str) -> list[str]:
    cap = 320 if _contains_cjk(text) else 1050
    step = max(1, cap - min(100, cap // 4))
    out = []
    for offset in range(0, len(text), step):
        content = text[offset:offset + cap].strip()
        if content:
            out.append(content)
    return out


def _extract_easyread_chunks(ws) -> tuple[str, str, list[tuple[str, str, str, int, str, str]]]:
    paper = ws.load("paper") or {}
    reader = ws.load("reader") or {}
    meta = paper.get("meta") or {}
    full_sha = str(meta.get("source_sha256") or "")
    if len(full_sha) != 64:
        full_sha = ""
    title = str(meta.get("title_en") or meta.get("title_zh") or ws.id)
    section = "Abstract"
    extracted: list[tuple[str, str, str, int, str, str]] = []
    block_pages: dict[str, int] = {}
    block_sections: dict[str, str] = {}

    for block in paper.get("blocks", []):
        if block.get("type") == "heading":
            section = headings.label(block, "en", "zh") or section
            continue
        block_id, page = str(block.get("id") or ""), _safe_int(block.get("page"), 0)
        if block_id:
            block_pages[block_id] = page
            block_sections[block_id] = section
        values = [block.get(k) for k in ("en", "zh", "caption_en", "caption_zh", "tex") if block.get(k)]
        if block.get("type") == "list":
            values.extend(item.get(k) for item in block.get("items", []) for k in ("en", "zh") if item.get(k))
        if block.get("type") == "table":
            values.extend(str(cell) for row in block.get("head", []) + block.get("rows", []) for cell in row if cell)
        text = "\n".join(dict.fromkeys(str(value).strip() for value in values if str(value).strip()))
        if not text:
            continue
        for part_index, content in enumerate(_split_chunk_text(text)):
            extracted.append((f"paper:{ws.id}:{block_id}:{part_index}", "paper", section, page, block_id, content))

    notes = reader.get("notes") or {}
    if isinstance(notes, dict):
        for idx, (nid, entry) in enumerate(notes.items()):
            if not isinstance(entry, dict) or entry.get("deleted"):
                continue
            anchor = str(entry.get("anchor") or "")
            page = _safe_int(entry.get("page"), block_pages.get(anchor, 0))
            raw_kind = str(entry.get("kind") or "")
            chunk_kind = "highlight" if raw_kind == "highlight" else "note"
            note_section = block_sections.get(anchor) or ("Highlight" if chunk_kind == "highlight" else "Note")
            quote = str(entry.get("quote") or "").strip()
            body = str(entry.get("body") or "").strip()
            text = "\n".join(part for part in (quote, body) if part).strip()
            if not text:
                continue
            note_id = str(entry.get("id") or nid or f"n{idx}")
            for part_index, content in enumerate(_split_chunk_text(text)):
                extracted.append((f"{chunk_kind}:{ws.id}:{note_id}:{part_index}", chunk_kind, note_section, page, anchor, content))

    paper_note = reader.get("paper_note") or {}
    if isinstance(paper_note, dict):
        pn_body = str(paper_note.get("body") or "").strip()
        if pn_body:
            for part_index, content in enumerate(_split_chunk_text(pn_body)):
                extracted.append((f"paper_note:{ws.id}:{part_index}", "paper_note", "Paper Note", 0, "", content))

    return title, full_sha, extracted


def _write_easyread_workspace(db: sqlite3.Connection, ws, encoder, force: bool = False) -> bool:
    rel = f"easyread/{ws.id}"
    versions = ws.versions() if hasattr(ws, "versions") else {}
    fingerprint = f"{versions.get('paper', '')}|{versions.get('reader', '')}"
    old = db.execute("SELECT file_hash FROM files WHERE path=?", (rel,)).fetchone()
    missing_vectors = db.execute("SELECT 1 FROM chunks WHERE path=? AND embedding IS NULL LIMIT 1", (rel,)).fetchone()
    if not force and old and old["file_hash"] == fingerprint and (not missing_vectors or encoder is None):
        return False

    title, full_sha, extracted = _extract_easyread_chunks(ws)
    # 劃線或筆記一改就會重寫整篇；內文沒變的段落沿用原向量，只重算真的變動的部分。
    known = {} if force else {
        (row["id"], row["title"], row["section"], row["content"]): row["embedding"]
        for row in db.execute(
            "SELECT id,title,section,content,embedding FROM chunks WHERE path=? AND embedding IS NOT NULL AND model_version=?",
            (rel, MODEL_VERSION))
    }
    kept = [known.get((chunk_id, title, heading, content)) for chunk_id, _, heading, _, _, content in extracted]
    vectors = _embed_chunks(encoder, [
        f"passage: {title[:60]} | {heading[:60]} | {content}"
        for (_, _, heading, _, _, content), vector in zip(extracted, kept) if vector is None
    ])
    db.execute("DELETE FROM chunks_fts WHERE id IN (SELECT id FROM chunks WHERE path=?)", (rel,))
    db.execute("DELETE FROM chunks WHERE path=?", (rel,))
    for (chunk_id, chunk_kind, heading, page, block_id, content), vector in zip(extracted, kept):
        if vector is None and vectors:
            vector = _vec_bytes(next(vectors))
        db.execute(
            """INSERT INTO chunks(id,path,file_hash,kind,title,section,content,embedding,model_version,
               source_id,pdf_sha256,block_id,page) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (chunk_id, rel, fingerprint, chunk_kind, title, heading, content, vector,
             MODEL_VERSION if vector else None, ws.id, full_sha, block_id, page),
        )
        db.execute(
            "INSERT INTO chunks_fts(id,title,section,content) VALUES(?,?,?,?)",
            (chunk_id, title, heading, readable(content)),
        )
    db.execute(
        "INSERT OR REPLACE INTO files(path,file_hash,mtime_ns,size,indexed_at) VALUES(?,?,0,?,datetime('now'))",
        (rel, fingerprint, len(extracted)),
    )
    db.commit()
    return True


def _index_easyread(db: sqlite3.Connection, lib, encoder, cancel_event=None, progress=None, start=0, total=0, force=False) -> dict:
    seen = set()
    changed = 0
    errors = []
    workspaces = lib.all()
    for position, ws in enumerate(workspaces, 1):
        if cancel_event and cancel_event.is_set():
            break
        rel = f"easyread/{ws.id}"
        seen.add(rel)
        try:
            if not _write_easyread_workspace(db, ws, encoder, force=force):
                continue
            changed += 1
        except (OSError, ValueError, KeyError, sqlite3.Error) as error:
            errors.append(f"{ws.id}: {error}"[:260])
        if progress:
            progress("indexing-papers", start + position, total, tr("索引 PaperRead 論文 {done}/{total}", done=position, total=len(workspaces)))
    cancelled = cancel_event and cancel_event.is_set()
    removed = [] if cancelled else [row[0] for row in db.execute("SELECT path FROM files WHERE path LIKE 'easyread/%'") if row[0] not in seen]
    for rel in removed:
        db.execute("DELETE FROM chunks_fts WHERE id IN (SELECT id FROM chunks WHERE path=?)", (rel,))
        db.execute("DELETE FROM chunks WHERE path=?", (rel,))
        db.execute("DELETE FROM files WHERE path=?", (rel,))
    if removed:
        db.commit()
    if changed or removed:
        db_path = _db_file_path(db)
        if db_path is not None:
            _invalidate_vec_cache(db_path)
    return {"papers": len(seen), "updated": changed, "removed": len(removed), "errors": errors[:12]}


def index_paper(library, paper_id: str, semantic: bool = False) -> dict:
    if library is None or not paper_id:
        return {"updated": 0, "removed": 0}
    lib_root = _library_root(library)
    db_path = _db_path(lib_root)
    with _write_lock_for(db_path):
        db = _db(lib_root)
        try:
            ws = library.ws(paper_id)
            rel = f"easyread/{paper_id}"
            if ws is None:
                existed = db.execute("SELECT 1 FROM files WHERE path=?", (rel,)).fetchone() is not None
                db.execute("DELETE FROM chunks_fts WHERE id IN (SELECT id FROM chunks WHERE path=?)", (rel,))
                db.execute("DELETE FROM chunks WHERE path=?", (rel,))
                db.execute("DELETE FROM files WHERE path=?", (rel,))
                db.commit()
                if existed:
                    _invalidate_vec_cache(db_path)
                return {"updated": 0, "removed": 1 if existed else 0}
            encoder = _embedder() if (semantic and semantic_enabled()) else None
            updated = _write_easyread_workspace(db, ws, encoder, force=False)
            if updated:
                _invalidate_vec_cache(db_path)
            return {"updated": 1 if updated else 0, "removed": 0}
        finally:
            db.close()


def _purge_vault_rows(db: sqlite3.Connection) -> int:
    rows = [row[0] for row in db.execute("SELECT path FROM files WHERE path NOT LIKE 'easyread/%'")]
    if not rows:
        # Also clean up any orphaned non-easyread chunks
        orphan = db.execute("SELECT count(*) FROM chunks WHERE path NOT LIKE 'easyread/%'").fetchone()[0]
        if orphan:
            db.execute("DELETE FROM chunks_fts WHERE id IN (SELECT id FROM chunks WHERE path NOT LIKE 'easyread/%')")
            db.execute("DELETE FROM chunks WHERE path NOT LIKE 'easyread/%'")
            db.commit()
        return int(orphan)
    db.execute("DELETE FROM chunks_fts WHERE id IN (SELECT id FROM chunks WHERE path NOT LIKE 'easyread/%')")
    db.execute("DELETE FROM chunks WHERE path NOT LIKE 'easyread/%'")
    db.execute("DELETE FROM files WHERE path NOT LIKE 'easyread/%'")
    db.commit()
    return len(rows)


def _sync_vault_files(db: sqlite3.Connection, root: Path, encoder=None, cancel_event=None, progress=None, total: int = 0, rebuild: bool = False) -> tuple[int, int, int, list[str]]:
    source_files = list(_source_files(root))
    files_seen = 0
    changed = 0
    errors = []
    for path, relative in source_files:
        if cancel_event and cancel_event.is_set():
            raise InterruptedError(tr("索引工作已取消。"))
        files_seen += 1
        try:
            stat = path.stat()
            old = db.execute("SELECT file_hash,mtime_ns,size FROM files WHERE path=?", (relative,)).fetchone()
            missing_vectors = db.execute("SELECT 1 FROM chunks WHERE path=? AND embedding IS NULL LIMIT 1", (relative,)).fetchone()
            unchanged_stat = old and old["mtime_ns"] == stat.st_mtime_ns and old["size"] == stat.st_size
            if not rebuild and unchanged_stat and not missing_vectors:
                continue
            text = path.read_text(encoding="utf-8-sig")
            digest = sha256_text(text)
            if not rebuild and old and old["file_hash"] == digest:
                if not missing_vectors:
                    db.execute("UPDATE files SET mtime_ns=?,size=? WHERE path=?", (stat.st_mtime_ns, stat.st_size, relative))
                    db.commit()
                    continue
                if encoder is None:
                    continue
            if cancel_event and cancel_event.is_set():
                raise InterruptedError(tr("索引工作已取消。"))
            _index_one(db, root, path, relative, text, encoder, stat)
            changed += 1
        except (OSError, UnicodeError, sqlite3.Error, ValueError) as error:
            errors.append(f"{relative}: {error}"[:260])
        if progress:
            progress("indexing-notes", files_seen, total or len(source_files), tr("索引 Obsidian 筆記 {done}/{total}", done=files_seen, total=len(source_files)))
    if cancel_event and cancel_event.is_set():
        raise InterruptedError(tr("索引工作已取消。"))
    existing = {relative for _, relative in _source_files(root)}
    removed = [row[0] for row in db.execute("SELECT path FROM files WHERE path NOT LIKE 'easyread/%'") if row[0] not in existing]
    for relative in removed:
        db.execute("DELETE FROM chunks_fts WHERE id IN (SELECT id FROM chunks WHERE path=?)", (relative,))
        db.execute("DELETE FROM chunks WHERE path=?", (relative,))
        db.execute("DELETE FROM files WHERE path=?", (relative,))
    if removed:
        db.commit()
    return files_seen, changed, len(removed), errors


def index_library(library, rebuild: bool = False, semantic: bool = False, include_vault: bool = True, cancel_event=None, progress=None) -> dict:
    lib_root = _library_root(library)
    db_path = _db_path(lib_root)
    with _write_lock_for(db_path):
        db = _db(lib_root)
        configured_vault = _vault_path()
        vault_valid = bool(configured_vault is not None and configured_vault.is_dir())
        scan_vault = bool(include_vault and vault_valid)
        source_files = list(_source_files(configured_vault)) if scan_vault else []
        paper_count = len(library.all()) if library is not None else 0
        total = len(source_files) + paper_count
        files_seen = 0
        changed = 0
        removed_count = 0
        errors: list[str] = []
        encoder = None
        encoder_attempted = False

        def get_encoder():
            nonlocal encoder, encoder_attempted
            if not encoder_attempted:
                encoder_attempted = True
                if progress:
                    progress("loading-model", files_seen, total,
                             tr("載入本機多語向量模型（首次使用會下載）"))
                try:
                    encoder = _embedder()
                except Exception as error:  # model download/runtime failure leaves lexical search usable
                    errors.append("Embedding model is not ready: " + str(error)[:220])
            return encoder

        try:
            if semantic and rebuild:
                get_encoder()
            if scan_vault:
                # If any file needs embedding and semantic is True, load encoder lazily before _index_one
                if semantic and not encoder_attempted:
                    for path, relative in source_files:
                        old = db.execute("SELECT file_hash,mtime_ns,size FROM files WHERE path=?", (relative,)).fetchone()
                        missing_vectors = db.execute("SELECT 1 FROM chunks WHERE path=? AND embedding IS NULL LIMIT 1", (relative,)).fetchone()
                        try:
                            stat = path.stat()
                            unchanged = old and old["mtime_ns"] == stat.st_mtime_ns and old["size"] == stat.st_size
                        except OSError:
                            unchanged = False
                        if not unchanged or missing_vectors:
                            get_encoder()
                            break
                files_seen, changed, removed_count, vault_errors = _sync_vault_files(
                    db, configured_vault, encoder if semantic else None, cancel_event, progress, total, rebuild
                )
                errors.extend(vault_errors)
            elif not vault_valid:
                removed_count += _purge_vault_rows(db)

            if library is not None:
                if semantic and not encoder_attempted:
                    needs_vectors = db.execute("SELECT 1 FROM chunks WHERE path LIKE 'easyread/%' AND embedding IS NULL LIMIT 1").fetchone()
                    if rebuild or needs_vectors:
                        get_encoder()
                    else:
                        for ws in library.all():
                            rel = f"easyread/{ws.id}"
                            versions = ws.versions() if hasattr(ws, "versions") else {}
                            fp = f"{versions.get('paper', '')}|{versions.get('reader', '')}"
                            old = db.execute("SELECT file_hash FROM files WHERE path=?", (rel,)).fetchone()
                            if not old or old["file_hash"] != fp:
                                get_encoder()
                                break
                paper_status = _index_easyread(
                    db, library, encoder if semantic else None,
                    cancel_event, progress, files_seen, total, force=rebuild,
                )
                errors.extend(paper_status["errors"])
            else:
                paper_status = {"papers": 0, "updated": 0, "removed": 0}

            if changed or removed_count or paper_status["updated"] or paper_status["removed"] or rebuild:
                _invalidate_vec_cache(db_path)

            count = db.execute("SELECT count(*) FROM chunks").fetchone()[0]
            embedded = db.execute("SELECT count(*) FROM chunks WHERE embedding IS NOT NULL").fetchone()[0]
            return {
                "files": files_seen,
                "updated": changed,
                "removed": removed_count,
                "chunks": count,
                "embedded": embedded,
                "papers": paper_status["papers"],
                "paper_updates": paper_status["updated"],
                "errors": errors[:12],
            }
        finally:
            db.close()


def index_vault(rebuild: bool = False, library=None, semantic: bool = True, cancel_event=None, progress=None) -> dict:
    root = _vault_path()
    if library is None and (root is None or not root.is_dir()):
        raise ValueError(tr("設定 Obsidian Vault 資料夾後即可建立研究索引。"))
    return index_library(
        library,
        rebuild=rebuild,
        semantic=semantic,
        include_vault=True,
        cancel_event=cancel_event,
        progress=progress,
    )


def schedule_sync(library, paper_id: str | None = None, delay: float = 1.5) -> None:
    if library is None:
        return
    lib_root = _library_root(library)
    if lib_root is None:
        return
    db_path = _db_path(lib_root)
    key = _cache_key(db_path)

    def _run(expected_gen: int):
        with _SYNC_LOCK:
            entry = _SYNC_PENDING.get(key)
            if not entry or entry.get("gen") != expected_gen:
                return
            _SYNC_PENDING.pop(key, None)
        target_lib = entry["library"]
        root_dir = _library_root(target_lib)
        if root_dir is not None and not root_dir.is_dir():
            return
        try:
            # 語意搜尋已開啟且模型已在本機時，增量同步也要重新產生向量，否則重寫的段落會失去 embedding。
            semantic = semantic_enabled() and _model_cached()
            if entry["full"] or not entry["papers"]:
                index_library(target_lib, rebuild=False, semantic=semantic, include_vault=True)
            else:
                for pid in list(entry["papers"]):
                    index_paper(target_lib, pid, semantic=semantic)
        except Exception:  # noqa: BLE001
            log.exception("背景增量索引失敗")

    with _SYNC_LOCK:
        entry = _SYNC_PENDING.get(key)
        if entry is None:
            entry = {"timer": None, "library": library, "full": False, "papers": set(), "gen": 0}
            _SYNC_PENDING[key] = entry
        else:
            entry["library"] = library
            if entry["timer"] is not None:
                entry["timer"].cancel()
        if paper_id:
            entry["papers"].add(str(paper_id))
        else:
            entry["full"] = True
        entry["gen"] = entry.get("gen", 0) + 1
        expected_gen = entry["gen"]
        timer = threading.Timer(max(0.0, float(delay)), _run, args=(expected_gen,))
        timer.daemon = True
        entry["timer"] = timer
        timer.start()


def _tokenize_query(query: str) -> list[str]:
    tokens = _TOKEN_RE.findall(query or "")
    if not tokens and (query or "").strip():
        tokens = [part for part in query.strip().split() if part]
    deduped = []
    seen = set()
    for token in tokens:
        key = token.casefold()
        if key not in seen:
            seen.add(key)
            deduped.append(token)
    return deduped


def _query_vector(query: str):
    encoder = _embedder()
    return np.asarray(next(iter(encoder.query_embed("query: " + query))), dtype=np.float32).reshape(-1)


def search(
    query: str,
    limit: int = 10,
    kind: str = "",
    library=None,
    allowed_papers: set[str] | list[str] | tuple[str, ...] | None = None,
    kinds: tuple[str, ...] | list[str] | set[str] | None = None,
) -> dict:
    query = (query or "").strip()
    if not query:
        return {"query": "", "results": [], "index": {"files": 0, "chunks": 0, "errors": []}}
    limit = max(1, min(int(limit), 50))
    lib_root = _library_root(library)
    db_path = _db_path(lib_root)

    if allowed_papers is not None:
        allowed_papers_set = {str(p) for p in allowed_papers if str(p)}
        if not allowed_papers_set:
            return {"query": query, "results": [], "index": {"files": 0, "chunks": 0, "errors": []}}
    else:
        allowed_papers_set = None

    allowed_kinds_set: set[str] | None = None
    if kinds is not None:
        allowed_kinds_set = {str(k) for k in kinds if str(k)}
        if not allowed_kinds_set:
            return {"query": query, "results": [], "index": {"files": 0, "chunks": 0, "errors": []}}
    if kind:
        if allowed_kinds_set is not None:
            if kind not in allowed_kinds_set:
                return {"query": query, "results": [], "index": {"files": 0, "chunks": 0, "errors": []}}
            allowed_kinds_set = {kind}
        else:
            allowed_kinds_set = {kind}

    db = _db(lib_root)
    index_status = {"files": 0, "chunks": 0, "errors": []}
    try:
        # Preserve legacy vault-only search when library=None and DB has not been initialized yet.
        if library is None and db.execute("SELECT 1 FROM files LIMIT 1").fetchone() is None:
            vault = _vault_path()
            if vault is not None and vault.is_dir():
                files_seen, changed, removed_count, vault_errors = _sync_vault_files(db, vault, encoder=None)
                index_status["files"] = files_seen
                index_status["updated"] = changed
                index_status["removed"] = removed_count
                index_status["errors"] = vault_errors[:12]

        index_status["chunks"] = db.execute("SELECT count(*) FROM chunks").fetchone()[0]
        if not index_status["files"]:
            index_status["files"] = db.execute("SELECT count(*) FROM files").fetchone()[0]

        where_clauses: list[str] = []
        where_params: list = []

        if allowed_kinds_set is not None:
            ordered_kinds = sorted(allowed_kinds_set)
            if len(ordered_kinds) == 1:
                where_clauses.append("chunks.kind=?")
                where_params.append(ordered_kinds[0])
            else:
                marks = ",".join("?" for _ in ordered_kinds)
                where_clauses.append(f"chunks.kind IN ({marks})")
                where_params.extend(ordered_kinds)

        if allowed_papers_set is not None:
            if len(allowed_papers_set) <= 200:
                ordered_papers = sorted(allowed_papers_set)
                marks = ",".join("?" for _ in ordered_papers)
                where_clauses.append(f"chunks.source_id IN ({marks})")
                where_params.extend(ordered_papers)
            else:
                where_clauses.append("chunks.source_id IN (SELECT value FROM json_each(?))")
                where_params.append(json.dumps(sorted(allowed_papers_set)))

        literal = query
        tokens = _tokenize_query(literal)
        long_tokens = [tok for tok in tokens if len(tok) >= 3]
        short_tokens = [tok for tok in tokens if 1 <= len(tok) <= 2]

        lexical_rows: dict[str, tuple[dict, float]] = {}

        def _row_dict(row) -> dict:
            return {
                "id": row["id"],
                "path": row["path"],
                "kind": row["kind"],
                "title": row["title"],
                "section": row["section"],
                "content": row["content"],
                "source_id": row["source_id"],
                "pdf_sha256": row["pdf_sha256"],
                "block_id": row["block_id"],
                "page": row["page"],
            }

        def _filter_python(row_dict: dict) -> bool:
            if allowed_papers_set is not None and row_dict.get("source_id") not in allowed_papers_set:
                return False
            if allowed_kinds_set is not None and row_dict.get("kind") not in allowed_kinds_set:
                return False
            return True

        # Build strict AND lexical query combining FTS5 trigram (>=3 chars) and instr (1-2 chars)
        short_sql_clauses = []
        short_sql_params: list = []
        for tok in short_tokens:
            short_sql_clauses.append("(instr(lower(chunks.content), lower(?)) > 0 OR instr(lower(chunks.title), lower(?)) > 0)")
            short_sql_params.extend([tok, tok])

        if long_tokens:
            fts_expr = " AND ".join('"' + tok.replace('"', '""') + '"' for tok in long_tokens)
            sql = (
                "SELECT chunks.*, bm25(chunks_fts,0,2.0,1.4,1.0) AS rank "
                "FROM chunks_fts JOIN chunks ON chunks.id=chunks_fts.id "
                "WHERE chunks_fts MATCH ?"
            )
            params: list = [fts_expr]
            if short_sql_clauses:
                sql += " AND " + " AND ".join(short_sql_clauses)
                params.extend(short_sql_params)
            if where_clauses:
                sql += " AND " + " AND ".join(where_clauses)
                params.extend(where_params)
            sql += " ORDER BY rank LIMIT 120"
            try:
                rows = db.execute(sql, params).fetchall()
            except sqlite3.Error:
                rows = []
        elif short_sql_clauses:
            sql = "SELECT chunks.* FROM chunks WHERE " + " AND ".join(short_sql_clauses)
            params = list(short_sql_params)
            if where_clauses:
                sql += " AND " + " AND ".join(where_clauses)
                params.extend(where_params)
            order_terms = ["(instr(lower(chunks.title), lower(?)) > 0) DESC"]
            order_params = [literal]
            for tok in short_tokens:
                order_terms.append("(instr(lower(chunks.title), lower(?)) > 0) DESC")
                order_params.append(tok)
            sql += " ORDER BY " + ", ".join(order_terms) + ", chunks.rowid LIMIT 400"
            params.extend(order_params)
            rows = db.execute(sql, params).fetchall()
        else:
            rows = []

        # If FTS5 trigram missed due to markdown readable() stripping (_*~#) or short literal,
        # fall back to instr() on raw chunks.content/title.
        if not rows and tokens and (len(literal) <= 2 or any(ch in literal for ch in "_*~#")):
            all_clauses = []
            all_params: list = []
            for tok in tokens:
                all_clauses.append("(instr(lower(chunks.content), lower(?)) > 0 OR instr(lower(chunks.title), lower(?)) > 0)")
                all_params.extend([tok, tok])
            sql = "SELECT chunks.* FROM chunks WHERE " + " AND ".join(all_clauses)
            if where_clauses:
                sql += " AND " + " AND ".join(where_clauses)
                all_params.extend(where_params)
            sql += " ORDER BY (instr(lower(chunks.title), lower(?)) > 0) DESC, chunks.rowid LIMIT 200"
            all_params.append(literal)
            rows = db.execute(sql, all_params).fetchall()
        elif not rows and len(literal) <= 2:
            sql = "SELECT chunks.* FROM chunks WHERE (instr(lower(chunks.content), lower(?)) > 0 OR instr(lower(chunks.title), lower(?)) > 0)"
            params = [literal, literal]
            if where_clauses:
                sql += " AND " + " AND ".join(where_clauses)
                params.extend(where_params)
            sql += " ORDER BY (instr(lower(chunks.title), lower(?)) > 0) DESC, chunks.rowid LIMIT 200"
            params.append(literal)
            rows = db.execute(sql, params).fetchall()

        lit_fold = literal.casefold()
        scored_lexical: list[tuple[float, dict]] = []
        for idx, row in enumerate(rows):
            rd = _row_dict(row)
            if not _filter_python(rd):
                continue
            title_fold = (rd["title"] or "").casefold()
            content_fold = (rd["content"] or "").casefold()
            base = 1.0 / (60.0 + idx + 1.0)
            bonus = 0.0
            if lit_fold in title_fold:
                bonus += 0.04
            if lit_fold in content_fold:
                bonus += 0.025
            for tok in short_tokens:
                tf = tok.casefold()
                if tf in title_fold:
                    bonus += 0.01
                if tf in content_fold:
                    bonus += 0.005 * min(5, content_fold.count(tf))
            scored_lexical.append((base + bonus, rd))

        scored_lexical.sort(key=lambda item: item[0], reverse=True)
        for rank_idx, (lex_score, rd) in enumerate(scored_lexical[:60]):
            # Preserve phrase bonus over pure rank order while keeping RRF scale
            rrf = 1.0 / (60.0 + rank_idx + 1.0) + (lex_score - 1.0 / (60.0 + 1.0) if lex_score > 0.02 else 0.0)
            lexical_rows[rd["id"]] = (rd, max(rrf, lex_score))

        # Vector search ONLY when semantic_enabled is True
        if semantic_enabled():
            vector_error = ""
            has_vectors = db.execute("SELECT 1 FROM chunks WHERE embedding IS NOT NULL LIMIT 1").fetchone()
            model_cached = _model_cached()
            try:
                if not has_vectors:
                    raise FileNotFoundError(tr("語意索引尚未建立。"))
                if _MODEL is None and not model_cached:
                    raise FileNotFoundError(tr("語意模型尚未下載。"))
                query_vector = _query_vector(query)
                entry = _get_vec_entry(db, db_path)
                matrix = entry["matrix"]
                if matrix.shape[0] > 0:
                    scores = matrix @ query_vector
                    if allowed_kinds_set is not None or allowed_papers_set is not None:
                        idx_list = [
                            i for i, (row_kind, sid) in enumerate(zip(entry["kinds"], entry["source_ids"]))
                            if (allowed_kinds_set is None or row_kind in allowed_kinds_set)
                            and (allowed_papers_set is None or sid in allowed_papers_set)
                        ]
                        if idx_list:
                            idx_arr = np.asarray(idx_list, dtype=np.intp)
                            sub_scores = scores[idx_arr]
                            order = np.argsort(sub_scores)[::-1][:60]
                            top_indices = idx_arr[order]
                        else:
                            top_indices = ()
                    else:
                        top_indices = np.argsort(scores)[::-1][:60]
                    for sem_idx, row_idx in enumerate(top_indices):
                        rd = entry["rows"][int(row_idx)]
                        old = lexical_rows.get(rd["id"])
                        lexical_rows[rd["id"]] = (rd, (old[1] if old else 0.0) + 1.0 / (60.0 + sem_idx + 1.0))
            except Exception as error:
                vector_error = str(error)[:240]
            if vector_error:
                index_status["errors"] = (index_status.get("errors") or []) + ["Semantic search: " + vector_error]

        ranked = sorted(lexical_rows.values(), key=lambda item: item[1], reverse=True)[:limit]
        results = []
        for rd, score in ranked:
            snippet = readable(rd["content"])
            if len(snippet) > 700:
                found = snippet.casefold().find(lit_fold)
                if found < 0 and tokens:
                    for tok in tokens:
                        pos = snippet.casefold().find(tok.casefold())
                        if pos >= 0:
                            found = pos
                            break
                start = max(0, found - 240) if found >= 0 else 0
                snippet = ("…" if start else "") + snippet[start:start + 640] + ("…" if start + 640 < len(snippet) else "")
            results.append({
                "id": rd["id"],
                "kind": rd["kind"],
                "title": rd["title"],
                "section": rd["section"],
                "path": rd["path"],
                "text": rd["content"],
                "snippet": snippet,
                "score": round(score, 5),
                "source_id": rd["source_id"],
                "sha256": rd["pdf_sha256"],
                "block": rd["block_id"],
                "page": rd["page"],
            })
        return {"query": query, "results": results, "index": index_status}
    finally:
        db.close()


def indexed_rows(limit: int = 1000, library=None) -> list[dict]:
    db = _db(_library_root(library))
    try:
        return [dict(row) for row in db.execute("SELECT * FROM chunks ORDER BY path, id LIMIT ?", (limit,))]
    finally:
        db.close()
