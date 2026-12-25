"""SQLite state for PaperRead's paper-discovery and reading-planning workspace.

Imported-paper status and dates remain canonical in each paper's item.json. This
database owns research discovery metadata, candidate membership, and legacy
planning records (kept for compatibility with earlier releases).
"""
from __future__ import annotations

import json
import re
import sqlite3
from contextlib import contextmanager
from datetime import date, datetime, timezone
from pathlib import Path
from uuid import uuid4

from .i18n import tr

DEFAULT_STATUSES = [
    {"id": "unread", "label": "待閱讀", "color": "#8b8b8b", "position": 0, "builtin": True},  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
    {"id": "reading", "label": "閱讀中", "color": "#6b9eb1", "position": 1, "builtin": True},  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
    {"id": "organizing", "label": "待整理", "color": "#b68a54", "position": 2, "builtin": True},  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
    {"id": "done", "label": "已完成", "color": "#719879", "position": 3, "builtin": True},  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
    {"id": "paused", "label": "暫停", "color": "#9a819e", "position": 4, "builtin": True},  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
]

_UNSET = object()
NOT_REPORTED = "論文未報告"  # i18n-ok: stored matrix cell value; translated when displayed


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _connect(root: Path):
    path = Path(root) / ".paperread-planning.sqlite3"
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path, timeout=20)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA busy_timeout=20000")
    db.execute("PRAGMA synchronous=NORMAL")
    try:
        db.execute("PRAGMA journal_mode=WAL")
    except sqlite3.OperationalError:
        db.execute("PRAGMA journal_mode=DELETE")
    db.executescript("""
      CREATE TABLE IF NOT EXISTS statuses (
        id TEXT PRIMARY KEY, label TEXT NOT NULL, color TEXT NOT NULL,
        position INTEGER NOT NULL, builtin INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS saved_papers (
        paper_key TEXT PRIMARY KEY, openalex_id TEXT, doi TEXT, arxiv TEXT,
        metadata_json TEXT NOT NULL, category TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'unread', plan_json TEXT NOT NULL DEFAULT '{}',
        interested INTEGER NOT NULL DEFAULT 0, pdf_url TEXT NOT NULL DEFAULT '',
        pdf_state TEXT NOT NULL DEFAULT 'pending', pdf_error TEXT NOT NULL DEFAULT '', manual_order INTEGER NOT NULL DEFAULT 0,
        library_id TEXT NOT NULL DEFAULT '', created TEXT NOT NULL, updated TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS candidates (
        paper_key TEXT PRIMARY KEY, metadata_json TEXT NOT NULL,
        summary_markdown TEXT NOT NULL DEFAULT '', summary_model TEXT NOT NULL DEFAULT '', summary_updated TEXT NOT NULL DEFAULT '',
        summary_status TEXT NOT NULL DEFAULT '', summary_error TEXT NOT NULL DEFAULT '',
        created TEXT NOT NULL, updated TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS paper_summaries (
        paper_key TEXT PRIMARY KEY, metadata_json TEXT NOT NULL, summary_markdown TEXT NOT NULL,
        summary_model TEXT NOT NULL DEFAULT '', created TEXT NOT NULL, updated TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS paper_summary_trash (
        trash_id TEXT PRIMARY KEY, paper_key TEXT NOT NULL, metadata_json TEXT NOT NULL,
        summary_markdown TEXT NOT NULL, summary_model TEXT NOT NULL DEFAULT '',
        created TEXT NOT NULL, updated TEXT NOT NULL, deleted_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS milestones (
        id TEXT PRIMARY KEY, series_id TEXT NOT NULL, title TEXT NOT NULL,
        start_date TEXT NOT NULL, end_date TEXT NOT NULL DEFAULT '',
        recurrence TEXT NOT NULL DEFAULT 'once', color TEXT NOT NULL DEFAULT '#6b9eb1',
        linked_json TEXT NOT NULL DEFAULT '[]', exceptions_json TEXT NOT NULL DEFAULT '{}',
        created TEXT NOT NULL, updated TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS follows (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, value TEXT NOT NULL,
        label TEXT NOT NULL, last_checked TEXT NOT NULL DEFAULT '',
        results_json TEXT NOT NULL DEFAULT '[]', created TEXT NOT NULL,
        UNIQUE(kind, value)
      );
      CREATE TABLE IF NOT EXISTS cache (
        cache_key TEXT PRIMARY KEY, payload_json TEXT NOT NULL, updated TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS skipped (paper_key TEXT PRIMARY KEY, created TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS reminder_claims (
        event_key TEXT PRIMARY KEY, claimed_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS comparisons (
        id TEXT PRIMARY KEY, title TEXT NOT NULL,
        paper_ids_json TEXT NOT NULL DEFAULT '[]',
        papers_json TEXT NOT NULL DEFAULT '[]',
        dimensions_json TEXT NOT NULL DEFAULT '[]',
        focus TEXT NOT NULL DEFAULT '',
        body_markdown TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        usage_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'saved',
        obsidian_path TEXT NOT NULL DEFAULT '',
        matrix_id TEXT NOT NULL DEFAULT '',
        created TEXT NOT NULL, updated TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS library_chats (
        id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '',
        scope_json TEXT NOT NULL DEFAULT '{}',
        messages_json TEXT NOT NULL DEFAULT '[]',
        created TEXT NOT NULL, updated TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS comparison_matrices (
        id TEXT PRIMARY KEY, title TEXT NOT NULL,
        paper_ids_json TEXT NOT NULL DEFAULT '[]',
        focus TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        created TEXT NOT NULL, updated TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS matrix_columns (
        id TEXT PRIMARY KEY, matrix_id TEXT NOT NULL,
        name TEXT NOT NULL, prompt_hint TEXT NOT NULL DEFAULT '',
        position INTEGER NOT NULL DEFAULT 0,
        created TEXT NOT NULL, updated TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS matrix_cells (
        id TEXT PRIMARY KEY, matrix_id TEXT NOT NULL,
        paper_id TEXT NOT NULL, column_id TEXT NOT NULL,
        value TEXT NOT NULL DEFAULT '',
        evidence_json TEXT NOT NULL DEFAULT '[]',
        structured_json TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'empty',
        edited_by_user INTEGER NOT NULL DEFAULT 0,
        error TEXT NOT NULL DEFAULT '',
        updated TEXT NOT NULL,
        UNIQUE(matrix_id, paper_id, column_id)
      );
    """)
    columns = {r[1] for r in db.execute("PRAGMA table_info(saved_papers)")}
    if "manual_order" not in columns:
        db.execute("ALTER TABLE saved_papers ADD COLUMN manual_order INTEGER NOT NULL DEFAULT 0")
    if "archived" not in columns:
        db.execute("ALTER TABLE saved_papers ADD COLUMN archived INTEGER NOT NULL DEFAULT 0")
    candidate_columns = {r[1] for r in db.execute("PRAGMA table_info(candidates)")}
    for name, declaration in (("summary_markdown", "TEXT NOT NULL DEFAULT ''"), ("summary_model", "TEXT NOT NULL DEFAULT ''"), ("summary_updated", "TEXT NOT NULL DEFAULT ''"), ("summary_status", "TEXT NOT NULL DEFAULT ''"), ("summary_error", "TEXT NOT NULL DEFAULT ''")):
        if name not in candidate_columns:
            db.execute(f"ALTER TABLE candidates ADD COLUMN {name} {declaration}")
    cell_columns = {r[1] for r in db.execute("PRAGMA table_info(matrix_cells)")}
    if "structured_json" not in cell_columns:
        db.execute("ALTER TABLE matrix_cells ADD COLUMN structured_json TEXT NOT NULL DEFAULT ''")
    existing = db.execute("SELECT count(*) FROM statuses").fetchone()[0]
    if not existing:
        db.executemany("INSERT INTO statuses(id,label,color,position,builtin) VALUES(?,?,?,?,?)",
                        [(s["id"], s["label"], s["color"], s["position"], 1) for s in DEFAULT_STATUSES])
    db.commit()
    return db


@contextmanager
def _db(root: Path):
    db = _connect(root)
    try:
        yield db
    except Exception:
        db.rollback()
        raise
    finally:
        try:
            mode_row = db.execute("PRAGMA journal_mode").fetchone()
            if mode_row and str(mode_row[0]).lower() == "wal":
                db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        except sqlite3.Error:
            pass
        db.close()


def recover_interrupted(root: Path):
    with _db(root) as db:
        db.execute("UPDATE saved_papers SET pdf_state='failed', pdf_error='上次下載中斷，可重新嘗試', updated=? WHERE pdf_state='running'", (_now(),))  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
        # 補格任務只活在記憶體裡；程式中斷後還標著 running 的格子要退回原本的狀態，否則永遠轉圈。
        db.execute(
            """UPDATE matrix_cells
               SET error='', status=CASE
                 WHEN TRIM(value)='' THEN 'empty'
                 WHEN value=? THEN 'not_reported'
                 ELSE 'filled' END
               WHERE status='running'""",
            (NOT_REPORTED,),
        )
        db.commit()


def init(root: Path) -> dict:
    with _db(root) as db:
        return {"statuses": [dict(r) for r in db.execute("SELECT * FROM statuses ORDER BY position,id")],
                "saved": [_saved(r) for r in db.execute("SELECT * FROM saved_papers ORDER BY updated DESC")],
                "milestones": [_milestone(r) for r in db.execute("SELECT * FROM milestones ORDER BY start_date")],
                "follows": [_follow(r) for r in db.execute("SELECT * FROM follows ORDER BY created DESC")]}


def statuses(root: Path) -> list[dict]:
    with _db(root) as db:
        return [dict(r) for r in db.execute("SELECT * FROM statuses ORDER BY position,id")]


def validate_statuses(values: list[dict]) -> list[tuple[str, str, str, int, int]]:
    visible_builtins = {s["id"] for s in DEFAULT_STATUSES if s["id"] != "paused"}
    if not isinstance(values, list) or len(values) < len(visible_builtins) or len(values) > 30:
        raise ValueError("狀態列設定不正確")  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
    known = visible_builtins
    ids = set()
    rows = []
    for pos, item in enumerate(values):
        if not isinstance(item, dict):
            raise ValueError("狀態列設定不正確")  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
        sid = str(item.get("id", ""))[:40]
        label = str(item.get("label", "")).strip()[:32]
        if not sid or sid in ids or not label:
            raise ValueError("每個狀態都需要不重複的識別碼與名稱")  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
        ids.add(sid)
        builtin = sid in known or sid == "paused"
        if not builtin and not sid.startswith("custom-"):
            raise ValueError("自訂狀態識別碼格式不正確")  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
        color = str(item.get("color") or "#8b8b8b")[:16]
        if not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
            raise ValueError("狀態色彩格式不正確")  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
        rows.append((sid, label, color, pos, 1 if builtin else 0))
    if not known.issubset(ids):
        raise ValueError("內建狀態不能刪除")  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
    return rows


def save_statuses(root: Path, values: list[dict], moves: dict | None = None) -> list[dict]:
    rows = validate_statuses(values)
    ids = {row[0] for row in rows}
    moves = moves or {}
    with _db(root) as db:
        old = {r["id"]: dict(r) for r in db.execute("SELECT * FROM statuses")}
        # Preserve the old paused status row and any associated item values as
        # hidden legacy data. It no longer appears in the UI or accepts new moves.
        if "paused" in old and "paused" not in ids:
            p = old["paused"]
            rows.append(("paused", p["label"], p["color"], p["position"], p["builtin"]))
            ids.add("paused")
        removed = set(old) - ids
        for sid in removed:
            target = str(moves.get(sid) or "")
            if not target or target not in ids:
                raise ValueError("刪除狀態前，請指定論文要移到哪一欄")  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
        db.execute("BEGIN IMMEDIATE")
        db.execute("DELETE FROM statuses")
        db.executemany("INSERT INTO statuses(id,label,color,position,builtin) VALUES(?,?,?,?,?)", rows)
        db.commit()
    return statuses(root)


def _saved(row):
    d = dict(row)
    d["metadata"] = json.loads(d.pop("metadata_json"))
    d["plan"] = json.loads(d.pop("plan_json") or "{}")
    d["interested"] = bool(d["interested"])
    d["archived"] = bool(d.get("archived", 0))
    try:
        cats = json.loads(d.get("category") or "[]")
        d["categories"] = cats if isinstance(cats, list) else [str(cats)]
    except (TypeError, json.JSONDecodeError):
        d["categories"] = [d["category"]] if d.get("category") else []
    d["category"] = d["categories"][0] if d["categories"] else ""
    return d


def _milestone(row):
    d = dict(row)
    d["linked"] = json.loads(d.pop("linked_json") or "[]")
    d["exceptions"] = json.loads(d.pop("exceptions_json") or "{}")
    return d


def _follow(row):
    d = dict(row)
    d["results"] = json.loads(d.pop("results_json") or "[]")
    return d


def upsert_saved(root: Path, paper_key: str, work: dict, category: str = "", plan: dict | None = None,
                 interested: bool = False, pdf_url: str = "") -> dict:
    now = _now()
    metadata = {k: work.get(k) for k in ("id", "openalex_id", "doi", "arxiv", "title", "authors", "year", "venue", "abstract", "cited_by_count", "is_oa", "url", "source")}
    categories = category if isinstance(category, list) else ([category] if category else [])
    categories_json = json.dumps(list(dict.fromkeys(str(c)[:80] for c in categories if str(c).strip())), ensure_ascii=False)
    with _db(root) as db:
        db.execute("""INSERT INTO saved_papers(paper_key,openalex_id,doi,arxiv,metadata_json,category,status,plan_json,interested,pdf_url,pdf_state,created,updated)
          VALUES(?,?,?,?,?,?,'unread',?,?,?,'pending',?,?)
          ON CONFLICT(paper_key) DO UPDATE SET metadata_json=excluded.metadata_json, category=CASE WHEN excluded.category='[]' THEN saved_papers.category ELSE excluded.category END,
          plan_json=excluded.plan_json, interested=excluded.interested, pdf_url=CASE WHEN excluded.pdf_url='' THEN saved_papers.pdf_url ELSE excluded.pdf_url END, updated=excluded.updated""",
          (paper_key, metadata.get("openalex_id"), metadata.get("doi"), metadata.get("arxiv"), json.dumps(metadata, ensure_ascii=False), categories_json,
           json.dumps(plan or {}, ensure_ascii=False), int(interested), pdf_url, now, now))
        db.commit()
        return _saved(db.execute("SELECT * FROM saved_papers WHERE paper_key=?", (paper_key,)).fetchone())


def saved(root: Path, paper_key: str) -> dict | None:
    with _db(root) as db:
        row = db.execute("SELECT * FROM saved_papers WHERE paper_key=?", (paper_key,)).fetchone()
        return _saved(row) if row else None


def get_saved(root: Path) -> list[dict]:
    with _db(root) as db:
        return [_saved(r) for r in db.execute("SELECT * FROM saved_papers ORDER BY updated DESC")]


def candidate_add(root: Path, paper_key: str, work: dict) -> dict:
    now = _now()
    allowed = ("id", "openalex_id", "doi", "arxiv", "title", "authors", "year", "venue", "abstract", "cited_by_count", "is_oa", "pdf_url", "url", "source")
    metadata = {k: work.get(k) for k in allowed}
    with _db(root) as db:
        db.execute("""INSERT INTO candidates(paper_key,metadata_json,summary_status,created,updated) VALUES(?,?, 'queued',?,?)
          ON CONFLICT(paper_key) DO UPDATE SET metadata_json=excluded.metadata_json,updated=excluded.updated""",
          (paper_key, json.dumps(metadata, ensure_ascii=False), now, now))
        db.execute("UPDATE candidates SET summary_status='ready' WHERE paper_key=? AND EXISTS (SELECT 1 FROM paper_summaries WHERE paper_key=?)", (paper_key, paper_key))
        db.commit()
        row = db.execute("SELECT * FROM candidates WHERE paper_key=?", (paper_key,)).fetchone()
    result = _candidate(row)
    result.update(summary(root, paper_key) or {})
    return result


def _candidate(row):
    d = dict(row)
    d["paper"] = json.loads(d.pop("metadata_json"))
    return d


def candidates(root: Path) -> list[dict]:
    with _db(root) as db:
        values = [_candidate(r) for r in db.execute("SELECT * FROM candidates ORDER BY created DESC")]
    summaries = {x["paper_key"]: x for x in summaries_list(root)}
    return [{**value, **summaries.get(value["paper_key"], {})} for value in values]


def candidate_remove(root: Path, paper_key: str) -> bool:
    with _db(root) as db:
        cur = db.execute("DELETE FROM candidates WHERE paper_key=?", (paper_key,))
        db.commit()
        return cur.rowcount > 0


def candidate_save_summary(root: Path, paper_key: str, markdown: str, model: str = "") -> dict | None:
    with _db(root) as db:
        now = _now()
        row = db.execute("SELECT metadata_json FROM candidates WHERE paper_key=?", (paper_key,)).fetchone()
        if not row:
            return None
        db.execute("INSERT INTO paper_summaries(paper_key,metadata_json,summary_markdown,summary_model,created,updated) VALUES(?,?,?,?,?,?)"
                   " ON CONFLICT(paper_key) DO UPDATE SET metadata_json=excluded.metadata_json,summary_markdown=excluded.summary_markdown,summary_model=excluded.summary_model,updated=excluded.updated",
                   (paper_key, row["metadata_json"], markdown[:100000], model[:200], now, now))
        db.execute("UPDATE candidates SET summary_status='ready',summary_error='',summary_updated=?,summary_model=?,updated=? WHERE paper_key=?",
                   (now, model[:200], now, paper_key))
        db.commit()
        row = db.execute("SELECT * FROM paper_summaries WHERE paper_key=?", (paper_key,)).fetchone()
    return _summary(row) if row else None


def candidate_summary_status(root: Path, paper_key: str, status: str, error: str = "") -> bool:
    if status not in ("queued", "running", "failed", "ready"):
         raise ValueError(tr("摘要狀態不正確"))
    with _db(root) as db:
        cur = db.execute("UPDATE candidates SET summary_status=?,summary_error=?,updated=? WHERE paper_key=?",
                         (status, error[:1000], _now(), paper_key))
        db.commit()
        return cur.rowcount == 1


def recover_candidate_summaries(root: Path) -> int:
    """Requeue jobs interrupted by an application shutdown."""
    with _db(root) as db:
        cur = db.execute("UPDATE candidates SET summary_status='queued',summary_error='上次整理中斷，已重新排入佇列。',updated=? WHERE summary_status='running'", # i18n-dom: 固定儲存繁中，前端顯示時翻譯。
                         (_now(),))
        db.commit()
        return cur.rowcount


def candidate_summary_queue(root: Path, limit: int = 5) -> list[dict]:
    with _db(root) as db:
        rows = db.execute("SELECT * FROM candidates WHERE summary_status='queued' AND paper_key NOT IN (SELECT paper_key FROM paper_summaries) ORDER BY created LIMIT ?", (max(1, min(5, limit)),)).fetchall()
    return [_candidate(row) for row in rows]


def candidate_summary_claim(root: Path, paper_keys: list[str]) -> list[dict]:
    if not paper_keys:
        return []
    with _db(root) as db:
        db.execute("BEGIN IMMEDIATE")
        placeholders = ",".join("?" for _ in paper_keys)
        db.execute(f"UPDATE candidates SET summary_status='running',summary_error='',updated=? WHERE summary_status='queued' AND paper_key IN ({placeholders})",
                   [_now(), *paper_keys])
        rows = db.execute(f"SELECT * FROM candidates WHERE summary_status='running' AND paper_key IN ({placeholders})", paper_keys).fetchall()
        db.commit()
    return [_candidate(row) for row in rows]


def _summary(row):
    value = dict(row)
    value["paper"] = json.loads(value.pop("metadata_json"))
    return value


def summary(root: Path, paper_key: str) -> dict | None:
    with _db(root) as db:
        row = db.execute("SELECT * FROM paper_summaries WHERE paper_key=?", (paper_key,)).fetchone()
    return _summary(row) if row else None


def summaries_list(root: Path) -> list[dict]:
    with _db(root) as db:
        return [_summary(row) for row in db.execute("SELECT * FROM paper_summaries ORDER BY updated DESC")]


def summary_move_to_trash(root: Path, paper_key: str) -> dict | None:
    """Move an organized summary to the app Trash without touching its paper."""
    with _db(root) as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT * FROM paper_summaries WHERE paper_key=?", (paper_key,)).fetchone()
        if not row:
            db.rollback()
            return None
        trash_id = uuid4().hex
        deleted_at = _now()
        db.execute("INSERT INTO paper_summary_trash(trash_id,paper_key,metadata_json,summary_markdown,summary_model,created,updated,deleted_at) VALUES(?,?,?,?,?,?,?,?)",
                   (trash_id, row["paper_key"], row["metadata_json"], row["summary_markdown"], row["summary_model"], row["created"], row["updated"], deleted_at))
        db.execute("DELETE FROM paper_summaries WHERE paper_key=?", (paper_key,))
        db.execute("UPDATE candidates SET summary_markdown='',summary_model='',summary_updated='',summary_status='',summary_error='',updated=? WHERE paper_key=?",
                   (deleted_at, paper_key))
        db.commit()
        return {**_summary(row), "trash_id": trash_id, "deleted": deleted_at}


def summary_trash_items(root: Path) -> list[dict]:
    with _db(root) as db:
        rows = db.execute("SELECT * FROM paper_summary_trash ORDER BY deleted_at DESC").fetchall()
    return [{**_summary(row), "name": row["trash_id"], "type": "summary", "deleted": row["deleted_at"]} for row in rows]


def summary_trash_restore(root: Path, trash_id: str) -> bool:
    with _db(root) as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT * FROM paper_summary_trash WHERE trash_id=?", (trash_id,)).fetchone()
        if not row:
            raise ValueError(tr("回收站裡沒有這份摘要"))
        if db.execute("SELECT 1 FROM paper_summaries WHERE paper_key=?", (row["paper_key"],)).fetchone():
            raise ValueError(tr("這篇論文已有摘要；請先移除目前的摘要，再還原這份摘要。"))
        db.execute("INSERT INTO paper_summaries(paper_key,metadata_json,summary_markdown,summary_model,created,updated) VALUES(?,?,?,?,?,?)",
                   (row["paper_key"], row["metadata_json"], row["summary_markdown"], row["summary_model"], row["created"], row["updated"]))
        db.execute("DELETE FROM paper_summary_trash WHERE trash_id=?", (trash_id,))
        now = _now()
        db.execute("UPDATE candidates SET summary_markdown=?,summary_model=?,summary_updated=?,summary_status='ready',summary_error='',updated=? WHERE paper_key=?",
                   (row["summary_markdown"], row["summary_model"], row["updated"], now, row["paper_key"]))
        db.commit()
        return True


def summary_trash_purge(root: Path, trash_id: str) -> int:
    with _db(root) as db:
        cur = db.execute("DELETE FROM paper_summary_trash WHERE trash_id=?", (trash_id,))
        db.commit()
        return cur.rowcount


def summary_trash_empty(root: Path) -> int:
    with _db(root) as db:
        cur = db.execute("DELETE FROM paper_summary_trash")
        db.commit()
        return cur.rowcount


def summary_trash_count(root: Path) -> int:
    with _db(root) as db:
        return db.execute("SELECT count(*) FROM paper_summary_trash").fetchone()[0]


def update_saved(root: Path, paper_key: str, **fields):
    allowed = {"pdf_state", "pdf_error", "library_id", "status", "category", "plan_json", "interested", "manual_order", "archived"}
    sets = [f"{k}=?" for k in fields if k in allowed]
    values = [fields[k] for k in fields if k in allowed]
    if not sets:
        return
    sets.append("updated=?")
    values.extend((_now(), paper_key))
    with _db(root) as db:
        db.execute(f"UPDATE saved_papers SET {','.join(sets)} WHERE paper_key=?", values)
        db.commit()


def claim_pdf_download(root: Path, paper_key: str) -> bool:
    """Atomically claim one pending/failed PDF job across duplicate requests."""
    with _db(root) as db:
        db.execute("BEGIN IMMEDIATE")
        cur = db.execute("UPDATE saved_papers SET pdf_state='running',pdf_error='',updated=? WHERE paper_key=? AND pdf_state IN ('pending','failed')",
                         (_now(), paper_key))
        db.commit()
        return cur.rowcount == 1


def move_saved_status(root: Path, old: str, new: str):
    with _db(root) as db:
        db.execute("UPDATE saved_papers SET status=?,updated=? WHERE status=?", (new, _now(), old))
        db.commit()


def add_milestone(root: Path, data: dict) -> dict:
    title = str(data.get("title", "")).strip()[:160]
    start = str(data.get("start_date", ""))
    if not title or len(start) != 10:
        raise ValueError("請填寫里程碑名稱與日期")  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
    end = str(data.get("end_date") or start)
    try:
        start = date.fromisoformat(start).isoformat()
        end = date.fromisoformat(end).isoformat()
    except ValueError as exc:
        raise ValueError("里程碑日期格式不正確") from exc  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
    if end < start:
        raise ValueError("里程碑結束日期不能早於開始日期")  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
    recurrence = data.get("recurrence", "once")
    if recurrence not in ("once", "weekly"):
        raise ValueError("目前只支援單次或每週重複")  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
    linked = data.get("linked") or []
    if not isinstance(linked, list) or len(linked) > 200:
        raise ValueError("關聯論文格式不正確")  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
    exceptions = data.get("exceptions") or {}
    if not isinstance(exceptions, dict):
        raise ValueError("重複場次設定格式不正確")  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
    if len(json.dumps(exceptions, ensure_ascii=False)) > 30000:
        raise ValueError("重複場次設定內容過多")  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
    cancelled = exceptions.get("cancelled") or []
    overrides = exceptions.get("overrides") or {}
    if not isinstance(cancelled, list) or not isinstance(overrides, dict) or len(cancelled) > 500 or len(overrides) > 500:
        raise ValueError("重複場次設定格式不正確")  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
    try:
        for occurrence in cancelled:
            date.fromisoformat(str(occurrence))
        for occurrence, override in overrides.items():
            date.fromisoformat(str(occurrence))
            if not isinstance(override, dict):
                raise ValueError
            moved_start = date.fromisoformat(str(override.get("start_date") or occurrence))
            moved_end = date.fromisoformat(str(override.get("end_date") or moved_start.isoformat()))
            if moved_end < moved_start or not isinstance(override.get("linked", []), list) or len(override.get("linked", [])) > 200:
                raise ValueError
    except (TypeError, ValueError) as exc:
        raise ValueError("重複場次日期或關聯論文格式不正確") from exc  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
    color = str(data.get("color") or "#6b9eb1")
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
        raise ValueError("里程碑色彩格式不正確")  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
    mid = str(data.get("id") or "m-" + uuid4().hex)
    series = str(data.get("series_id") or mid)
    now = _now()
    with _db(root) as db:
        db.execute("""INSERT INTO milestones(id,series_id,title,start_date,end_date,recurrence,color,linked_json,exceptions_json,created,updated)
          VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,start_date=excluded.start_date,end_date=excluded.end_date,
          recurrence=excluded.recurrence,color=excluded.color,linked_json=excluded.linked_json,exceptions_json=excluded.exceptions_json,updated=excluded.updated""",
          (mid, series, title, start, end, recurrence, color, json.dumps(linked),
           json.dumps(exceptions, ensure_ascii=False), now, now))
        db.commit()
        return _milestone(db.execute("SELECT * FROM milestones WHERE id=?", (mid,)).fetchone())


def delete_milestone(root: Path, mid: str, whole_series: bool = False):
    with _db(root) as db:
        row = db.execute("SELECT series_id FROM milestones WHERE id=?", (mid,)).fetchone()
        if not row:
            return False
        if whole_series:
            db.execute("DELETE FROM milestones WHERE series_id=?", (row[0],))
        else:
            db.execute("DELETE FROM milestones WHERE id=?", (mid,))
        db.commit()
        return True


def add_follow(root: Path, kind: str, value: str, label: str = "") -> dict:
    if kind not in ("topic", "author") or not value.strip():
        raise ValueError("追蹤專案需要主題或作者資料")  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
    if kind == "author":
        value = value.rstrip("/").split("/")[-1]
        if not re.fullmatch(r"A\d+", value):
            raise ValueError("請先從作者搜尋結果選定 OpenAlex 作者，避免追蹤到同名作者。")  # i18n-ok: Research 工作區訊息依產品規格固定使用繁體中文。
    fid = "f-" + uuid4().hex
    with _db(root) as db:
        db.execute("INSERT OR IGNORE INTO follows(id,kind,value,label,created) VALUES(?,?,?,?,?)",
                   (fid, kind, value[:500], (label or value)[:160], _now()))
        db.commit()
        row = db.execute("SELECT * FROM follows WHERE kind=? AND value=?", (kind, value[:500])).fetchone()
        return _follow(row)


def update_follow(root: Path, fid: str, checked: str, results: list):
    with _db(root) as db:
        db.execute("UPDATE follows SET last_checked=?,results_json=? WHERE id=?", (checked, json.dumps(results, ensure_ascii=False), fid))
        db.commit()


def remove_follow(root: Path, fid: str):
    with _db(root) as db:
        db.execute("DELETE FROM follows WHERE id=?", (fid,))
        db.commit()


def get_follows(root: Path):
    with _db(root) as db:
        return [_follow(r) for r in db.execute("SELECT * FROM follows ORDER BY created DESC")]


def cache_get(root: Path, key: str):
    with _db(root) as db:
        row = db.execute("SELECT payload_json,updated FROM cache WHERE cache_key=?", (key,)).fetchone()
        return (json.loads(row[0]), row[1]) if row else (None, "")


def cache_put(root: Path, key: str, payload: dict):
    with _db(root) as db:
        db.execute("INSERT INTO cache(cache_key,payload_json,updated) VALUES(?,?,?) ON CONFLICT(cache_key) DO UPDATE SET payload_json=excluded.payload_json,updated=excluded.updated",
                   (key, json.dumps(payload, ensure_ascii=False), _now()))
        db.commit()


# The reading-path map is intentionally a single, versioned snapshot per
# library.  Keeping it in the existing cache table avoids a second migration
# for a small piece of workspace state, while the dedicated key means normal
# discovery-cache expiry rules never apply to it.
READING_PATH_CACHE_KEY = "reading-path:latest"


# Reading-path roles are stored as fixed ids; the frontend localizes them.
# Each id lists the hints (zh and en) used to map free text from the model or
# from older saved paths.  Order matters: the first matching id wins.
PATH_ROLES = {
    "start": ("起點", "start", "core paper", "seed"),  # i18n-ok: matching hint
    "prerequisite": ("先備", "背景", "prerequisite", "background"),  # i18n-ok: matching hint
    "foundation": ("基礎", "入門", "foundation", "intro", "basic"),  # i18n-ok: matching hint
    "mainstream": ("主流", "mainstream"),  # i18n-ok: matching hint
    "representative": ("代表", "representative", "baseline", "benchmark"),  # i18n-ok: matching hint
    "frontier": ("前沿", "突破", "frontier", "breakthrough", "cutting", "state of the art"),  # i18n-ok: matching hint
    "extension": ("延伸", "extension", "further", "follow"),  # i18n-ok: matching hint
}


def path_role(value) -> str:
    text = str(value or "").strip().lower().replace("-", " ").replace("_", " ")
    if text in PATH_ROLES:
        return text
    return next((rid for rid, hints in PATH_ROLES.items() if any(h in text for h in hints)), "extension")


def _with_role_ids(record):
    if isinstance(record, dict) and isinstance(record.get("results"), list):
        record["results"] = [{**step, "role": path_role(step.get("role"))} if isinstance(step, dict) else step
                             for step in record["results"]]
    return record


def latest_reading_path(root: Path) -> dict | None:
    value, _ = cache_get(root, READING_PATH_CACHE_KEY)
    return _with_role_ids(value) if isinstance(value, dict) else None


def _validate_reading_path_steps(steps: list[dict]) -> list[str]:
    keys = [str(step.get("paper_key") or "").strip() for step in steps if isinstance(step, dict)]
    if not keys or len(keys) != len(steps) or len(set(keys)) != len(keys):
        raise ValueError(tr("閱讀路徑資料不完整，請重新產生。"))
    return keys


def replace_reading_path(root: Path, snapshot: dict) -> dict:
    steps = list(snapshot.get("results") or [])
    _validate_reading_path_steps(steps)
    now = _now()
    record = {**snapshot, "path_id": "rp-" + uuid4().hex, "revision": 1,
              "created_at": now, "updated_at": now, "relations": [],
              "relations_checked_at": "", "relations_error": ""}
    with _db(root) as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("INSERT INTO cache(cache_key,payload_json,updated) VALUES(?,?,?) "
                   "ON CONFLICT(cache_key) DO UPDATE SET payload_json=excluded.payload_json,updated=excluded.updated",
                   (READING_PATH_CACHE_KEY, json.dumps(record, ensure_ascii=False), now))
        db.commit()
    return _with_role_ids(record)


def reorder_reading_path(root: Path, path_id: str, revision: int, paper_keys: list[str]) -> dict:
    with _db(root) as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT payload_json FROM cache WHERE cache_key=?", (READING_PATH_CACHE_KEY,)).fetchone()
        record = json.loads(row[0]) if row else None
        if not isinstance(record, dict) or record.get("path_id") != path_id:
            raise ValueError(tr("這份閱讀路徑已被較新的結果取代，請重新載入。"))
        if int(record.get("revision") or 0) != int(revision):
            raise ValueError(tr("閱讀路徑已在其他頁面更新，請重新載入後再調整。"))
        current = _validate_reading_path_steps(list(record.get("results") or []))
        order = [str(key or "").strip() for key in paper_keys]
        if len(order) != len(current) or len(set(order)) != len(order) or set(order) != set(current):
            raise ValueError(tr("閱讀順序必須包含目前路徑中的每一篇論文，且不能重複。"))
        by_key = {step["paper_key"]: step for step in record["results"]}
        record["results"] = [{**by_key[key], "priority": index + 1} for index, key in enumerate(order)]
        record["manual_order"] = True
        record["revision"] = int(record["revision"]) + 1
        record["updated_at"] = _now()
        db.execute("UPDATE cache SET payload_json=?,updated=? WHERE cache_key=?",
                   (json.dumps(record, ensure_ascii=False), record["updated_at"], READING_PATH_CACHE_KEY))
        db.commit()
    return _with_role_ids(record)


def save_reading_path_relations(root: Path, path_id: str, revision: int, relations: list[dict], *, checked_at: str = "", error: str = "") -> dict:
    with _db(root) as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT payload_json FROM cache WHERE cache_key=?", (READING_PATH_CACHE_KEY,)).fetchone()
        record = json.loads(row[0]) if row else None
        if not isinstance(record, dict) or record.get("path_id") != path_id:
            raise ValueError(tr("這份閱讀路徑已被較新的結果取代，請重新載入。"))
        if int(record.get("revision") or 0) != int(revision):
            raise ValueError(tr("閱讀路徑已在其他頁面更新，請重新載入後再更新引用資料。"))
        valid_keys = set(_validate_reading_path_steps(list(record.get("results") or [])))
        clean, seen = [], set()
        for relation in relations or []:
            if not isinstance(relation, dict):
                continue
            source = str(relation.get("source") or "").strip()
            target = str(relation.get("target") or "").strip()
            pair = (source, target)
            if source not in valid_keys or target not in valid_keys or source == target or pair in seen:
                continue
            seen.add(pair)
            clean.append({"source": source, "target": target, "evidence": "openalex"})
        record["relations"] = clean
        record["relations_checked_at"] = checked_at or _now()
        record["relations_error"] = str(error or "")[:500]
        record["revision"] = int(record["revision"]) + 1
        record["updated_at"] = _now()
        db.execute("UPDATE cache SET payload_json=?,updated=? WHERE cache_key=?",
                   (json.dumps(record, ensure_ascii=False), record["updated_at"], READING_PATH_CACHE_KEY))
        db.commit()
    return _with_role_ids(record)


def skip(root: Path, key: str):
    with _db(root) as db:
        db.execute("INSERT OR IGNORE INTO skipped(paper_key,created) VALUES(?,?)", (key, _now()))
        db.commit()


def skipped(root: Path):
    with _db(root) as db:
        return {r[0] for r in db.execute("SELECT paper_key FROM skipped")}


def claim_reminders(root: Path, candidates: list[dict]) -> list[dict]:
    claimed = []
    with _db(root) as db:
        db.execute("BEGIN IMMEDIATE")
        for event in candidates:
            cur = db.execute("INSERT OR IGNORE INTO reminder_claims(event_key,claimed_at) VALUES(?,?)", (event["key"], _now()))
            if cur.rowcount:
                claimed.append(event)
        db.commit()
    return claimed


_TITLE_ACRONYMS = {
    "VLM", "VLMS", "LLM", "LLMS", "AI", "RL", "SFT", "DPO", "GRPO", "PPO",
    "3D", "2D", "QA", "PDF", "OCR", "RAG", "MLP", "IOU", "OD", "VQA", "GPT",
    "R1", "NLP", "CVPR", "ICCV", "ECCV", "ICLR", "ICML", "NEURIPS", "ACL",
}
_TITLE_SMALL_WORDS = {"a", "an", "and", "as", "at", "by", "for", "from", "in", "into", "of", "on", "or", "the", "to", "via", "with"}


def _smart_title_case_en(text: str) -> str:
    s = str(text or "").strip()

    def titleize_run(run_text: str) -> str:
        letters = [ch for ch in run_text if ch.isascii() and ch.isalpha()]
        if len(letters) < 14:
            return run_text
        if sum(1 for ch in letters if ch.isupper()) / len(letters) < 0.85:
            return run_text

        def fix_word(match):
            word = match.group(0)
            idx = match.start()
            upper = word.upper()
            if upper in _TITLE_ACRONYMS:
                return "VLMs" if upper == "VLMS" else ("LLMs" if upper == "LLMS" else upper)
            low = word.lower()
            prev = run_text[:idx]
            after_punct = bool(re.search(r"[?:!—]\s*$", prev))
            if idx > 0 and not after_punct and low in _TITLE_SMALL_WORDS:
                return low
            return low.capitalize()

        return re.sub(r"[A-Za-z0-9]+", fix_word, run_text)

    # Match contiguous English title/phrase runs (3+ words) so CJK acronyms like REC/OVD/CUT3R stay intact.
    return re.sub(r"[A-Z][A-Za-z0-9'?-]*(?:\s+[A-Za-z0-9'?-]+){2,}", lambda m: titleize_run(m.group(0)), s)


def _strip_balanced_citations(text: str) -> str:
    out = []
    i = 0
    n = len(text)
    while i < n:
        if text[i] == "[" and re.match(r"\[P\d+\s*[|·]", text[i:]):
            depth = 0
            j = i
            while j < n:
                if text[j] == "[":
                    depth += 1
                elif text[j] == "]":
                    depth -= 1
                    if depth == 0:
                        j += 1
                        break
                elif text[j] == "\n":
                    break
                j += 1
            if depth == 0:
                i = j
                continue
        out.append(text[i])
        i += 1
    return "".join(out)


def _clean_preview_line(line: str) -> str:
    cleaned = _strip_balanced_citations(line)
    cleaned = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", cleaned)
    cleaned = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", cleaned)
    cleaned = re.sub(r"[`*_~]+", "", cleaned)
    cleaned = re.sub(r"^\s*(?:[-*•]+|\d+[.)])\s*", "", cleaned)
    cleaned = re.sub(r"^\s*(?:P\d+|\[P\d+\])\s*[:：]\s*", "", cleaned)  # i18n-ok: regex pattern
    cleaned = re.sub(r"\s*\]\s*$", "", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return _smart_title_case_en(cleaned)


def _strip_markdown_preview(md: str, dimensions: list[str] | None = None, limit: int = 160) -> str:
    text = re.sub(r"\A---\s*\n.*?\n---\s*\n", "", str(md or ""), flags=re.S).strip()
    if text:
        sections: list[tuple[str, list[str]]] = []
        cur_heading = ""
        cur_lines: list[str] = []
        for raw_line in text.splitlines():
            stripped = raw_line.strip()
            if not stripped:
                continue
            hm = re.match(r"^##\s+(.+?)\s*$", stripped)
            if hm:
                if cur_lines:
                    sections.append((cur_heading, cur_lines))
                cur_heading = hm.group(1)
                cur_lines = []
                continue
            if re.match(r"^#\s+", stripped):
                continue
            cur_lines.append(stripped)
        if cur_lines:
            sections.append((cur_heading, cur_lines))

        def pick_lines(cand_sections):
            picked: list[str] = []
            for _h, lines in cand_sections:
                for raw in lines:
                    if re.match(r"^#{3,6}\s+", raw):
                        continue
                    if re.match(r"^\|?(?:\s*:?-{3,}:?\s*\|)+\s*$", raw):
                        continue
                    if raw.startswith("|") and raw.endswith("|"):
                        continue
                    clean = _clean_preview_line(raw)
                    if not clean or len(clean) < 6:
                        continue
                    if re.match(r"^(?:本報告只比較|比較對象|只比較資料卡|以下問題)", clean):  # i18n-ok: regex pattern
                        continue
                    picked.append(clean)
                    if len(" ".join(picked)) >= limit:
                        return picked
            return picked

        non_refs = [
            (h, ls) for (h, ls) in sections
            if not re.search(r"參考論文", h)  # i18n-ok: regex pattern
        ]
        preferred = [
            (h, ls) for (h, ls) in non_refs
            if not re.search(r"比較範圍|比較對象|論文對照表", h)  # i18n-ok: regex pattern
        ]
        chosen = pick_lines(preferred) or pick_lines(non_refs)
        joined = re.sub(r"\s+", " ", " ".join(chosen)).strip()
        if joined:
            return (joined[:limit].rstrip() + "…") if len(joined) > limit else joined

    dims = [str(d or "").strip() for d in (dimensions or []) if str(d or "").strip()]
    if dims:
        return " · ".join(dims[:5])
    return ""


def _comparison_row(row, *, include_body: bool = False) -> dict:
    papers = json.loads(row["papers_json"] or "[]")
    paper_ids = json.loads(row["paper_ids_json"] or "[]")
    dimensions = json.loads(row["dimensions_json"] or "[]")
    usage_data = json.loads(row["usage_json"] or "{}")
    body = row["body_markdown"] or ""
    result = {
        "id": row["id"],
        "kind": "comparison",
        "source": "local",
        "status": row["status"] or "saved",
        "title": row["title"] or "",
        "paper_ids": paper_ids,
        "papers": papers,
        "paper_count": len(papers) or len(paper_ids),
        "dimensions": dimensions,
        "focus": row["focus"] or "",
        "model": row["model"] or "",
        "usage": usage_data,
        "obsidian_path": row["obsidian_path"] or "",
        "matrix_id": row["matrix_id"] or "",
        "preview": _strip_markdown_preview(body, dimensions),
        "created": row["created"],
        "updated": row["updated"],
    }
    if include_body:
        result["content"] = body
    return result


def list_comparisons(root: Path) -> list[dict]:
    with _db(root) as db:
        rows = db.execute(
            "SELECT * FROM comparisons WHERE status != 'deleted' ORDER BY updated DESC, created DESC"
        ).fetchall()
        return [_comparison_row(row, include_body=False) for row in rows]


def get_comparison(root: Path, comp_id: str) -> dict | None:
    with _db(root) as db:
        row = db.execute(
            "SELECT * FROM comparisons WHERE id=? AND status != 'deleted'", (str(comp_id),)
        ).fetchone()
        return _comparison_row(row, include_body=True) if row else None


def save_comparison(root: Path, record: dict) -> dict:
    comp_id = str(record.get("id") or f"cmp-{uuid4().hex[:12]}")
    now = _now()
    papers = list(record.get("papers") or [])
    paper_ids = list(record.get("paper_ids") or [p.get("id") for p in papers if isinstance(p, dict) and p.get("id")])
    dimensions = list(record.get("dimensions") or [])
    usage_data = dict(record.get("usage") or {})
    with _db(root) as db:
        db.execute(
            """INSERT INTO comparisons(id,title,paper_ids_json,papers_json,dimensions_json,focus,body_markdown,model,usage_json,status,obsidian_path,matrix_id,created,updated)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET
                 title=excluded.title, paper_ids_json=excluded.paper_ids_json, papers_json=excluded.papers_json,
                 dimensions_json=excluded.dimensions_json, focus=excluded.focus, body_markdown=excluded.body_markdown,
                 model=excluded.model, usage_json=excluded.usage_json, status=excluded.status,
                 obsidian_path=excluded.obsidian_path, matrix_id=excluded.matrix_id, updated=excluded.updated""",
            (
                comp_id,
                str(record.get("title") or "跨論文比較"),  # i18n-ok: fallback comparison title
                json.dumps(paper_ids, ensure_ascii=False),
                json.dumps(papers, ensure_ascii=False),
                json.dumps(dimensions, ensure_ascii=False),
                str(record.get("focus") or ""),
                str(record.get("content") or record.get("body_markdown") or ""),
                str(record.get("model") or ""),
                json.dumps(usage_data, ensure_ascii=False),
                str(record.get("status") or "saved"),
                str(record.get("obsidian_path") or ""),
                str(record.get("matrix_id") or ""),
                str(record.get("created") or now),
                now,
            ),
        )
        db.commit()
    return get_comparison(root, comp_id) or {}


def rename_comparison(root: Path, comp_id: str, title: str) -> dict | None:
    clean = re.sub(r"[\r\n\t]+", " ", str(title or ""))
    clean = re.sub(r"\s+", " ", clean).strip().strip("`*_#\"'『』「」")[:80]  # i18n-ok: punctuation strip set
    if not clean:
        raise ValueError(tr("比較名稱不能為空白。"))
    now = _now()
    with _db(root) as db:
        cur = db.execute(
            "UPDATE comparisons SET title=?, updated=? WHERE id=? AND status != 'deleted'",
            (clean, now, str(comp_id)),
        )
        db.commit()
        if not cur.rowcount:
            return None
    return get_comparison(root, comp_id)


def mark_comparison_exported(root: Path, comp_id: str, obsidian_path: str) -> dict | None:
    now = _now()
    with _db(root) as db:
        cur = db.execute(
            "UPDATE comparisons SET obsidian_path=?, updated=? WHERE id=? AND status != 'deleted'",
            (str(obsidian_path or ""), now, str(comp_id)),
        )
        db.commit()
        if not cur.rowcount:
            return None
    return get_comparison(root, comp_id)


def delete_comparison(root: Path, comp_id: str) -> bool:
    now = _now()
    with _db(root) as db:
        cur = db.execute(
            "UPDATE comparisons SET status='deleted', updated=? WHERE id=? AND status != 'deleted'",
            (now, str(comp_id)),
        )
        db.commit()
        return bool(cur.rowcount)


def _library_chat_row(row, *, include_messages: bool = False) -> dict:
    messages = json.loads(row["messages_json"] or "[]")
    result = {
        "id": row["id"],
        "title": row["title"] or "",
        "scope": json.loads(row["scope_json"] or "{}"),
        "message_count": len(messages),
        "created": row["created"],
        "updated": row["updated"],
    }
    if include_messages:
        result["messages"] = messages
    return result


def list_library_chats(root: Path) -> list[dict]:
    with _db(root) as db:
        rows = db.execute("SELECT * FROM library_chats ORDER BY updated DESC, created DESC").fetchall()
        return [_library_chat_row(row, include_messages=False) for row in rows]


def get_library_chat(root: Path, chat_id: str) -> dict | None:
    with _db(root) as db:
        row = db.execute("SELECT * FROM library_chats WHERE id=?", (str(chat_id),)).fetchone()
        return _library_chat_row(row, include_messages=True) if row else None


def save_library_chat(root: Path, chat_id: str | None, *, title: str | None = None,
                      scope: dict | None = None, messages: list[dict] | None = None) -> dict:
    cid = str(chat_id or f"lchat-{uuid4().hex[:12]}")
    now = _now()
    with _db(root) as db:
        existing = db.execute("SELECT * FROM library_chats WHERE id=?", (cid,)).fetchone()
        next_title = str(title if title is not None else (existing["title"] if existing else "")).strip()[:120]
        next_scope = scope if scope is not None else (json.loads(existing["scope_json"] or "{}") if existing else {})
        next_messages = messages if messages is not None else (json.loads(existing["messages_json"] or "[]") if existing else [])
        created = existing["created"] if existing else now
        db.execute(
            """INSERT INTO library_chats(id,title,scope_json,messages_json,created,updated)
               VALUES(?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET
                 title=excluded.title, scope_json=excluded.scope_json,
                 messages_json=excluded.messages_json, updated=excluded.updated""",
            (
                cid,
                next_title,
                json.dumps(next_scope, ensure_ascii=False),
                json.dumps(next_messages, ensure_ascii=False),
                created,
                now,
            ),
        )
        db.commit()
    return get_library_chat(root, cid) or {}


def delete_library_chat(root: Path, chat_id: str) -> bool:
    with _db(root) as db:
        cur = db.execute("DELETE FROM library_chats WHERE id=?", (str(chat_id),))
        db.commit()
        return bool(cur.rowcount)


def _matrix_col_row(row) -> dict:
    return {
        "id": row["id"],
        "matrix_id": row["matrix_id"],
        "name": row["name"],
        "prompt_hint": row["prompt_hint"] or "",
        "position": int(row["position"] or 0),
        "created": row["created"],
        "updated": row["updated"],
    }


def _matrix_cell_row(row) -> dict:
    try:
        evidence = json.loads(row["evidence_json"] or "[]")
    except (TypeError, ValueError):
        evidence = []
    structured = None
    try:
        raw_struct = row["structured_json"]
        if raw_struct:
            parsed_struct = json.loads(raw_struct)
            if isinstance(parsed_struct, dict) and ("summary" in parsed_struct or "points" in parsed_struct):
                structured = parsed_struct
    except (KeyError, IndexError, TypeError, ValueError):
        structured = None
    return {
        "id": row["id"],
        "matrix_id": row["matrix_id"],
        "paper_id": row["paper_id"],
        "column_id": row["column_id"],
        "value": row["value"] or "",
        "evidence": evidence if isinstance(evidence, list) else [],
        "structured": structured,
        "status": row["status"] or "empty",
        "edited_by_user": bool(row["edited_by_user"]),
        "error": row["error"] or "",
        "updated": row["updated"],
    }


def _column_name_taken(db, matrix_id: str, name: str, skip_id: str = "") -> bool:
    rows = db.execute("SELECT id, name FROM matrix_columns WHERE matrix_id=?", (str(matrix_id),)).fetchall()
    return any(r["id"] != skip_id and r["name"].casefold() == name.casefold() for r in rows)


def _clean_matrix_name(value: str, fallback: str = "") -> str:
    clean = re.sub(r"[\r\n\t]+", " ", str(value or ""))
    clean = re.sub(r"\s+", " ", clean).strip()[:80]
    return clean or fallback


def list_matrices(root: Path) -> list[dict]:
    with _db(root) as db:
        rows = db.execute(
            "SELECT * FROM comparison_matrices WHERE status != 'deleted' ORDER BY updated DESC, created DESC"
        ).fetchall()
        out = []
        for row in rows:
            mid = row["id"]
            paper_ids = json.loads(row["paper_ids_json"] or "[]")
            cols = db.execute(
                "SELECT id, name, position FROM matrix_columns WHERE matrix_id=? ORDER BY position, created",
                (mid,),
            ).fetchall()
            paper_id_set = set(paper_ids)
            cells = db.execute(
                "SELECT paper_id, status, edited_by_user FROM matrix_cells WHERE matrix_id=?",
                (mid,),
            ).fetchall()
            filled = sum(
                1 for c in cells
                if c["paper_id"] in paper_id_set and (c["status"] in ("filled", "done", "not_reported") or c["edited_by_user"])
            )
            out.append({
                "id": mid,
                "title": row["title"] or "",
                "paper_ids": paper_ids,
                "paper_count": len(paper_ids),
                "column_count": len(cols),
                "columns_preview": [c["name"] for c in cols[:6]],
                "filled_count": filled,
                "total_cells": len(paper_ids) * len(cols),
                "focus": row["focus"] or "",
                "status": row["status"] or "active",
                "created": row["created"],
                "updated": row["updated"],
            })
        return out


def get_matrix(root: Path, matrix_id: str) -> dict | None:
    with _db(root) as db:
        row = db.execute(
            "SELECT * FROM comparison_matrices WHERE id=? AND status != 'deleted'",
            (str(matrix_id),),
        ).fetchone()
        if not row:
            return None
        paper_ids = json.loads(row["paper_ids_json"] or "[]")
        cols = [
            _matrix_col_row(c)
            for c in db.execute(
                "SELECT * FROM matrix_columns WHERE matrix_id=? ORDER BY position, created",
                (str(matrix_id),),
            ).fetchall()
        ]
        cells_map: dict[str, dict[str, dict]] = {}
        for row_cell in db.execute(
            "SELECT * FROM matrix_cells WHERE matrix_id=?",
            (str(matrix_id),),
        ).fetchall():
            cell = _matrix_cell_row(row_cell)
            cells_map.setdefault(cell["paper_id"], {})[cell["column_id"]] = cell
        return {
            "id": row["id"],
            "title": row["title"] or "",
            "paper_ids": paper_ids,
            "paper_count": len(paper_ids),
            "focus": row["focus"] or "",
            "status": row["status"] or "active",
            "columns": cols,
            "cells": cells_map,
            "created": row["created"],
            "updated": row["updated"],
        }


def create_matrix(root: Path, title: str, paper_ids: list[str], columns: list[dict | str], focus: str = "") -> dict:
    clean_pids = list(dict.fromkeys(str(p).strip() for p in (paper_ids or []) if str(p).strip()))
    if not clean_pids:
        raise ValueError(tr("請至少選擇 1 篇論文。"))
    clean_cols: list[tuple[str, str]] = []
    seen_col_names = set()
    for c in (columns or []):
        if isinstance(c, dict):
            cname = _clean_matrix_name(c.get("name") or "")
            hint = str(c.get("prompt_hint") or "").strip()[:300]
        else:
            cname = _clean_matrix_name(str(c or ""))
            hint = ""
        if cname and cname.casefold() not in seen_col_names:
            seen_col_names.add(cname.casefold())
            clean_cols.append((cname, hint))
    if not clean_cols:
        raise ValueError(tr("請至少設定 1 個比較維度欄位。"))
    clean_title = _clean_matrix_name(title, "文獻矩陣")  # i18n-ok: fallback matrix title
    mid = f"mat-{uuid4().hex[:12]}"
    now = _now()
    with _db(root) as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute(
            "INSERT INTO comparison_matrices(id,title,paper_ids_json,focus,status,created,updated) VALUES(?,?,?,?,?,?,?)",
            (mid, clean_title, json.dumps(clean_pids, ensure_ascii=False), str(focus or "").strip()[:300], "active", now, now),
        )
        col_ids = []
        for pos, (cname, hint) in enumerate(clean_cols):
            cid = f"col-{uuid4().hex[:10]}"
            col_ids.append(cid)
            db.execute(
                "INSERT INTO matrix_columns(id,matrix_id,name,prompt_hint,position,created,updated) VALUES(?,?,?,?,?,?,?)",
                (cid, mid, cname, hint, pos, now, now),
            )
        for pid in clean_pids:
            for cid in col_ids:
                db.execute(
                    "INSERT INTO matrix_cells(id,matrix_id,paper_id,column_id,value,evidence_json,status,edited_by_user,error,updated) VALUES(?,?,?,?,?,?,?,?,?,?)",
                    (f"cell-{uuid4().hex[:12]}", mid, pid, cid, "", "[]", "empty", 0, "", now),
                )
        db.commit()
    return get_matrix(root, mid) or {}


def update_matrix(root: Path, matrix_id: str, *, title: str | None = None, focus: str | None = None,
                  paper_ids: list[str] | None = None) -> dict | None:
    now = _now()
    with _db(root) as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            "SELECT * FROM comparison_matrices WHERE id=? AND status != 'deleted'",
            (str(matrix_id),),
        ).fetchone()
        if not row:
            db.rollback()
            return None
        next_title = _clean_matrix_name(title, row["title"]) if title is not None else row["title"]
        next_focus = str(focus).strip()[:300] if focus is not None else (row["focus"] or "")
        next_pids = json.loads(row["paper_ids_json"] or "[]")
        if paper_ids is not None:
            next_pids = list(dict.fromkeys(str(p).strip() for p in paper_ids if str(p).strip()))
            if not next_pids:
                raise ValueError(tr("矩陣至少需保留 1 篇論文。"))
            col_ids = [r["id"] for r in db.execute("SELECT id FROM matrix_columns WHERE matrix_id=?", (str(matrix_id),)).fetchall()]
            for pid in next_pids:
                for cid in col_ids:
                    db.execute(
                        "INSERT OR IGNORE INTO matrix_cells(id,matrix_id,paper_id,column_id,value,evidence_json,status,edited_by_user,error,updated) VALUES(?,?,?,?,?,?,?,?,?,?)",
                        (f"cell-{uuid4().hex[:12]}", str(matrix_id), pid, cid, "", "[]", "empty", 0, "", now),
                    )
        db.execute(
            "UPDATE comparison_matrices SET title=?, focus=?, paper_ids_json=?, updated=? WHERE id=?",
            (next_title, next_focus, json.dumps(next_pids, ensure_ascii=False), now, str(matrix_id)),
        )
        db.commit()
    return get_matrix(root, matrix_id)


def add_matrix_column(root: Path, matrix_id: str, name: str, prompt_hint: str = "") -> dict:
    clean_name = _clean_matrix_name(name)
    if not clean_name:
        raise ValueError(tr("欄位名稱不能為空白。"))
    now = _now()
    with _db(root) as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            "SELECT paper_ids_json FROM comparison_matrices WHERE id=? AND status != 'deleted'",
            (str(matrix_id),),
        ).fetchone()
        if not row:
            raise ValueError(tr("找不到指定的文獻矩陣。"))
        if _column_name_taken(db, matrix_id, clean_name):
            raise ValueError(tr("已有名為「{name}」的維度。", name=clean_name))
        max_pos_row = db.execute(
            "SELECT COALESCE(MAX(position), -1) FROM matrix_columns WHERE matrix_id=?",
            (str(matrix_id),),
        ).fetchone()
        pos = int(max_pos_row[0]) + 1
        cid = f"col-{uuid4().hex[:10]}"
        db.execute(
            "INSERT INTO matrix_columns(id,matrix_id,name,prompt_hint,position,created,updated) VALUES(?,?,?,?,?,?,?)",
            (cid, str(matrix_id), clean_name, str(prompt_hint or "").strip()[:300], pos, now, now),
        )
        paper_ids = json.loads(row["paper_ids_json"] or "[]")
        for pid in paper_ids:
            db.execute(
                "INSERT OR IGNORE INTO matrix_cells(id,matrix_id,paper_id,column_id,value,evidence_json,status,edited_by_user,error,updated) VALUES(?,?,?,?,?,?,?,?,?,?)",
                (f"cell-{uuid4().hex[:12]}", str(matrix_id), pid, cid, "", "[]", "empty", 0, "", now),
            )
        db.execute("UPDATE comparison_matrices SET updated=? WHERE id=?", (now, str(matrix_id)))
        db.commit()
        col_row = db.execute("SELECT * FROM matrix_columns WHERE id=?", (cid,)).fetchone()
    return _matrix_col_row(col_row)


def update_matrix_column(root: Path, matrix_id: str, column_id: str, name: str | None = None,
                         prompt_hint: str | None = None) -> dict | None:
    now = _now()
    with _db(root) as db:
        row = db.execute(
            "SELECT * FROM matrix_columns WHERE id=? AND matrix_id=?",
            (str(column_id), str(matrix_id)),
        ).fetchone()
        if not row:
            return None
        next_name = _clean_matrix_name(name) if name is not None else row["name"]
        if not next_name:
            raise ValueError(tr("欄位名稱不能為空白。"))
        if _column_name_taken(db, matrix_id, next_name, str(column_id)):
            raise ValueError(tr("已有名為「{name}」的維度。", name=next_name))
        next_hint = str(prompt_hint).strip()[:300] if prompt_hint is not None else (row["prompt_hint"] or "")
        db.execute(
            "UPDATE matrix_columns SET name=?, prompt_hint=?, updated=? WHERE id=? AND matrix_id=?",
            (next_name, next_hint, now, str(column_id), str(matrix_id)),
        )
        db.execute("UPDATE comparison_matrices SET updated=? WHERE id=?", (now, str(matrix_id)))
        db.commit()
        updated = db.execute("SELECT * FROM matrix_columns WHERE id=?", (str(column_id),)).fetchone()
    return _matrix_col_row(updated)


def delete_matrix_column(root: Path, matrix_id: str, column_id: str) -> bool:
    now = _now()
    with _db(root) as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("DELETE FROM matrix_cells WHERE matrix_id=? AND column_id=?", (str(matrix_id), str(column_id)))
        cur = db.execute("DELETE FROM matrix_columns WHERE matrix_id=? AND id=?", (str(matrix_id), str(column_id)))
        if cur.rowcount:
            db.execute("UPDATE comparison_matrices SET updated=? WHERE id=?", (now, str(matrix_id)))
        db.commit()
        return bool(cur.rowcount)


def reorder_matrix_columns(root: Path, matrix_id: str, column_ids: list[str]) -> list[dict]:
    now = _now()
    with _db(root) as db:
        db.execute("BEGIN IMMEDIATE")
        if not db.execute("SELECT 1 FROM comparison_matrices WHERE id=? AND status != 'deleted'", (str(matrix_id),)).fetchone():
            db.rollback()
            raise ValueError(tr("找不到指定的文獻矩陣。"))
        rows = db.execute(
            "SELECT * FROM matrix_columns WHERE matrix_id=? ORDER BY position, created",
            (str(matrix_id),),
        ).fetchall()
        by_id = {r["id"]: r for r in rows}
        ordered_ids: list[str] = []
        for raw_id in (column_ids or []):
            cid = str(raw_id or "").strip()
            if cid in by_id and cid not in ordered_ids:
                ordered_ids.append(cid)
        for r in rows:
            if r["id"] not in ordered_ids:
                ordered_ids.append(r["id"])
        for pos, cid in enumerate(ordered_ids):
            db.execute(
                "UPDATE matrix_columns SET position=?, updated=? WHERE id=? AND matrix_id=?",
                (pos, now, cid, str(matrix_id)),
            )
        db.execute("UPDATE comparison_matrices SET updated=? WHERE id=?", (now, str(matrix_id)))
        db.commit()
        updated_rows = db.execute(
            "SELECT * FROM matrix_columns WHERE matrix_id=? ORDER BY position, created",
            (str(matrix_id),),
        ).fetchall()
    return [_matrix_col_row(r) for r in updated_rows]


def update_matrix_cell(root: Path, matrix_id: str, paper_id: str, column_id: str, *,
                       value: str | None = None, evidence: list[dict] | None = None,
                       structured: dict | None | object = _UNSET,
                       status: str | None = None, edited_by_user: bool | None = None,
                       error: str | None = None, respect_user_lock: bool = True) -> dict | None:
    now = _now()
    with _db(root) as db:
        db.execute("BEGIN IMMEDIATE")
        if not db.execute("SELECT 1 FROM comparison_matrices WHERE id=? AND status != 'deleted'", (str(matrix_id),)).fetchone():
            db.rollback()
            return None
        existing = db.execute(
            "SELECT * FROM matrix_cells WHERE matrix_id=? AND paper_id=? AND column_id=?",
            (str(matrix_id), str(paper_id), str(column_id)),
        ).fetchone()
        if existing and existing["edited_by_user"] and respect_user_lock and edited_by_user is not False:
            db.rollback()
            return _matrix_cell_row(existing)
        next_val = str(value) if value is not None else (existing["value"] if existing else "")
        next_ev = json.dumps(list(evidence), ensure_ascii=False) if evidence is not None else (existing["evidence_json"] if existing else "[]")
        if structured is _UNSET:
            next_structured = existing["structured_json"] if (existing and "structured_json" in existing.keys()) else ""
        elif structured is None:
            next_structured = ""
        elif isinstance(structured, dict):
            next_structured = json.dumps(structured, ensure_ascii=False)
        else:
            next_structured = ""
        next_status = str(status) if status is not None else (existing["status"] if existing else "done")
        next_edited = int(edited_by_user) if edited_by_user is not None else (int(existing["edited_by_user"]) if existing else 0)
        next_err = str(error)[:500] if error is not None else (existing["error"] if existing else "")
        if existing:
            db.execute(
                """UPDATE matrix_cells
                   SET value=?, evidence_json=?, structured_json=?, status=?, edited_by_user=?, error=?, updated=?
                   WHERE matrix_id=? AND paper_id=? AND column_id=?""",
                (next_val, next_ev, next_structured, next_status, next_edited, next_err, now, str(matrix_id), str(paper_id), str(column_id)),
            )
        else:
            db.execute(
                "INSERT INTO matrix_cells(id,matrix_id,paper_id,column_id,value,evidence_json,structured_json,status,edited_by_user,error,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                (f"cell-{uuid4().hex[:12]}", str(matrix_id), str(paper_id), str(column_id),
                 next_val, next_ev, next_structured, next_status, next_edited, next_err, now),
            )
        db.execute("UPDATE comparison_matrices SET updated=? WHERE id=?", (now, str(matrix_id)))
        db.commit()
        row = db.execute(
            "SELECT * FROM matrix_cells WHERE matrix_id=? AND paper_id=? AND column_id=?",
            (str(matrix_id), str(paper_id), str(column_id)),
        ).fetchone()
    return _matrix_cell_row(row) if row else None


def delete_matrix(root: Path, matrix_id: str) -> bool:
    now = _now()
    with _db(root) as db:
        db.execute("BEGIN IMMEDIATE")
        cur = db.execute(
            "UPDATE comparison_matrices SET status='deleted', updated=? WHERE id=? AND status != 'deleted'",
            (now, str(matrix_id)),
        )
        db.commit()
        return bool(cur.rowcount)
