"""翻譯方對 paper.json / discussion.json 的寫入：併入譯文塊、追加討論。都在鎖內完成。"""
from __future__ import annotations

import copy
import hashlib
import json
import re

from . import sentences
from .glossary import merge_glossary
from .i18n import tr
from .log import log
from .reference_entries import merge_references
from .store import Workspace, now_iso

BLOCK_TYPES = {"heading", "para", "list", "math", "table", "figure", "references", "note"}
DISCUSSION_KINDS = {"explain", "qa", "insight", "reply", "check"}


def _is_matrix(value) -> bool:
    return isinstance(value, list) and all(isinstance(row, list) for row in value)


def _align_table_head(head: list, rows: list) -> list:
    """模型偶爾在多清單頭最前面多加一個空字串 ""，導致表頭整體右移一列；列數剛好是資料列 +1 且首格為空時裁掉。"""
    if not _is_matrix(head) or not _is_matrix(rows) or not rows or not rows[0]:
        return head
    col_n = len(rows[0])
    out = []
    for h in head:
        if len(h) == col_n + 1 and str(h[0]).strip() == "" and all(str(c).strip() != "" for c in h[1:]):
            out.append(list(h[1:]))
        else:
            out.append(h)
    return out


def block_shape_problem(block: dict) -> str | None:
    """Return a user-facing problem for block shapes that renderers cannot safely consume."""
    if not isinstance(block, dict):
        return tr("區塊必須是物件")
    bid = block.get("id")
    if block.get("type") != "table":
        return None
    for field in ("head", "rows"):
        value = block.get(field, [])
        if not _is_matrix(value):
            return tr("{id}：table.{field} 必須是二維陣列", id=bid, field=field)
    return None


_PAGE_RANGE_RE = re.compile(r"^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$")


def parse_pages(spec) -> list[int]:
    if isinstance(spec, (list, tuple, set)):
        out = []
        for x in spec:
            if isinstance(x, bool) or not isinstance(x, int) or x < 1:
                raise ValueError(tr("頁碼格式不正確，請輸入例如 12-14 或 3, 5-7"))
            out.append(x)
        return sorted(set(out))
    normalized = str(spec or "").replace("–", "-").replace("—", "-").replace("~", "-").replace("～", "-")  # i18n-ok
    normalized = normalized.replace("，", ",").replace("、", ",").replace(";", ",")  # i18n-ok
    out = []
    for part in normalized.split(","):
        token = part.strip()
        if not token:
            continue
        m = _PAGE_RANGE_RE.match(token)
        if not m:
            raise ValueError(tr("頁碼格式不正確，請輸入例如 12-14 或 3, 5-7"))
        a = int(m.group(1))
        b = int(m.group(2)) if m.group(2) is not None else a
        if a < 1 or b < 1 or a > b:
            raise ValueError(tr("頁碼格式不正確，請輸入例如 12-14 或 3, 5-7"))
        out.extend(range(a, b + 1))
    return sorted(set(out))


def merge_blocks(ws: Workspace, data: dict, done=None, replace_pages=None, en_only: bool = False, drop_ids=None,
                 check_boundaries=False) -> dict:
    """併入一批塊。同 id 整塊替換；新塊按 _after 或頁碼順序插入。
    replace_pages：先刪掉這些頁上已有的塊（重新翻譯某幾頁時用）。
    en_only：這批是「只讀原文」整理出來的、只有英文的塊，done 的頁記進 translation.en_pages；否則從 en_pages 裡去掉。
    drop_ids：順便刪掉這幾個別的頁上的塊（全文只留一個參考文獻塊時用），和合併在同一次寫入裡。"""
    if isinstance(data, list):
        data = {"blocks": data}
    from . import langs, traditional
    # Validate the raw model shape before Traditional-Chinese normalization.
    # Normalizing a malformed flat table head would otherwise iterate its
    # strings as rows and accidentally turn it into a matrix.
    for b in data.get("blocks", []):
        if not isinstance(b, dict) or not b.get("id") or b.get("type") not in BLOCK_TYPES:
            raise ValueError(tr("區塊缺少 id 或類型不正確：{block}", block=str(b)[:120]))
        problem = block_shape_problem(b)
        if problem:
            raise ValueError(problem)
    if not en_only and langs.of_paper((ws.load("paper") or {}).get("meta")) == "zh-TW":
        traditional.normalize(data)
    sentences.attach(data.get("blocks"))  # 去掉句子分界 ‖，記成 sents

    def apply(paper):
        blocks = paper.setdefault("blocks", [])
        if replace_pages:
            drop = set(replace_pages)
            blocks[:] = [b for b in blocks if b.get("page") not in drop]
            if paper.get("references"):
                total = paper.get("meta", {}).get("page_count") or 0
                full_retranslate = 1 in drop and (not total or len(drop) >= total)
                has_incoming_refs = bool(data.get("references"))
                paper["references"] = [
                    r for r in paper["references"]
                    if isinstance(r, dict) and (
                        (r.get("page") not in drop) if r.get("page") is not None else not (full_retranslate or has_incoming_refs)
                    )
                ]
        if drop_ids:
            blocks[:] = [b for b in blocks if b.get("id") not in set(drop_ids)]
        n_new = n_upd = 0
        last = None  # 同一批的新塊保持給定順序，接在上一個新塊後面
        for b in data.get("blocks", []):
            b = dict(b)
            if b.get("type") == "table" and b.get("head") and b.get("rows"):
                b["head"] = _align_table_head(b["head"], b["rows"])
            after = b.pop("_after", None)
            index = {x["id"]: i for i, x in enumerate(blocks)}
            if b["id"] in index:
                blocks[index[b["id"]]] = b
                n_upd += 1
                continue
            if after in index:
                pos = index[after] + 1
            elif last is not None:
                pos = index[last] + 1
            else:  # 這批第一個新塊按頁碼放：插在第一個頁碼更大的塊之前
                pos = next((i for i, x in enumerate(blocks) if (x.get("page") or 0) > (b.get("page") or 0)), len(blocks))
            blocks.insert(pos, b)
            last = b["id"]
            n_new += 1
        merge_glossary(paper, data.get("glossary"))
        if data.get("references"):
            paper["references"] = merge_references(paper.get("references", []), data["references"])
        if data.get("meta"):
            meta = paper.setdefault("meta", {})
            for k, v in data["meta"].items():
                if v and k not in ("pages", "source_sha256", "pdf", "page_count"):
                    meta[k] = v
        tr = paper.setdefault("translation", {})
        if data.get("translation"):
            tr.update(data["translation"])
        if done:
            pages = set(parse_pages(done))
            _record_page_saves(tr, pages)
            tr["done_pages"] = sorted(set(tr.get("done_pages", [])) | pages)
            if check_boundaries:
                saved = set(tr["done_pages"])
                pending = set(tr.get("boundary_pending", []))
                edges = {n for p in pages for n in (p, p + 1) if n in saved and n - 1 in saved}
                starts = set(tr.get("boundary_starts", [])) - edges
                starts.update(n for n in edges if n not in pages or n - 1 not in pages)
                pending.update(edges)
                tr["boundary_pending"] = sorted(pending)
                tr["boundary_starts"] = sorted(starts)
            en = set(tr.get("en_pages", []))
            tr["en_pages"] = sorted(en | pages if en_only else en - pages)
            _scope(paper)
        return {"new": n_new, "updated": n_upd, "done_pages": tr.get("done_pages", [])}

    result = ws.update("paper", apply)
    # 翻譯替換了 paper blocks 後，重新驗證智慧標註的來源定位。這個
    # import 放在函式內，避免 paperdata 與 smart_annotations 互相載入。
    try:
        from .smart_annotations import refresh_after_translation
        refresh_after_translation(ws, {str(b.get("id")) for b in data.get("blocks", []) if b.get("id")})
    except Exception:  # noqa: BLE001 —— 標註同步失敗不阻斷既有翻譯
        log.exception("智慧標註來源同步失敗 %s", ws.id)
    return result


def snapshot_page(ws: Workspace, page: int) -> dict:
    """記下一頁的塊和完成狀態，重譯失敗時用 restore_page 原樣放回。"""
    paper = ws.load("paper")
    translation = paper.get("translation") or {}
    return {"page": page,
            "blocks": copy.deepcopy([b for b in paper.get("blocks", []) if b.get("page") == page]),
            "done": page in (translation.get("done_pages") or []),
            "en": page in (translation.get("en_pages") or [])}


def restore_page(ws: Workspace, snap: dict) -> None:
    """把 snapshot_page 記下的一頁放回原位：先刪掉這頁現在的塊，再按頁碼順序插回舊塊，完成狀態一併還原。"""
    page = snap["page"]

    def toggle(values, on: bool) -> list[int]:
        s = set(values or [])
        (s.add if on else s.discard)(page)
        return sorted(s)

    def apply(paper):
        blocks = paper.setdefault("blocks", [])
        blocks[:] = [b for b in blocks if b.get("page") != page]
        pos = next((i for i, b in enumerate(blocks) if (b.get("page") or 0) > page), len(blocks))
        blocks[pos:pos] = copy.deepcopy(snap["blocks"])
        translation = paper.setdefault("translation", {})
        translation["done_pages"] = toggle(translation.get("done_pages"), snap["done"])
        translation["en_pages"] = toggle(translation.get("en_pages"), snap["en"])
        _scope(paper)

    ws.update("paper", apply)


def _record_page_saves(translation, pages):
    revisions = translation.setdefault("page_revisions", {})
    for page in pages:
        key = str(page)
        revisions[key] = revisions.get(key, 0) + 1


def _scope(paper: dict) -> None:
    tr = paper.setdefault("translation", {})
    total = paper.get("meta", {}).get("page_count") or 0
    n = len(set(tr.get("done_pages", [])) - set(tr.get("en_pages", [])))
    tr["scope"] = "全文" if total and n >= total else f"已譯 {n} / {total} 頁"  # i18n-ok 存進 paper.json


def fill_zh(ws: Workspace, data: dict, pages: list[int], keys: set[str], sents: dict | None = None) -> list[str]:
    """給只讀原文整理出來的塊就地補譯文（塊 id 不變，筆記還掛得住）。
    data 是模型的輸出 {"zh": {鍵: 譯文}, "meta", "glossary"}；keys 是這次要譯的鍵；sents：段落和清單項的句子對齊 {鍵: sents}。
    返回漏譯的鍵；這幾頁的鍵都譯齊了，才把頁從 en_pages 去掉。"""
    from . import langs, traditional
    if langs.of_paper((ws.load("paper") or {}).get("meta")) == "zh-TW":
        original = dict(data.get("zh") or {})
        choose = traditional.normalize(data)
        for key, pairs in (sents or {}).items():
            text = original.get(key)
            if isinstance(text, str):
                for pair in pairs:
                    prefix = text.encode("utf-16-le")[:pair[1] * 2].decode("utf-16-le")
                    pair[1] = len(choose(text)(prefix).encode("utf-16-le")) // 2
    got = {k: v for k, v in (data.get("zh") or {}).items() if k in keys and v}

    def apply(paper):
        by_id = {b.get("id"): b for b in paper.get("blocks", [])}
        for key, zh in got.items():
            bid, _, field = key.partition("#")
            b = by_id.get(bid)
            if not b:
                continue
            if field == "caption":
                b["caption_zh"] = str(zh)
            elif field == "image":
                b["image_zh"] = str(zh)
            elif field == "head":
                if not _is_matrix(zh):
                    raise ValueError(tr("{id}：譯文 table.head 必須是二維陣列", id=bid))
                aligned = _align_table_head(zh, b.get("rows") or [])
                if len(aligned) == len(b.get("head", [])):
                    b["head"] = aligned
            elif field.isdigit() and int(field) < len(b.get("items", [])):
                b["items"][int(field)]["zh"] = str(zh)
                _set_sents(b["items"][int(field)], (sents or {}).get(key))
            else:
                b["zh"] = str(zh)
                _set_sents(b, (sents or {}).get(key))
        meta = paper.setdefault("meta", {})
        for k in ("title_zh", "short_zh"):
            if (data.get("meta") or {}).get(k):
                meta[k] = data["meta"][k]
        merge_glossary(paper, data.get("glossary"))
        missing = [k for k in keys if k not in got and not k.endswith("#head")]  # 表頭沒譯不算漏
        left = {by_id[k.partition("#")[0]].get("page") for k in missing if k.partition("#")[0] in by_id}
        translation = paper.setdefault("translation", {})
        completed = set(pages) - left
        _record_page_saves(translation, completed)
        translation["en_pages"] = sorted(set(translation.get("en_pages", [])) - completed)
        _scope(paper)
        return missing

    result = ws.update("paper", apply)
    try:
        from .smart_annotations import refresh_after_translation
        refresh_after_translation(ws, {str(k).partition("#")[0] for k in keys})
    except Exception:  # noqa: BLE001 —— 標註同步失敗不阻斷既有翻譯
        log.exception("智慧標註來源同步失敗 %s", ws.id)
    return result


def add_discussion(ws: Workspace, items) -> tuple[int, int]:
    items = items if isinstance(items, list) else [items]
    paper = ws.load("paper")
    block_ids = {b.get("id") for b in paper.get("blocks", [])}
    notes = ws.load("reader").get("notes", {})
    for it in items:
        if it.get("kind", "explain") not in DISCUSSION_KINDS:
            raise ValueError(tr("kind 只能是 {kinds}", kinds=sorted(DISCUSSION_KINDS)))
        if it.get("anchor") and it["anchor"] not in block_ids:
            raise ValueError(tr("錨點區塊不存在：{anchor}", anchor=it["anchor"]))
        if it.get("reply_to") and it["reply_to"] not in notes:
            raise ValueError(tr("要回復的使用者筆記不存在：{note}", note=it["reply_to"]))
        if not (it.get("body") or "").strip():
            raise ValueError(tr("body 不能為空"))

    def merge(disc):
        entries = disc.setdefault("entries", [])
        by_id = {e["id"]: e for e in entries}
        stamp = now_iso()
        n_new = n_upd = 0
        for k, it in enumerate(items):
            it = dict(it)
            it.setdefault("kind", "explain")
            if it.get("id") in by_id:
                by_id[it["id"]].update(it)
                by_id[it["id"]]["updated"] = stamp
                n_upd += 1
            else:
                it.setdefault("id", f"d{len(entries) + 1:03d}-{hashlib.md5((stamp + str(k)).encode()).hexdigest()[:5]}")
                it["at"] = stamp
                entries.append(it)
                n_new += 1
        return n_new, n_upd

    return ws.update("discussion", merge)


def delete_discussion(ws: Workspace, did: str) -> int:
    def drop(disc):
        before = len(disc["entries"])
        disc["entries"] = [e for e in disc["entries"] if e.get("id") != did]
        return before - len(disc["entries"])
    return ws.update("discussion", drop)


def _set_sents(obj: dict, sents) -> None:
    if sents:
        obj["sents"] = sents
    else:
        obj.pop("sents", None)  # 譯文換了、沒有新的對齊：舊的作廢，頁面按整段對應


def set_block_text(ws: Workspace, key: str, zh: str, sents=None) -> None:
    """重譯一段後寫回譯者稿。key 同頁面：塊 id、id#caption、id#image、id#序號。sents：新譯文的句子對齊。"""
    bid, _, field = key.partition("#")

    def apply(paper):
        for b in paper.get("blocks", []):
            if b.get("id") != bid:
                continue
            if field == "caption":
                b["caption_zh"] = zh
            elif field == "image":
                b["image_zh"] = zh
            elif field.isdigit():
                b["items"][int(field)]["zh"] = zh
                _set_sents(b["items"][int(field)], sents)
            else:
                b["zh"] = zh
                _set_sents(b, sents)
            return
        raise KeyError(key)
    ws.update("paper", apply)
    try:
        from .smart_annotations import refresh_after_translation
        refresh_after_translation(ws, {bid})
    except Exception:  # noqa: BLE001 —— 標註同步失敗不阻斷既有翻譯
        log.exception("智慧標註來源同步失敗 %s", ws.id)


def set_table_block(ws: Workspace, bid: str, table: dict) -> None:
    """重解表格後寫回 `head`/`rows`/`align`（以及可選的圖說）。"""
    def _coerce_matrix(val) -> list[list[str]]:
        if not isinstance(val, list):
            raise ValueError(tr("{id}：table 必須是二維陣列", id=bid))
        out: list[list[str]] = []
        for row in val:
            if not isinstance(row, list):
                raise ValueError(tr("{id}：table 每一列必須是陣列", id=bid))
            out.append(["" if c is None else str(c) for c in row])
        return out

    head = _coerce_matrix(table.get("head", []))
    rows = _coerce_matrix(table.get("rows", []))
    if not head and not rows:
        raise ValueError(tr("{id}：表格不能為空", id=bid))
    head = _align_table_head(head, rows)
    col_n = max([len(r) for r in head] + [len(r) for r in rows] + [0])

    def _norm_align(raw: object) -> str:
        s = "".join(ch for ch in str(raw or "").lower() if ch in ("l", "c", "r"))
        if not col_n:
            return s
        if not s:
            return "l" + "r" * max(0, col_n - 1)
        if len(s) < col_n:
            return s + s[-1] * (col_n - len(s))
        return s[:col_n]

    align = _norm_align(table.get("align"))

    def apply(paper):
        for b in paper.get("blocks", []):
            if b.get("id") != bid or b.get("type") != "table":
                continue
            b["head"] = head
            b["rows"] = rows
            b["align"] = align or b.get("align", "")
            for field in ("caption_zh", "caption_en"):
                if field in table and isinstance(table[field], str):
                    b[field] = table[field]
            if table.get("caption_pos") in ("above", "below"):
                b["caption_pos"] = table["caption_pos"]
            return
        raise KeyError(bid)

    ws.update("paper", apply)
    try:
        from .smart_annotations import refresh_after_translation
        refresh_after_translation(ws, {bid})
    except Exception:  # noqa: BLE001 —— 標註同步失敗不阻斷既有翻譯
        log.exception("智慧標註來源同步失敗 %s", ws.id)


def translation_state(paper: dict, job: dict) -> str:
    if (job or {}).get("state") in ("queued", "running", "confirm"):
        return "active" if job.get("type") == "translate" else "busy"
    pages = (paper.get("meta") or {}).get("pages") or []
    progress = paper.get("translation") or {}
    translated = set(progress.get("done_pages", [])) - set(progress.get("en_pages", []))
    if pages and all(page["n"] in translated for page in pages):
        return "complete"
    return "queued"


def dumps(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, indent=1)
