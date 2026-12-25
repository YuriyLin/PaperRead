"""Formula lens: what every symbol of a paper means, and what each numbered formula says.

The reading page finds the symbols (web/js/reader/formula-symbols.js) and sends them here; a model reads the
passages around them. A meaning counts as stated by the paper only when its quote is really found in the text.
Everything else is kept, but marked as inferred.

symbols.json: {"schema": 1, "model", "at",
  "asked": [key, …],                      symbols already looked up, also those nothing was found for
  "symbols": [{"key", "tex", "meaning", "anchor", "quote", "inferred"}],
  "equations": {block id: {"tex", "summary", "steps": [text, …]}}}
"""
from __future__ import annotations

import re
import threading

from . import chat_models, config, engines, langs, usage
from .i18n import tr
from .smart_annotations import _normalized_match
from .store import Workspace, now_iso

SCHEMA = 1
MAX_SYMBOLS = 240
MAX_EQUATIONS = 160
CHUNK_CHARS = 9000
CHUNK_SYMBOLS = 40
BLOCKS_PER_SYMBOL = 6
MAX_MEANINGS = 4
ATTEMPTS = 2


def empty() -> dict:
    return {"schema": SCHEMA, "model": "", "at": "", "asked": [], "symbols": [], "equations": {}}


def block_source(block: dict) -> str:
    """Original text of a block; the translation only when there is no original."""
    kind = block.get("type")
    if kind == "math":
        return f"$${block.get('tex') or ''}$$"
    if kind == "list":
        return "\n".join(str(i.get("en") or i.get("zh") or "") for i in block.get("items") or [] if isinstance(i, dict))
    if kind in ("table", "figure"):
        return str(block.get("caption_en") or block.get("caption_zh") or "")
    return str(block.get("en") or block.get("zh") or "")


def clean_request(paper: dict, body: dict) -> dict:
    """Check what the page sent. Raises ValueError when there is nothing to look up."""
    blocks = {str(b.get("id")): b for b in paper.get("blocks") or [] if isinstance(b, dict)}
    symbols, seen = [], set()
    for raw in body.get("symbols") if isinstance(body.get("symbols"), list) else []:
        if not isinstance(raw, dict):
            continue
        key, tex = str(raw.get("key") or "").strip(), str(raw.get("tex") or "").strip()
        if not key or not tex or key in seen or len(key) > 160 or len(tex) > 200:
            continue
        anchors = raw.get("anchors") if isinstance(raw.get("anchors"), list) else []
        anchors = list(dict.fromkeys(str(a) for a in anchors if str(a) in blocks))[:BLOCKS_PER_SYMBOL]
        if not anchors:
            continue
        seen.add(key)
        symbols.append({"key": key, "tex": tex, "anchors": anchors})
        if len(symbols) >= MAX_SYMBOLS:
            break
    wanted = body.get("equations") if isinstance(body.get("equations"), list) else []
    equations = [i for i in dict.fromkeys(str(x) for x in wanted) if (blocks.get(i) or {}).get("type") == "math"][:MAX_EQUATIONS]
    if not symbols and not equations:
        raise ValueError(tr("這篇論文沒有可以整理的公式符號"))
    return {"symbols": symbols, "equations": equations, "replace": bool(body.get("replace"))}


def _chunks(paper: dict, symbols: list[dict], equations: list[str]) -> list[dict]:
    """Passages in reading order, split so that one request stays small: [{"records", "symbols", "equations"}]."""
    blocks = [b for b in paper.get("blocks") or [] if isinstance(b, dict) and b.get("type") != "references"]
    order = {str(b.get("id")): n for n, b in enumerate(blocks)}
    keep = {order[a] for s in symbols for a in s["anchors"] if a in order}
    for eq in equations:  # a formula is explained by the sentences right around it
        if eq in order:
            keep.update(n for n in range(order[eq] - 1, order[eq] + 3) if 0 <= n < len(blocks))
    section, out, current, size = "", [], None, 0
    placed: set[str] = set()
    for n, block in enumerate(blocks):
        if block.get("type") == "heading":
            section = str(block.get("en") or block.get("zh") or "")
        if n not in keep:
            continue
        bid, text = str(block.get("id")), block_source(block).strip()
        if not text:
            continue
        # A symbol goes with the first passage it appears in; its other passages stay available as context
        mine = [s for s in symbols if s["key"] not in placed and bid in s["anchors"]]
        if current is None or size + len(text) > CHUNK_CHARS or len(current["symbols"]) + len(mine) > CHUNK_SYMBOLS:
            current, size = {"records": [], "symbols": [], "equations": []}, 0
            out.append(current)
        current["records"].append({"id": bid, "section": section, "text": text[:CHUNK_CHARS]})
        size += len(text)
        current["symbols"].extend(mine)
        placed.update(s["key"] for s in mine)
        if bid in equations:
            current["equations"].append(bid)
    # The sentence that defines a symbol often comes after the formula and may have landed in a later chunk
    by_id = {r["id"]: r for c in out for r in c["records"]}
    for chunk in out:
        have = {r["id"] for r in chunk["records"]}
        for symbol in chunk["symbols"]:
            for anchor in symbol["anchors"]:
                if anchor in by_id and anchor not in have and sum(len(r["text"]) for r in chunk["records"]) < CHUNK_CHARS * 1.5:
                    have.add(anchor)
                    chunk["records"].append(by_id[anchor])
    return [c for c in out if c["symbols"] or c["equations"]]


def _prompt(title: str, meta: dict, chunk: dict, known: list[dict]) -> str:
    rule = langs.reply_language_rule(meta)
    records = "\n\n".join(f"[block={r['id']} section={r['section']}]\n{r['text']}" for r in chunk["records"])
    symbols = "\n".join(f"- s{n}: ${s['tex']}$" for n, s in enumerate(chunk["symbols"], 1)) or "（無）"  # i18n-ok: model prompt
    equations = "\n".join(f"- {i}" for i in chunk["equations"]) or "（無）"  # i18n-ok: model prompt
    several = {s["key"] for n, s in enumerate(known) if any(s["key"] == o["key"] for o in known[:n])}
    earlier = "\n".join(f"- ${s['tex']}$：{s['meaning']}" + (f"（{s['section']}）" if s["key"] in several and s.get("section") else "") for s in known[-40:])  # i18n-ok: model prompt
    return (
        "你是論文公式的閱讀助手。只根據下面的論文段落工作，不可捏造論文沒有的內容。\n"  # i18n-ok: model prompt
        f"論文：{title}\n\n"  # i18n-ok: model prompt
        "【任務一】說明每個符號在這篇論文裡代表什麼。\n"  # i18n-ok: model prompt
        f"- meaning：{rule}，一句話，40 字以內，直接寫它是什麼；有維度、取值範圍或單位就一併寫出。不要重複符號本身。\n"  # i18n-ok: model prompt
        "- quote：論文中定義或說明這個符號的原句，逐字照抄段落文字，不翻譯、不改寫、不用省略號；block 填那一段的編號。\n"  # i18n-ok: model prompt
        "- 段落沒有明說、但能從公式或慣例判斷時，照樣寫 meaning，quote 與 block 留空字串。完全無法判斷就不要列出這個符號。\n"  # i18n-ok: model prompt
        "- 同一個符號若在不同段落明確代表不同的東西（例如前面是拉普拉斯變數、後面是滑模面），用同一個 id 每種意思各列一筆，每筆都要附該處的 quote 與 block。換個說法、舉例或補充維度不算不同，仍只列一筆。\n"  # i18n-ok: model prompt
        "【任務二】解釋每條公式。\n"  # i18n-ok: model prompt
        f"- summary：{rule}，一到兩句，說明這條公式在算什麼、為什麼需要它。\n"  # i18n-ok: model prompt
        f"- steps：{rule}，依閱讀順序拆成 2 到 5 步，每步說明公式中的一個部分在做什麼；數學式寫成 $TeX$。\n\n"  # i18n-ok: model prompt
        "只輸出 JSON，不要 Markdown 或其他文字。JSON 字串裡的反斜線要寫成兩個。格式：\n"  # i18n-ok: model prompt
        '{"symbols":[{"id":"s1","meaning":"…","quote":"…","block":"…"}],"equations":[{"id":"公式的 block 編號","summary":"…","steps":["…"]}]}\n\n'  # i18n-ok: model prompt
        f"要說明的符號：\n{symbols}\n\n要解釋的公式（block 編號）：\n{equations}\n\n"  # i18n-ok: model prompt
        + (f"前文已知的符號，供解釋公式時參考：\n{earlier}\n\n" if earlier else "")  # i18n-ok: model prompt
        + f"論文段落：\n{records}"  # i18n-ok: model prompt
    )


def _line(value, limit: int) -> str:
    return re.sub(r"\s+", " ", value).strip()[:limit] if isinstance(value, str) else ""


_WRAPPERS = re.compile(r"\\(?:math[a-z]+|text[a-z]*|bm|boldsymbol|pmb|operatorname\*?|(?:wide)?(?:hat|tilde)|bar|overline|vec|d?dot|breve|check)(?![A-Za-z])")


def _mentions(quote: str, tex: str) -> bool:
    """Whether a quoted sentence speaks of the symbol at all. Greek letters and signs are not checked: a text layer spells them in many ways."""
    base = re.match(r"[\s{]*([A-Za-z]+)", _WRAPPERS.sub("", tex))
    if not base:
        return True
    name = base[1]
    if len(name) > 2:
        return name.lower() in re.sub(r"[\s{}]", "", quote).lower()
    formulas = re.findall(r"\$([^$]+)\$", quote)
    return any(name in re.sub(r"\\[A-Za-z]+", " ", f) for f in formulas) or bool(re.search(rf"(?<![A-Za-z]){name}(?![A-Za-z])", quote))


def _readable(text: str) -> bool:
    """Small models sometimes lose their way inside a formula; such a sentence is worse than none."""
    parts = text.split("$")
    return len(parts) % 2 == 1 and all(p.count("{") == p.count("}") for p in parts[1::2])


def _read_answer(raw, chunk: dict, paper: dict) -> tuple[list[dict], dict]:
    """Keep only answers to what was asked, and check every quote against the paper."""
    if not isinstance(raw, dict):
        return [], {}
    texts = {r["id"]: r["text"] for r in chunk["records"]}
    asked = {f"s{n}": s for n, s in enumerate(chunk["symbols"], 1)}
    symbols, given = [], {}
    for row in raw.get("symbols") if isinstance(raw.get("symbols"), list) else []:
        if not isinstance(row, dict):
            continue
        sid, meaning = str(row.get("id") or ""), _line(row.get("meaning"), 240)
        if sid not in asked or not meaning or not _readable(meaning):
            continue
        quote, anchor, found = _line(row.get("quote"), 400), str(row.get("block") or ""), None
        if len(quote) >= 4 and _mentions(quote, asked[sid]["tex"]):
            for bid in dict.fromkeys([anchor, *texts]):
                match = _normalized_match(texts.get(bid, ""), quote)
                if match:
                    found = (bid, match[1])
                    break
        # A further meaning needs a sentence of its own that says so: it takes over from that passage on
        earlier = given.setdefault(sid, [])
        if earlier and (not found or len(earlier) >= MAX_MEANINGS or any(found[0] == e["anchor"] or meaning == e["meaning"] for e in earlier)):
            continue
        symbols.append({"key": asked[sid]["key"], "tex": asked[sid]["tex"], "meaning": meaning,
                        "anchor": found[0] if found else "", "quote": found[1] if found else "", "inferred": not found})
        earlier.append(symbols[-1])
    tex = {str(b.get("id")): str(b.get("tex") or "") for b in paper.get("blocks") or [] if isinstance(b, dict) and b.get("type") == "math"}
    equations = {}
    for row in raw.get("equations") if isinstance(raw.get("equations"), list) else []:
        if not isinstance(row, dict) or str(row.get("id") or "") not in chunk["equations"]:
            continue
        summary = _line(row.get("summary"), 600)
        steps = [s for s in (_line(x, 500) for x in (row.get("steps") if isinstance(row.get("steps"), list) else [])) if s and _readable(s)][:8]
        if not _readable(summary):
            summary = ""
        if summary or steps:
            equations[str(row["id"])] = {"tex": tex[str(row["id"])], "summary": summary, "steps": steps}
    return symbols, equations


def _ask(cfg: dict, prompt: str, ws: Workspace, cancel, meter):
    for attempt in range(ATTEMPTS):
        answer = engines.run(cfg, prompt, ws.root, [], cancel, meter, True)
        try:
            return engines.parse_json(answer)
        except engines.EngineError:  # broken JSON; connection and quota errors come from run() and are not retried
            if attempt + 1 == ATTEMPTS:
                raise


def generate(ws: Workspace, request: dict, *, model_id: str = "", cancel: threading.Event | None = None, on_progress=None) -> dict:
    """Look the symbols up and save after every request, so stopping or failing keeps what is already done."""
    paper = ws.load("paper") or {}
    meta = paper.get("meta") or {}
    title = meta.get("title_en") or meta.get("title_zh") or tr("未命名論文")
    symbols, equations = request["symbols"], request["equations"]
    chunks = _chunks(paper, symbols, equations)
    if not chunks:
        raise ValueError(tr("這篇論文沒有可以整理的公式符號"))
    cfg, selected = chat_models.engine_cfg(config.load(), model_id or None)
    cfg = engines.for_translation(cfg)
    model = chat_models.label(selected)
    meter = usage.Meter(cfg.get("engine") or "")
    known = [] if request.get("replace") else list((ws.load("symbols") or {}).get("symbols") or [])
    found = 0
    if on_progress:
        on_progress(0, len(chunks))
    for number, chunk in enumerate(chunks, 1):
        if cancel is not None and cancel.is_set():
            raise engines.Cancelled()
        raw = _ask(cfg, _prompt(title, meta, chunk, known), ws, cancel, meter)
        rows, explained = _read_answer(raw, chunk, paper)
        keys = {s["key"] for s in chunk["symbols"]}

        def save(data):
            for name, value in empty().items():
                data.setdefault(name, value)
            data["symbols"] = [s for s in data["symbols"] if s.get("key") not in keys] + rows
            data["asked"] = list(dict.fromkeys([*data["asked"], *(s["key"] for s in chunk["symbols"])]))
            data["equations"].update(explained)
            data.update(schema=SCHEMA, model=model, at=now_iso())
        ws.update("symbols", save)
        sections = {r["id"]: r["section"] for r in chunk["records"]}
        known.extend({**row, "section": sections.get(row["anchor"], "")} for row in rows)
        found += len(rows)
        if on_progress:
            on_progress(number, len(chunks))
    return {"symbols": found, "asked": len(symbols), "usage": meter.snapshot(), "model": model}
