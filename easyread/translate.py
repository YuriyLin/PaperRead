"""背景翻譯：一批幾頁交給模型，檢查後並進 paper.json。每批寫入磁碟，中斷了下次接著譯。

一批失敗會重試；還是失敗就記下來跳過，接著譯後面的頁，最後在頁面上給「重試失敗的頁」。
"""
from __future__ import annotations

import json
import re
import threading
from concurrent.futures import ThreadPoolExecutor

from . import batch_repair, blank_pages, codeblocks, consistency, continuation, engines, figures, footnotes, front_context, langs, local_references, mineru, netcheck, numbered_listings, page_check, pdfwork, prompts, prompts_en, segments, sentence_repair, sentences, sources, terms, timing, xrefs
from .checks import block_problems, tex_problems
from .repair_guard import retains_content
from .figures import normalize_figure, prepare_figures
from .i18n import lang, tr
from .log import log
from .paperdata import BLOCK_TYPES, add_discussion, fill_zh, merge_blocks, restore_page, set_block_text, set_table_block, snapshot_page
from .store import Workspace, now_iso

_merge_lock = threading.Lock()  # 併發翻譯時，併入 paper.json 和重算原頁定位一次只做一個
_REF_LINE = re.compile(r"^\s*(\d+\.?\s*)?(references|bibliography|參考文獻)\s*$", re.I | re.M)  # i18n-ok


def prepare(ws: Workspace) -> None:
    pages = pdfwork.prepare(ws.root)
    extra = {}
    try:  # 本機拖進來的 PDF：從第一頁的 arXiv 編號或 DOI 補上作者、年份、出處
        first = ws.root / "extract" / "page-001.txt"
        if first.exists():
            extra = sources.enrich(first.read_text(encoding="utf-8", errors="replace"), ws.load("paper").get("meta", {}))
    except Exception:  # noqa: BLE001
        log.exception("補後設資料失敗 %s", ws.id)

    def apply(paper):
        meta = paper.setdefault("meta", {})
        meta.update({"pages": pages, "page_count": len(pages)})
        for k, v in extra.items():
            if not meta.get(k) or (k == "title_en" and meta.get(k) == meta.get("source", "").removesuffix(".pdf")):
                meta[k] = v
    ws.update("paper", apply)


def references_page(ws: Workspace) -> int | None:
    """參考文獻從哪一頁開始（找單獨成行的 References 標題）。找不到返回 None。"""
    n = ws.load("paper").get("meta", {}).get("page_count") or 0
    for p in range(2, n + 1):
        f = ws.root / "extract" / f"page-{p:03d}.txt"
        if f.exists() and _REF_LINE.search(f.read_text(encoding="utf-8", errors="replace")):
            return p
    return None


def scope_pages(ws: Workspace, scope: str | None) -> list[int] | None:
    """翻譯範圍：all 全文；body 到參考文獻那頁為止；range:A-B 第 A 到 B 頁；first:N 前 N 頁（舊寫法）。返回 None 表示全文。"""
    n = ws.load("paper").get("meta", {}).get("page_count") or 0
    if scope == "body":
        ref = references_page(ws)
        return list(range(1, ref + 1)) if ref else None
    if scope and scope.startswith("range:"):
        a, _, b = scope.split(":", 1)[1].partition("-")
        start, end = sorted((int(a or 1), int(b or n)))
        lo, hi = max(1, start), min(n, end)
        if lo > hi:
            raise ValueError(tr("指定頁碼超出了論文範圍（共 {n} 頁）", n=n))
        return list(range(lo, hi + 1))
    if scope and scope.startswith("first:"):
        k = int(scope.split(":", 1)[1] or 0)
        return list(range(1, min(n, k) + 1)) if k > 0 else None
    return None


def _next_head(ws: Workspace, n: int, whole: bool = False) -> str:
    """下一頁開頭的抽取文字（粗體斜體、內部連結、腳註標記和正文一樣標出）。whole：整頁都給（不能看圖的引擎在分段交界處，續文可能排在表格、圖注後面）。"""
    if not (ws.root / "extract" / f"page-{n:03d}.txt").exists():
        return ""
    text = prompts.page_text(ws, n)
    if whole:
        return text
    head = text[:1500]
    cut = re.search(r"\[[^\[\]\n]*(?:\]\([^)\n]*)?$", head)  # don't hand the model half a link
    return head[:cut.start()] if cut else head


_FLOAT_CAPTION_RE = re.compile(
    r"^\s*(Table|Fig\.?|Figure)\s+([A-Za-z0-9]+(?:\.[A-Za-z0-9]+)?)\s*[.:：]\s*(.+)",  # i18n-ok
    re.I | re.M,
)
_FLOAT_EN_PREFIX_RE = re.compile(r"^(\s*(?:Table|Fig\.?|Figure)\s+)([A-Za-z0-9]+(?:\.[A-Za-z0-9]+)?)", re.I)
_FLOAT_ZH_PREFIX_RE = re.compile(r"^(\s*(?:表|图|圖)\s*)([A-Za-z0-9]+(?:\.[A-Za-z0-9]+)?)(?=\s*[.:：]|$|\s)")  # i18n-ok


def _norm_caption_letters(text: str) -> str:
    return re.sub(r"[^a-z]", "", text.lower())


def _printed_captions(extract_dir, pages: set[int]) -> dict[tuple[int, str], list[tuple[str, str]]]:
    out: dict[tuple[int, str], list[tuple[str, str]]] = {}
    for p in pages:
        f = extract_dir / f"page-{p:03d}.txt"
        if not f.exists():
            continue
        raw = f.read_text(encoding="utf-8", errors="replace")
        for m in _FLOAT_CAPTION_RE.finditer(raw):
            kind = "table" if m.group(1).lower().startswith("table") else "figure"
            out.setdefault((p, kind), []).append((m.group(2), _norm_caption_letters(m.group(3))))
    return out


def _reconcile_float_numbers(blocks: list[dict], extract_dir) -> None:
    """當模型把原頁裡的 Table 2 誤寫成 Table 3 時，對照抽取文字中的圖說編號自動糾正 num 與中英文圖說編號。"""
    pages = {b.get("page") for b in blocks if b.get("type") in ("table", "figure") and b.get("page")}
    if not pages:
        return
    printed = _printed_captions(extract_dir, pages)
    for b in blocks:
        kind = b.get("type")
        page = b.get("page")
        if kind not in ("table", "figure") or not page:
            continue
        cands = printed.get((page, kind))
        if not cands:
            continue
        cur_num = str(b.get("num") or "").strip()
        if cur_num and cur_num in {num for num, _ in cands}:
            continue
        cap_en = str(b.get("caption_en") or "")
        body = re.sub(r"^\s*(?:Table|Fig\.?|Figure)\s+[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)?\s*[.:：]?\s*", "", cap_en, flags=re.I)  # i18n-ok
        norm_body = _norm_caption_letters(body)
        matched = next(
            (num for num, p_title in cands
             if norm_body and p_title and (norm_body == p_title or (min(len(norm_body), len(p_title)) >= 8 and (norm_body in p_title or p_title in norm_body)))),
            None,
        )
        if not matched and len(cands) == 1 and sum(1 for x in blocks if x.get("page") == page and x.get("type") == kind) == 1:
            matched = cands[0][0]
        if not matched or matched == cur_num:
            continue
        b["num"] = matched
        if b.get("caption_en"):
            if cur_num:
                b["caption_en"] = re.sub(r"^(\s*(?:Table|Fig\.?|Figure)\s+)" + re.escape(cur_num) + r"\b", rf"\g<1>{matched}", b["caption_en"], count=1, flags=re.I)
            else:
                b["caption_en"] = _FLOAT_EN_PREFIX_RE.sub(rf"\g<1>{matched}", b["caption_en"], count=1)
        if b.get("caption_zh"):
            if cur_num:
                b["caption_zh"] = re.sub(r"^(\s*(?:表|图|圖)\s*)" + re.escape(cur_num) + r"(?=\s*[.:：]|$|\s)", rf"\g<1>{matched}", b["caption_zh"], count=1)  # i18n-ok
            else:
                b["caption_zh"] = _FLOAT_ZH_PREFIX_RE.sub(rf"\g<1>{matched}", b["caption_zh"], count=1)


def _normalize(data: dict, pages: list[int], taken: set[str], extract_dir=None) -> dict:
    """補頁碼、去掉和已有塊撞車的 id、丟掉明顯無效的塊。"""
    if isinstance(data, list):
        data = {"blocks": data}
    blocks = []
    for b in data.get("blocks") or []:
        if not isinstance(b, dict) or not b.get("type"):
            continue
        btype = b.get("type")
        if btype in ("footnote", "note"):
            b = {**b, "type": "para", "role": b.get("role") or "footnote"}
        elif btype not in BLOCK_TYPES:
            if b.get("en") or b.get("zh"):
                b = {**b, "type": "para"}
            else:
                continue
        codeblocks.normalize(b)
        b.setdefault("page", pages[0])
        try:
            b["page"] = int(b["page"])
        except (TypeError, ValueError):
            b["page"] = pages[0]
        bid = re.sub(r"[^A-Za-z0-9_\-]", "-", str(b.get("id") or f"p{b['page']}-{len(blocks) + 1}"))
        base, k = bid, 2
        while bid in taken:
            bid = f"{base}-{k}"
            k += 1
        taken.add(bid)
        b["id"] = bid
        if b["type"] == "figure":
            normalize_figure(b)  # 截圖要等合併鎖裡 id 最終去重之後，見 prepare_figures
        blocks.append(b)
    if extract_dir:
        codeblocks.restore_sql_lines(blocks, extract_dir)
        _reconcile_float_numbers(blocks, extract_dir)
    data["blocks"] = blocks
    # 標題、作者和參考文獻條目不按 Markdown 顯示：模型照抄過去的內部連結、腳註標記去掉
    for k, v in (data.get("meta") or {}).items():
        data["meta"][k] = xrefs.plain(v)
    for r in data.get("references") or []:
        if isinstance(r, dict):
            r["text"] = xrefs.plain(r.get("text"))
            r.setdefault("page", pages[0])
    return data


def _taken(ws: Workspace, batch: list[int]) -> set[str]:
    return {b["id"] for b in ws.load("paper").get("blocks", []) if b.get("page") not in batch}


def _problems(data: dict) -> list[str]:
    problems, tex = block_problems(data["blocks"])
    return problems + tex_problems(tex)


def journal(ws: Workspace, line: str) -> None:
    """每篇論文自己的翻譯記錄 job.log，頁面上「檢視記錄」看的就是它。"""
    with open(ws.root / "job.log", "a", encoding="utf-8") as f:
        f.write(f"{now_iso()[:19].replace('T', ' ')}  {line}\n")


def _fill_problems(zh: dict) -> list[str]:
    # Fill responses use keys instead of blocks; table heads still need math checks.
    blocks = [{"id": k, "type": "table", "head": v} if k.endswith("#head") else
              {"id": k, "type": "para", "zh": v}
              for k, v in zh.items() if isinstance(v, str) or k.endswith("#head")]
    return _problems({"blocks": blocks})


_TARGET_SCRIPT_RE = {
    "zh-TW": re.compile(r"[\u4e00-\u9fff]"),
    "zh": re.compile(r"[\u4e00-\u9fff]"),
    "ja": re.compile(r"[\u3040-\u30ff\u4e00-\u9fff]"),
    "ko": re.compile(r"[\uac00-\ud7af\u1100-\u11ff]"),
}


def _drop_untranslated_echoes(ws: Workspace, cfg: dict, blocks: list[dict],
                              items: dict[str, object], zh_map: dict) -> list[str]:
    """Drop keys where the model echoed long English prose verbatim into `zh` so retry translates them."""
    target = langs.of_paper((ws.load("paper") or {}).get("meta"), cfg)
    script_re = _TARGET_SCRIPT_RE.get(target)
    blk_map = {str(b.get("id") or ""): b for b in blocks if isinstance(b, dict)}
    dropped: list[str] = []
    for k, en_val in items.items():
        zh_val = zh_map.get(k)
        if not isinstance(en_val, str) or not isinstance(zh_val, str):
            continue
        blk = blk_map.get(k) or {}
        if blk.get("role") in ("authors", "affiliations", "bib", "table_note") or blk.get("type") == "formula":
            continue
        if "```" in en_val:
            continue
        en_clean = " ".join(en_val.replace("‖", " ").split()).strip()
        zh_clean = " ".join(zh_val.replace("‖", " ").split()).strip()
        if not en_clean or not zh_clean:
            continue
        if en_clean.startswith("$$") and en_clean.endswith("$$"):
            continue
        en_words = re.findall(r"[A-Za-z]{2,}", en_clean)
        if len(en_words) < 8 or sum(len(w) for w in en_words) < 35:
            continue
        if script_re is not None:
            if script_re.search(zh_clean):
                continue
            if zh_clean.lower() == en_clean.lower():
                zh_map.pop(k, None)
                dropped.append(k)
                continue
            zh_words = {w.lower() for w in re.findall(r"[A-Za-z]{2,}", zh_clean)}
            en_word_set = {w.lower() for w in en_words}
            if en_word_set and len(zh_words & en_word_set) / len(en_word_set) >= 0.8:
                zh_map.pop(k, None)
                dropped.append(k)
        elif zh_clean.lower() == en_clean.lower():
            zh_map.pop(k, None)
            dropped.append(k)
    return dropped


def _fill_items(ws: Workspace, cfg: dict, batch: list[int], blocks: list[dict], items: dict[str, object],
                cancel, say, meter=None, custom_prompt: str = "", final_pages: list[int] | None = None,
                retry_missing: bool = True) -> None:
    if not items:
        if final_pages:
            fill_zh(ws, {}, final_pages, set())
        return
    if cancel.is_set():
        raise engines.Cancelled()
    marked, ends = sentences.mark_items(blocks, items)  # 英文先按句插好 ‖，譯文照著插，記句子對齊
    try:
        with timing.stage(meter, "translate"):
            text = engines.run(
                cfg,
                prompts_en.fill(ws, batch, marked, custom_prompt=custom_prompt),
                ws.root, None, cancel, meter, json_mode=True,
            )
    except engines.OutputLimitReached:
        if len(items) <= 1:
            raise
        pairs = list(items.items())
        mid = len(pairs) // 2
        _fill_items(ws, cfg, batch, blocks, dict(pairs[:mid]), cancel, say, meter, custom_prompt, None, retry_missing)
        _fill_items(ws, cfg, batch, blocks, dict(pairs[mid:]), cancel, say, meter, custom_prompt, final_pages, retry_missing)
        return
    data = engines.parse_json(text)
    if not isinstance(data, dict) or not isinstance(data.get("zh"), dict):
        raise engines.EngineError(tr("模型輸出的格式不對（缺 zh）"))
    problems = _fill_problems(data["zh"])
    if problems:
        say(tr("第 {page} 頁起有 {n} 處公式或格式問題，正在讓模型修正", page=batch[0], n=len(problems)))
        try:
            with timing.stage(meter, "repair"):
                data = batch_repair.repair(
                    data,
                    "zh",
                    problems,
                    lambda prompt: engines.run(cfg, prompt, ws.root, None, cancel, meter, json_mode=True),
                    lambda d: _fill_problems(d.get("zh", {})),
                )
        except engines.EngineError as e:
            pg_lbl = f"Pages {batch[0]}–{batch[-1]}" if len(batch) > 1 else f"Page {batch[0]}"
            journal(ws, f"{pg_lbl} fix failed, original translation kept: {e}")
    echo_dropped = _drop_untranslated_echoes(ws, cfg, blocks, items, data["zh"]) if retry_missing else []
    if echo_dropped:
        pg_lbl = f"Pages {batch[0]}–{batch[-1]}" if len(batch) > 1 else f"Page {batch[0]}"
        journal(ws, f"{pg_lbl}: retrying {len(echo_dropped)} untranslated item(s) ({', '.join(echo_dropped[:3])})")
    with timing.merge_lock(meter, _merge_lock):
        _unify_terms(ws, data, batch, {k: v if isinstance(v, str) else json.dumps(v, ensure_ascii=False) for k, v in items.items()})
        missing = fill_zh(ws, data, final_pages or [], set(items), sentences.unmark_fill(data["zh"], ends))
        _save_checks(ws, data.get("checks"), batch)
    if missing:
        if retry_missing and (0 < len(missing) < len(items) or echo_dropped):
            rem = {k: items[k] for k in missing if k in items}
            if rem:
                _fill_items(ws, cfg, batch, blocks, rem, cancel, say, meter, custom_prompt, final_pages, False)
                return
        raise engines.EngineError(tr("漏譯了 {n} 處（{ids}）", n=len(missing), ids=", ".join(missing[:5])))


def _fill_batch(ws: Workspace, cfg: dict, batch: list[int], cancel, say, meter=None, wait=False) -> None:
    """只讀原文整理過的頁：不重排，只給已有的塊補譯文。漏譯的鍵拋錯，重試時只譯剩下的。"""
    custom_prompt = str(cfg.get("custom_prompt") or "")[:2000]
    blocks = [b for b in ws.load("paper").get("blocks", []) if b.get("page") in batch]
    filled = [n for n in batch if any(b.get("page") == n for b in blocks)]
    empty = [n for n in batch if n not in filled]
    items = prompts_en.todo(blocks)
    if items:
        _fill_items(ws, cfg, batch, blocks, items, cancel, say, meter, custom_prompt, filled)
    elif filled:
        with timing.merge_lock(meter, _merge_lock):
            fill_zh(ws, {}, filled, set())
    if empty:
        with timing.merge_lock(meter, _merge_lock):
            continuation.fill_empty(ws, empty, wait)


_NON_REF_PROSE = re.compile(
    r"^\s*(?:Acknowledgements?|Competing interests?|Funding|Data availability|Author contributions?|Cite this article)\b",
    re.I,
)
_REF_CONT = re.compile(
    r"^(?:Available at:|https?://|www\.|doi:|\(?(?:Accessed|January|February|March|April|May|June|July|August|September|October|November|December)\b|[a-z])"
)


def _derive_cite_key(text: str) -> str:
    m = re.match(r"^\s*(?:\[(\d{1,3})\]|(\d{1,3})\.(?=\s))", text)
    if m:
        return m.group(1) or m.group(2)
    ym = re.search(r"\b((?:19|20)\d{2}[a-z]?)\b", text)
    if ym:
        head = re.split(r"[,(]", text, maxsplit=1)[0].strip()
        first = head.split()[0] if head.split() else ""
        surname = re.sub(r"[^A-Za-z0-9\u00C0-\u024F\-]", "", first)
        if surname:
            return f"{surname}-{ym.group(1)}"
    return ""


def _collect_reference_blocks(ws: Workspace, data: dict, batch: list[int]) -> None:
    """將參考文獻頁裡被模型拆成獨立 para 塊的條目歸併進頂層 references 清單，確保按整段參考文獻區排版。"""
    ref_pg = references_page(ws)
    if not ref_pg or max(batch) < ref_pg:
        return
    in_refs = False
    appendix_seen = False
    kept: list[dict] = []
    collected: list[dict] = []
    refs_insert_at: int | None = None
    has_refs_block = False

    for b in data.get("blocks", []):
        page = b.get("page") or batch[0]
        btype = b.get("type")
        if btype == "heading" and b.get("appendix"):
            in_refs = False
            appendix_seen = True
            kept.append(b)
            continue
        if btype == "references" or (btype == "heading" and _REF_LINE.match(str(b.get("en") or ""))):
            in_refs = True
            if not has_refs_block:
                if btype == "heading":
                    b = {"id": b["id"], "type": "references", "page": page, "en": "References", "zh": "參考文獻"}  # i18n-ok
                refs_insert_at = len(kept)
                kept.append(b)
                has_refs_block = True
            continue
        if page > ref_pg and not appendix_seen:
            in_refs = True
        en_raw = str(b.get("en") or "")
        is_ref_id = str(b.get("id") or "").lower().startswith("ref")
        if btype == "para" and not _NON_REF_PROSE.match(en_raw) and (in_refs or (page >= ref_pg and is_ref_id)):
            in_refs = True
            en_text = " ".join(xrefs.plain(en_raw).split())
            if not en_text:
                continue
            if collected and _REF_CONT.match(en_text):
                collected[-1]["text"] = collected[-1]["text"].rstrip() + " " + en_text
            else:
                if refs_insert_at is None and page == ref_pg:
                    refs_insert_at = len(kept)
                collected.append({"id": _derive_cite_key(en_text), "text": en_text, "page": page})
            continue
        kept.append(b)

    if collected:
        data.setdefault("references", []).extend(collected)
    if ref_pg in batch and (collected or data.get("references")) and not has_refs_block:
        blk = {"id": "refs", "type": "references", "page": ref_pg, "en": "References", "zh": "參考文獻"}  # i18n-ok
        if refs_insert_at is not None:
            kept.insert(refs_insert_at, blk)
        else:
            kept.append(blk)
    data["blocks"] = kept


def _drop_premature_references(ws: Workspace, data: dict, pages: list[int]) -> None:
    """小模型有時在正文頁憑空輸出參考文獻塊和條目。整批都在參考文獻標題所在頁之前時一律丟掉；
    找不到參考文獻標題（references_page 為 None）時不判斷，照模型給的。"""
    start = references_page(ws)
    if start and max(pages) < start:
        data["blocks"] = [b for b in data["blocks"] if b.get("type") != "references"]
        data.pop("references", None)


def _parse_and_repair(ws: Workspace, cfg: dict, batch: list[int], text: str, read: bool, cancel, say, meter,
                      taken: set[str] | None = None) -> dict:
    """解析模型輸出、規整塊 id、去掉幻覺出的參考文獻，有公式或格式問題時給一次修的機會。"""
    try:
        data = engines.parse_json(text)
    except engines.EngineError:
        (ws.root / "extract" / f"failed-{batch[0]:03d}.txt").write_text(text, encoding="utf-8")
        raise

    shared_taken = taken if taken is not None else _taken(ws, batch)

    def normalize(d: dict) -> dict:
        return _normalize(d, batch, shared_taken, ws.root / "extract")

    repair_taken = set(shared_taken)
    data = normalize(data)
    _drop_premature_references(ws, data, batch)
    _collect_reference_blocks(ws, data, batch)
    expected_notes = footnotes.expected(ws, data["blocks"])

    def check(d: dict) -> list[str]:
        return _problems(d) + footnotes.problems(d.get("blocks", []), expected_notes, read)

    problems = check(data)
    if problems:  # 給一次修的機會
        say(tr("第 {page} 頁起有 {n} 處公式或格式問題，正在讓模型修正", page=batch[0], n=len(problems)))
        try:
            with timing.stage(meter, "repair"):
                data = batch_repair.repair(
                    data, "blocks", problems,
                    lambda prompt: engines.run(cfg, prompt, ws.root, None, cancel, meter, json_mode=True),
                    check, normalize=lambda d: _normalize(d, batch, set(repair_taken), ws.root / "extract"),
                )
            _drop_premature_references(ws, data, batch)
            _collect_reference_blocks(ws, data, batch)
        except engines.EngineError as e:
            pg_lbl = f"Pages {batch[0]}–{batch[-1]}" if len(batch) > 1 else f"Page {batch[0]}"
            journal(ws, f"{pg_lbl} fix failed, original translation kept: {e}")
    return data


def _page_parts(ws: Workspace, page_n: int) -> list[str]:
    """把一頁送給模型的文字切成可以分開整理的單位：先按空行分段，分不開再按行。"""
    raw = prompts.page_text(ws, page_n)
    parts = [p for p in re.split(r"\n\s*\n", raw) if p.strip()]
    return parts if len(parts) > 1 else [ln for ln in raw.splitlines() if ln.strip()]


def _split_point(parts: list[str], start: int, end: int) -> int:
    mid = (start + end) // 2
    for offset in range(0, 7):
        for cand in (mid - offset, mid + offset):
            if start < cand < end:
                prev_s = parts[cand - 1].rstrip()
                next_s = parts[cand].lstrip()
                if (
                    prev_s.endswith((".", ")", "?", "!"))
                    and next_s[:1].isalnum()
                    and (next_s[0].isupper() or next_s[0].isdigit())
                    and not next_s.startswith(("Available at:", "Accessed:"))
                ):
                    return cand
    return mid


def _structure_in_parts(ws: Workspace, cfg: dict, page_n: int, total_pages: int, cancel, say, meter,
                        skip_head: bool, peek, compact: bool) -> bool:
    """單頁整理原文也超出輸出上限：把這頁的文字對半切開，一份份整理後再一次併入同一頁（塊 id 由 _normalize 避開已用的）。
    哪一份還超限就再對半切，切到只剩一段仍超限才放棄。這頁切不開（只有一段）返回 False，交回呼用方報錯。
    只送文字片段，不附原頁圖及下一頁全文，避免把下一頁正文複製到本頁。"""
    parts = _page_parts(ws, page_n)
    if len(parts) < 2:
        return False
    total = len(parts)
    init_mid = _split_point(parts, 0, total)
    queue = [(0, init_mid), (init_mid, total)]
    all_blocks: list[dict] = []
    all_refs: list[dict] = []
    taken = _taken(ws, [page_n])
    while queue:
        if cancel.is_set():
            raise engines.Cancelled()
        start, end = queue.pop(0)
        first = start == 0
        prompt = prompts_en.structure(ws, [page_n], "text", "", skip_head and first, (),
                                      page_text_override="\n\n".join(parts[start:end]))
        try:
            with timing.stage(meter, "translate"):
                text = engines.run(cfg, prompt, ws.root, [], cancel, meter, json_mode=True)
        except engines.OutputLimitReached:
            if end - start < 2:
                raise
            mid = _split_point(parts, start, end)
            queue[:0] = [(start, mid), (mid, end)]
            continue
        data = _parse_and_repair(ws, cfg, [page_n], text, True, cancel, say, meter, taken=taken)
        all_blocks.extend(data.get("blocks", []))
        all_refs.extend(data.get("references", []))
    if not all_blocks and not all_refs:
        raise engines.EngineError(tr("模型沒有產生可用的整理內容。"))
    merged = {"blocks": all_blocks, "references": all_refs}
    with timing.merge_lock(meter, _merge_lock):
        merged = _normalize(merged, [page_n], _taken(ws, [page_n]), ws.root / "extract")
        _drop_premature_references(ws, merged, [page_n])
        _collect_reference_blocks(ws, merged, [page_n])
        prepare_figures(ws.root, merged["blocks"], total_pages)
        drop = _one_references(ws, merged, [page_n])
        merge_blocks(ws, merged, done=[page_n], replace_pages=[page_n], en_only=True, drop_ids=drop)
        _locate_quietly(ws)
    return True


def _locate_quietly(ws: Workspace) -> None:
    try:
        pdfwork.locate(ws.root)
        figures.fill(ws)
    except Exception:  # noqa: BLE001 —— 定位失敗不影響閱讀
        log.exception("locate 失敗 %s", ws.id)


def _one_batch(ws: Workspace, cfg: dict, batch: list[int], total_pages: int, cancel, say, meter=None, read=False,
               skip_head=False, peek=(), front=False, compact: bool = False, wait: bool = False,
               ref_plan: local_references.PagePlan | None = None) -> None:
    """read：只讀原文，整理成塊但不翻譯。skip_head：上一頁由另一段同時在譯，頁首續文歸它。
    peek：分段交界處順便看一眼的相鄰頁（見 prompts.peek_note）。front：帶上前文參考（每段第一批，見 front_context）。
    compact：輸出上限很緊時用（單頁分兩步）：不帶前文參考，下一頁只給開頭，省下輸入給輸出。"""
    mode = engines.image_mode(cfg)
    images = [pdfwork.engine_image(ws.root, n) for n in sorted({*batch, *peek})] if mode != "text" else []
    nxt = batch[-1] + 1
    # 分段交界、引擎不能看圖：前一段最後一批拿下一頁全文補完跨頁那段（後一段第一批會跳過頁首續文，這裡補不全就丟了）
    if ref_plan and nxt in ref_plan.pure_ref_pages:
        head = ""
    elif ref_plan and nxt in ref_plan.split_pages:
        prose_before = ref_plan.split_pages[nxt].get("prose_before", "")
        if not prose_before:
            head = ""
        else:
            head_raw = prose_before if (mode == "text" and nxt in peek and not compact) else prose_before[:1500]
            cut = re.search(r"\[[^\[\]\n]*(?:\]\([^)\n]*)?$", head_raw) if not (mode == "text" and nxt in peek and not compact) else None
            head = head_raw[:cut.start()] if cut else head_raw
    else:
        head = _next_head(ws, nxt, whole=mode == "text" and nxt in peek and not compact) if nxt <= total_pages else ""
    overrides = {p: ref_plan.split_pages[p]["llm_text"] for p in batch if ref_plan and p in ref_plan.split_pages}
    custom_prompt = str(cfg.get("custom_prompt") or "")[:2000]
    if read:
        prompt = prompts_en.structure(ws, batch, mode, head, skip_head, peek, page_text_override=overrides or None)
    else:
        front_text = front_context.build(ws.root, batch[0]) if (front and not compact) else ""
        prompt = prompts.translate(ws, batch, mode, head, skip_head, peek, front_text, custom_prompt=custom_prompt,
                                   page_text_override=overrides or None)
    listing_figures = {(page, number): caption for page in batch
                       for number, (_, caption) in numbered_listings.read_listings(ws.root / "extract", page).items()}
    if listing_figures:
        prompt += "\n以下原頁圖題緊接在帶行號的程式碼後。每條保留為單獨的 figure 塊，照錄圖號和題注：\n" + "\n".join(  # i18n-ok
            f"p.{page} {caption}" for (page, _), caption in listing_figures.items())
    try:
        with timing.stage(meter, "translate"):
            text = engines.run(cfg, prompt, ws.root, images, cancel, meter, json_mode=True)
    except engines.OutputLimitReached:
        if read and len(batch) == 1 and _structure_in_parts(ws, cfg, batch[0], total_pages, cancel, say, meter,
                                                            skip_head, peek, compact):
            return
        raise
    data = _parse_and_repair(ws, cfg, batch, text, read, cancel, say, meter)
    if listing_figures:
        present = {(b["page"], numbered_listings.figure_number(b.get("caption_en")) or str(b.get("num")))
                   for b in data["blocks"] if b["type"] == "figure" and b.get("caption_en")}
        missing_figs = [f"p.{page} Fig. {num}" for page, num in listing_figures if (page, num) not in present]
        if missing_figs:
            raise engines.EngineError(tr("模型遺漏了原頁圖片區塊：{ids}", ids=", ".join(missing_figs)))
    if not data["blocks"] and not data.get("references"):  # 整批可能整頁都是上一頁那段的續文，確認屬實才算譯完
        with timing.merge_lock(meter, _merge_lock):
            if continuation.covered(ws, batch, read):
                merge_blocks(ws, {"blocks": []}, done=batch, replace_pages=batch, en_only=read)
                return
            if wait:
                raise continuation.WaitPrev(batch, read, lambda: merge_blocks(ws, {"blocks": []}, done=batch, replace_pages=batch, en_only=read))
        raise engines.EngineError(tr("模型沒有產生可用的整理內容。") if read else tr("模型沒有產生任何譯文。"))
    with timing.merge_lock(meter, _merge_lock):
        data = _normalize(data, batch, _taken(ws, batch), ws.root / "extract")  # 併發時別的批可能剛佔用了同名 id
        _drop_premature_references(ws, data, batch)
        split_in_batch = [p for p in batch if ref_plan and p in ref_plan.split_pages]
        if split_in_batch:
            split_set = set(split_in_batch)
            data["blocks"] = [b for b in data["blocks"] if not (b.get("type") == "references" and b.get("page") in split_set)]
            if data.get("references"):
                data["references"] = [r for r in data["references"] if r.get("page") not in split_set]
            non_split = [p for p in batch if p not in split_set]
            if non_split:
                _collect_reference_blocks(ws, data, non_split)
            for sp in split_in_batch:
                local_references.parse_split_page(ws, sp, ref_plan, data, cfg)
        else:
            _collect_reference_blocks(ws, data, batch)
        missing = page_check.missing_pages(ws, batch, data)  # 有的頁有內容、有的頁整頁漏了：漏的頁不算譯完
        keep = [n for n in batch if n not in missing]
        prepare_figures(ws.root, data["blocks"], total_pages)
        _unify_terms(ws, data, batch)
        drop = _one_references(ws, data, batch)
        merge_blocks(ws, data, done=keep, replace_pages=keep, en_only=read, drop_ids=drop, check_boundaries=True)
        _save_checks(ws, data.get("checks"), batch)
        _locate_quietly(ws)
    if missing:
        raise page_check.MissingPages(missing)


def _one_references(ws: Workspace, data: dict, batch: list[int]) -> list[str]:
    """全文只留一個「參考文獻」塊（頁面上它會把整張參考文獻表畫出來，兩個就畫兩遍）。
    參考文獻跨了幾批（分段並行時可能兩段各起一個）時留頁碼最早的那個；這批的更早，就接過已有那塊的 id
    （掛在上面的筆記還掛得住），返回要在合併時一併刪掉的舊塊 id。在合併鎖裡調。"""
    mine = [b for b in data["blocks"] if b.get("type") == "references"]
    if not mine:
        return []
    others = [b for b in ws.load("paper").get("blocks", []) if b.get("type") == "references" and b.get("page") not in batch]
    keep = min(mine, key=lambda b: b.get("page") or 0)
    data["blocks"] = [b for b in data["blocks"] if b.get("type") != "references" or b is keep]
    if not others:
        return []
    if min(b.get("page") or 0 for b in others) <= (keep.get("page") or 0):
        data["blocks"].remove(keep)
        return []
    keep["id"] = others[0]["id"]
    return [b["id"] for b in others]


def _unify_terms(ws: Workspace, data: dict, batch: list[int], en_of: dict | None = None) -> None:
    """這批新報的術語和術語表裡已有的譯法不同（分段並行時幾段各自先定了譯法）：譯文改成已有的說法。在合併鎖裡調。"""
    for en, mine, old in terms.unify(ws.load("paper").get("glossary", []), data, en_of):
        journal(ws, f'Terminology unified starting from page {batch[0]}: "{mine}" -> "{old}" for {en}')


def _save_checks(ws: Workspace, checks, batch: list[int]) -> None:
    """模型發現的原文問題 → 頁邊的「原文核對提示」。重譯這幾頁時，先去掉上次翻譯留下的那幾條。"""
    pages = {b["id"]: b.get("page") for b in ws.load("paper").get("blocks", [])}
    old = [e["id"] for e in ws.load("discussion").get("entries", [])
           if e.get("kind") == "check" and e.get("by") == "translator" and pages.get(e.get("anchor")) in batch]
    if old:
        ws.update("discussion", lambda d: d.__setitem__("entries", [e for e in d["entries"] if e.get("id") not in old]))
    items = [{"kind": "check", "by": "translator", "anchor": c["anchor"], "quote": sentences.strip(str(c.get("quote") or ""))[:200],
              "title": str(c.get("title") or "")[:80], "body": str(c["body"])}
             for c in (checks or []) if isinstance(c, dict) and c.get("anchor") in pages and str(c.get("body") or "").strip()]
    if items:
        try:
            add_discussion(ws, items)
        except ValueError as e:
            journal(ws, f"Verification prompt failed to save: {e}")


def _batches(pages: list[int], size: int, en_pages: set[int]) -> list[list[int]]:
    """分批：只把連續的頁放一批（續傳時中間隔著已譯的頁，跨頁續文對不上）；只讀原文整理過的頁（補譯文）和要從頭譯的頁不混在一批裡。"""
    out: list[list[int]] = []
    for n in pages:
        if out and n == out[-1][-1] + 1 and len(out[-1]) < size and (out[-1][0] in en_pages) == (n in en_pages):
            out[-1].append(n)
        else:
            out.append([n])
    return out


def _staged_single_page(ws: Workspace, cfg: dict, page_n: int, total_pages: int, cancel, say, meter,
                        skip_head: bool, peek, wait: bool = False,
                        ref_plan: local_references.PagePlan | None = None) -> None:
    """單頁一次譯完會超出輸出上限：先整理原文（只輸出英文結構），再按塊補譯文，每次的輸出都小一半以上。
    這頁原來已有譯文時先留快照，中途失敗就還原，重譯失敗不會讓讀者丟掉舊譯文；
    全新的頁失敗時留下已整理好的原文（記在 en_pages），下次直接補譯文。"""
    with timing.merge_lock(meter, _merge_lock):
        snap = snapshot_page(ws, page_n)
    try:
        _one_batch(ws, cfg, [page_n], total_pages, cancel, say, meter, True, skip_head, peek, False, compact=True, wait=wait, ref_plan=ref_plan)
        if cancel.is_set():
            raise engines.Cancelled()
        _fill_batch(ws, cfg, [page_n], cancel, say, meter, wait=wait)
    except BaseException:
        if snap["blocks"]:
            with timing.merge_lock(meter, _merge_lock):
                restore_page(ws, snap)
        raise


def translate_pages(ws: Workspace, cfg: dict, pages: list[int], cancel, report, meter=None, read=False,
                    repair_only=()) -> dict[int, str]:
    """翻譯給定的頁（已完成的頁會重譯並替換；只讀原文整理過的頁就地補譯文）。report(done, total, message)；
    meter 收集 token 用量。read：只讀原文，把頁整理成塊但不翻譯。返回沒做成的頁 {頁碼: 原因}。"""
    if cancel.is_set():
        raise engines.Cancelled()
    blank = blank_pages.find(ws, pages, cancel)
    if cancel.is_set():
        raise engines.Cancelled()
    if blank:
        with timing.merge_lock(meter, _merge_lock):
            merge_blocks(ws, {"blocks": []}, done=blank)
        pages = [n for n in pages if n not in blank]

    local_refs_done: list[int] = []
    ref_plan: local_references.PagePlan | None = None
    if cfg.get("local_references", True) and pages:
        ref_plan = local_references.analyze_paper(ws, pages)
        pure_res = local_references.apply_pure_pages(ws, ref_plan, cfg)
        if pure_res:
            ref_data, pure_pages, drop_ids = pure_res
            with timing.merge_lock(meter, _merge_lock):
                merge_blocks(ws, ref_data, done=pure_pages, replace_pages=pure_pages, en_only=False, drop_ids=drop_ids)
            journal(ws, f"Local references parser handled {len(pure_pages)} reference pages (0 LLM calls)")
            local_refs_done = pure_pages
            pages = [n for n in pages if n not in set(pure_pages)]

    auto_done = len(blank) + len(local_refs_done)
    if not pages:
        if repair_only:
            return sentence_repair.settle(ws, engines.for_translation(cfg), repair_only, cancel, meter)
        report(auto_done, auto_done, tr("結束，全部成功"))
        return {}
    if auto_done:
        original_report = report
        report = lambda done, total, message: original_report(done + auto_done, total + auto_done, message)

    cfg = engines.for_translation(cfg)  # 本機 CLI 不載入使用者的 MCP、多餘的工具定義（問 AI 不走這裡）
    paper = ws.load("paper")
    total_pages = paper.get("meta", {}).get("page_count") or 0
    en_pages = set() if read else set(paper.get("translation", {}).get("en_pages", []))

    mineru_ok_pages: list[int] = []
    if mineru.is_enabled(cfg):
        pending_mineru = [n for n in pages if n not in en_pages]
        if pending_mineru:
            try:
                report(0, len(pages), tr("正在使用 MinerU 解析 PDF 結構…"))
                mineru_ok_pages, mineru_data = mineru.extract_to_workspace(
                    ws,
                    cfg,
                    pending_mineru,
                    total_pages,
                    cancel,
                    split_pages=ref_plan.split_pages if ref_plan else None,
                    ref_plan=ref_plan,
                )
                if mineru_ok_pages:
                    with timing.merge_lock(meter, _merge_lock):
                        drop = _one_references(ws, mineru_data, mineru_ok_pages)
                        merge_blocks(ws, mineru_data, done=mineru_ok_pages, replace_pages=mineru_ok_pages, en_only=True, drop_ids=drop)
                        _locate_quietly(ws)
                    journal(ws, f"MinerU extracted structure for {len(mineru_ok_pages)} pages ({mineru.mode_label(cfg)})")
                    paper = ws.load("paper")
                    if read:
                        pages = [n for n in pages if n not in set(mineru_ok_pages)]
                        if not pages:
                            report(len(mineru_ok_pages), len(mineru_ok_pages), tr("結束，全部成功"))
                            return {}
                    else:
                        en_pages = set(paper.get("translation", {}).get("en_pages", []))
            except engines.Cancelled:
                raise
            except Exception as exc:  # noqa: BLE001 —— MinerU 失敗時自動回退至內建 LLM 流程
                log.warning("MinerU 解析失敗 %s，改用內建 LLM 流程: %s", ws.id, exc)
                journal(ws, f"MinerU unavailable, falling back to built-in LLM pipeline: {str(exc)[:300]}")

    size = max(1, int(cfg.get("batch_pages") or 2))
    # 分段並行：切成幾段連續的頁同時譯，段內一批接一批（見 segments.py）
    k = segments.workers(cfg.get("concurrency"), len(_batches(pages, size, en_pages)))
    lanes = [_batches(seg, size, en_pages) for seg in segments.plan(pages, size, k, ws.root)]
    batches = [b for lane in lanes for b in lane]
    verb = tr("正在整理原文") if read else tr("正在翻譯")
    workers = max(1, len(lanes))
    job_pages = set(pages)
    had = set(paper.get("translation", {}).get("done_pages", [])) - en_pages  # 開譯前已經有譯文的頁
    lane_of = {n: i for i, lane in enumerate(lanes) for b in lane for n in b}
    state = {"done": 0, "active": set(), "quota": "", "ok": set(), "prefer_staged": False}  # ok：這次已經做成的頁
    failed: dict[int, str] = {}
    later: list[continuation.WaitPrev] = []
    lock = threading.Lock()
    bad = netcheck.problem(cfg)
    if bad:
        raise engines.EngineError(bad)
    if not read and not paper.get("meta", {}).get("target"):  # 第一次翻譯時記下譯文語言，之後改設定不影響這篇
        old_zh = any(b.get("zh") or b.get("caption_zh") for b in paper.get("blocks", []))  # 1.3 以前譯的都是中文
        target = "zh" if old_zh else langs.of_paper(paper.get("meta"), cfg)
        ws.update("paper", lambda p: p.setdefault("meta", {}).setdefault("target", target))
    def en_page_range(b):
        return f"Pages {b[0]}–{b[-1]}" if len(b) > 1 else f"Page {b[0]}"

    ro_pfx = "[Read-only] " if read else ""
    journal(ws, f"{ro_pfx}Started: {len(pages)} pages, {len(batches)} batches, engine {engines.engine_name(cfg.get('engine'))}, concurrency {workers}")

    def label(batch):
        return tr("第 {a}–{b} 頁", a=batch[0], b=batch[-1]) if len(batch) > 1 else tr("第 {page} 頁", page=batch[0])

    if workers > 1:
        ranges_str = ", ".join(en_page_range(sorted({lane[0][0], lane[-1][-1]})) for lane in lanes)
        journal(ws, f"Concurrent translation in {workers} segments: {ranges_str}")

    def say(msg=None):
        with lock:
            active = sorted(state["active"])
            sep = " " if lang() == "en" else ""
            text = msg or ((verb + sep + tr("、").join(label(b) for b in active)) if active else verb)
            report(state["done"], len(pages), text)

    def work(batch):
        if cancel.is_set():
            return
        if state["quota"]:  # 額度用完了，不再白跑
            with lock:
                state["done"] += len(batch)
                for n in batch:
                    failed[n] = state["quota"]
            return
        with lock:
            state["active"].add(tuple(batch))
            p = batch[0] - 1  # 上一頁這次也要譯、還沒譯好（在別的段裡同時譯）：跨頁那段歸它，這批跳過頁首續文
            skip_head = p in job_pages and p not in state["ok"] and p not in en_pages
            wait = bool(skip_head or (p in job_pages and p not in state["ok"]))
            # 交界兩邊都看一眼相鄰頁的原頁圖：後一段第一批看上一頁末尾，前一段最後一批看下一頁開頭
            q = batch[-1] + 1
            # 下一頁存在、不在本段（別的段在譯，或者斷點續傳時已經譯過、跳過了頁首續文）：本批負責把跨頁那段補完整
            owner = q <= total_pages and lane_of.get(q) != lane_of[batch[-1]] and q not in en_pages
            peek = ([p] if skip_head else []) + ([q] if owner else [])
            # 每段第一批、上一頁還沒有譯文（同時在別的段裡譯，或從沒譯過）：給原文的前文參考
            front = batch is lanes[lane_of[batch[0]]][0] and batch[0] > 1 and (p not in had or skip_head)
        with lock:
            prefer_staged = state["prefer_staged"]
        say()
        err, todo = None, batch
        stage_single_page = prefer_staged and not read and len(batch) == 1 and batch[0] not in en_pages
        for attempt in range(2):
            try:
                if stage_single_page:
                    _staged_single_page(ws, cfg, todo[0], total_pages, cancel, say, meter, skip_head, peek, wait=wait, ref_plan=ref_plan)
                elif todo[0] in en_pages:
                    _fill_batch(ws, cfg, todo, cancel, say, meter, wait=wait)
                elif todo is batch:
                    _one_batch(ws, cfg, batch, total_pages, cancel, say, meter, read, skip_head, peek, front, wait=wait, ref_plan=ref_plan)
                else:  # 只重譯這批裡漏掉的頁：前面的頁已經並進去了，不用再跳過頁首續文
                    _one_batch(ws, cfg, todo, total_pages, cancel, say, meter, read, ref_plan=ref_plan)
                with lock:
                    state["ok"].update(todo)
                journal(ws, f"{en_page_range(todo)} completed")
                err = None
                break
            except continuation.WaitPrev as e:
                with lock:
                    later.append(e)
                err = None
                break
            except page_check.MissingPages as e:
                with lock:
                    state["ok"].update(n for n in todo if n not in e.pages)
                todo = e.pages
                err = tr("模型漏譯了這一頁")
                journal(ws, f"{en_page_range(todo)} missed entirely by model, retrying individually")
            except engines.Cancelled:
                raise
            except engines.OutputLimitReached as e:
                err = (tr("模型輸出被截斷了（超過它的輸出長度上限）。在設定裡把「每次交給模型的頁數」調成 1 頁再試。")
                       if len(todo) > 1 else str(e))
                journal(ws, f"{en_page_range(todo)} failed (attempt {attempt + 1}): {err[:500]}")
                log.warning("翻譯失敗 %s %s: %s", ws.id, todo, err[:300])
                if cancel.is_set():
                    raise engines.Cancelled()
                if attempt or read or len(todo) != 1 or todo[0] in en_pages or stage_single_page:
                    break
                with lock:
                    state["prefer_staged"] = True
                stage_single_page = True
                say(tr("單頁輸出達到上限，正在分開整理原文和翻譯"))
            except Exception as e:  # noqa: BLE001
                err = str(e) if isinstance(e, engines.EngineError) else f"{type(e).__name__}: {e}"
                journal(ws, f"{en_page_range(todo)} failed (attempt {attempt + 1}): {err[:500]}")
                log.warning("翻譯失敗 %s %s: %s", ws.id, todo, err[:300])
                if cancel.is_set():
                    raise engines.Cancelled()
                if netcheck.cannot_continue(err):
                    state["quota"] = err[:300]
                    journal(ws, "Quota exceeded or connection lost, stopping remaining pages")
                    break
        with lock:
            state["active"].discard(tuple(batch))
            state["done"] += len(batch)
            if err:
                for n in todo:
                    failed[n] = err[:300]
        say()

    def run_lane(lane):
        for batch in lane:
            if cancel.is_set():
                return
            work(batch)

    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [pool.submit(run_lane, lane) for lane in lanes]
        for f in futures:
            f.result()  # Cancelled 在這裡丟擲去
    if cancel.is_set():
        raise engines.Cancelled()
    for e in later:
        if cancel.is_set():
            raise engines.Cancelled()
        retry = None if state["quota"] else (
            (lambda p=e.pages: _fill_batch(ws, cfg, p, cancel, say, meter, wait=False))
            if e.pages[0] in en_pages else
            (lambda p=e.pages, r=e.read: _one_batch(ws, cfg, p, total_pages, cancel, say, meter, r, ref_plan=ref_plan, wait=False))
        )
        cont_err = continuation.settle(ws, e, _merge_lock, retry=retry, note=lambda m, p=e.pages: journal(ws, f"{en_page_range(p)}: {m}"))
        if cont_err:
            failed.update(dict.fromkeys(e.pages, cont_err))
        else:
            state["ok"].update(e.pages)
    edges = set(repair_only) | {n for p in state["ok"] for n in (p, p + 1)}
    edges = {n for n in edges if not {n - 1, n}.intersection(failed)}
    boundary_errors = sentence_repair.settle(ws, cfg, edges, cancel, meter, quota=state["quota"])
    failed.update(boundary_errors)
    blocked = bool(state["quota"]) or any(netcheck.cannot_continue(err) for err in boundary_errors.values())
    if not read and len(batches) > 1 and not blocked and state["ok"]:
        try:  # 檢查失敗或這時取消，都不影響已經譯好的內容：照常結束，不算取消
            report(state["done"], len(pages), tr("正在檢查術語一致性"))
            consistency.check(ws, cfg, sorted(state["ok"]), cancel, meter, journal, _merge_lock)
        except engines.Cancelled:
            journal(ws, "Terminology consistency check cancelled, translation kept")
        except Exception as e:  # noqa: BLE001
            journal(ws, f"Terminology consistency check failed: {str(e)[:300]}")
            log.warning("術語一致性檢查失敗 %s: %s", ws.id, e)
    journal(ws, f"Finished, {len(failed)} pages failed: {sorted(failed)}" if failed else "Finished, all successful")
    return failed


def answer(ws: Workspace, cfg: dict, note_id: str, cancel) -> None:
    note = ws.load("reader").get("notes", {}).get(note_id)
    if not note:
        raise KeyError(note_id)
    text = engines.run(engines.for_translation(cfg), prompts.answer(ws, note), ws.root, None, cancel).strip()
    if not text:
        raise engines.EngineError(tr("模型沒有提供回答。"))
    add_discussion(ws, [{"reply_to": note_id, "kind": "reply", "body": text, "by": engines.who(cfg)}])


def retranslate(ws: Workspace, cfg: dict, key: str, hint: str, cancel) -> None:
    prompt, en_ends = prompts.retranslate(ws, key, hint)
    data = engines.parse_json(engines.run(engines.for_translation(cfg), prompt, ws.root, None, cancel))
    zh = (data or {}).get("zh", "").strip() if isinstance(data, dict) else ""
    if not zh:
        raise engines.EngineError(tr("模型沒有產生新的譯文。"))
    zh, sents = sentences.zh_sents(*en_ends, zh) if en_ends else (sentences.strip(zh), None)
    set_block_text(ws, key, zh, sents)


def retranslate_table(ws: Workspace, cfg: dict, key: str, hint: str, cancel) -> None:
    """讓翻譯模型（可搭配原頁圖與補充提示）重新切分並解析單個表格區塊。"""
    trans_cfg = engines.for_translation(cfg)
    mode = engines.image_mode(trans_cfg)
    bid = key.partition("#")[0]
    paper = ws.load("paper") or {}
    blk = next((b for b in paper.get("blocks", []) if b.get("id") == bid and b.get("type") == "table"), None)
    if not blk:
        raise KeyError(bid)
    images = []
    if mode != "text" and blk.get("page"):
        try:
            images = [pdfwork.engine_image(ws.root, int(blk["page"]))]
        except Exception:  # noqa: BLE001
            images = []
    prompt = prompts.retranslate_table(ws, bid, hint, mode)
    data = engines.parse_json(engines.run(trans_cfg, prompt, ws.root, images, cancel, json_mode=True))
    if not isinstance(data, dict) or not (isinstance(data.get("head"), list) or isinstance(data.get("rows"), list)):
        raise engines.EngineError(tr("模型沒有輸出有效的表格內容"))
    try:
        set_table_block(ws, bid, data)
    except ValueError as e:
        raise engines.EngineError(str(e)) from None
