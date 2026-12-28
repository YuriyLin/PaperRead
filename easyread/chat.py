"""閱讀頁右側的「問 AI」：提示詞和流式輸出（回答一個字一個字流出來）。

- 用哪個模型：chat_models.py（設定裡的一張短名單）。
- 對話記錄：chat_store.py（每篇論文可以有多個對話）。
- 上下文：論文標題、摘要、讀者指著的段落和前後幾段、讀者引用的幾處原文、術語表。
  讀者的標記（按顏色分好的劃線、筆記、問題）只在問題提到「標紅的」「劃線」「筆記」時才帶上，
  提到具體顏色就只帶那種顏色，所以可以問「我標紅的那些公式之間有什麼聯絡」。
  Claude Code 還能自己 Read paper.json、reader.json 看全文和全部標記。
"""
from __future__ import annotations

import base64
import io
import json
import re
import threading
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

from . import answer_styles, engines, netcheck, openai_api, usage
from . import langs
from .i18n import tr
from .log import log
from .prompts import _block_text
from .store import Workspace

HISTORY = 12  # 帶上最近幾輪對話
COLOR_NAMES = {"yellow": "黃", "green": "綠", "blue": "藍", "pink": "紅"}  # i18n-ok
MARKS_BUDGET = 9000  # 標記部分最多帶多少字
PAPER_BUDGET = 30000  # 簡明／精讀問答帶上正文，長論文各段取節選，保留後面的結果和結論


# ---------- 提示詞 ----------
def _context(ws: Workspace, anchor: str | None, quote: str, refs: list[dict] | None = None) -> str:
    paper = ws.load("paper")
    meta = paper.get("meta", {})
    blocks = paper.get("blocks", [])
    lines = [f"論文：《{meta.get('title_zh') or ''}》{meta.get('title_en') or ''}，{meta.get('authors', '')[:200]}。"]  # i18n-ok
    abstract = "\n".join(
        _block_text(b) for b in blocks if b.get("role") == "abstract" and b.get("type") != "heading"
    ).strip()
    if abstract:
        lines.append("摘要：" + abstract[:1500])  # i18n-ok
    idx = next((i for i, b in enumerate(blocks) if b.get("id") == anchor), None)
    if idx is not None:
        h = next((b for b in reversed(blocks[:idx + 1]) if b.get("type") == "heading"), None)
        if h:
            lines.append(f"讀者正在閱讀的章節：{h.get('num', '')} {h.get('zh') or h.get('en', '')}")  # i18n-ok
        near = blocks[max(0, idx - 3): idx + 3]
        lines.append("附近的段落（有譯文用譯文，沒有譯文則使用原文）：\n" + "\n\n".join(f"[{b['id']}] {_block_text(b)}" for b in near))  # i18n-ok
        focus = blocks[idx]
        lines.append(f"讀者指向的段落 [{focus['id']}]：\n譯文：{_block_text(focus)}\n原文：{focus.get('en') or focus.get('caption_en') or focus.get('tex', '')}")  # i18n-ok
    if quote:
        lines.append(f"讀者選取的原話：「{quote}」")  # i18n-ok
    extra = [r for r in (refs or []) if r.get("anchor") != anchor or (r.get("quote") or "") != quote]
    if extra:
        by_id = {b.get("id"): b for b in blocks}
        parts = []
        for r in extra[:12]:
            b = by_id.get(r.get("anchor")) or {}
            q = (r.get("quote") or "").strip()
            parts.append(f"[{r.get('anchor')}] " + (f"讀者選取：「{q[:800]}」\n  所在段落：" if q else "") + _block_text(b)[:1200])  # i18n-ok
        lines.append("讀者引用了這幾處（問題可能是在問它們之間的關係）：\n" + "\n".join(parts))  # i18n-ok
    gl = paper.get("glossary", [])
    if gl:
        lines.append("術語表：" + "；".join(f"{g['en']} = {g['zh']}" for g in gl[:80]))  # i18n-ok
    return "\n\n".join(lines)


def _paper_context(ws: Workspace) -> str:
    """跨段或全文問題也能讀到後面的結果；明確標出未提供的內容。"""
    paper = ws.load("paper")
    blocks = paper.get("blocks", [])
    parts = []
    for b in blocks:
        text = b.get("en") or b.get("caption_en") or _block_text(b)
        if b.get("type") == "list":
            text = "\n".join("- " + (it.get("en") or it.get("zh", "")) for it in b.get("items", []))
        elif b.get("type") == "table":
            rows = b.get("head", []) + b.get("rows", [])
            text += "\n" + "\n".join(" | ".join(str(cell) for cell in row) for row in rows)
        if text:
            page = f"第 {b['page']} 頁" if b.get("page") else ""  # i18n-ok
            parts.append(f"[{b.get('id', '')}] {page}\n{text}")
    if not parts:
        return "論文正文尚未提供；只能依據摘要、引用和目前段落回答。"  # i18n-ok
    complete = sum(map(len, parts)) + 2 * (len(parts) - 1) <= PAPER_BUDGET
    if not complete:
        limit = max(0, PAPER_BUDGET // len(parts) - 2)
        marker = "\n…（本段節錄）…\n"  # i18n-ok
        clipped = []
        for part in parts:
            if len(part) > limit:
                room = max(0, limit - len(marker))
                head = (room + 1) // 2
                tail = room - head
                part = (part[:head] + marker + (part[-tail:] if tail else "")) if room else part[:limit]
            clipped.append(part)
        parts = clipped
    label = "目前已匯入的正文" if complete else "正文節錄（長文超出上下文預算，各段只保留部分內容）"  # i18n-ok
    total = paper.get("meta", {}).get("page_count")
    done = paper.get("translation", {}).get("done_pages")
    if total and done is not None and len(set(done)) < total:
        label += f"（只完成整理 {len(set(done))} / {total} 頁）"  # i18n-ok
    return label + "；沒有提供的頁面和省略部分不能視為已讀：\n\n" + "\n\n".join(parts)  # i18n-ok


def _marks(ws: Workspace, colors: set[str] | None = None) -> str:
    """讀者的全部標記，按顏色分組；每處帶上所在段落的譯文（含 $TeX$），這樣問「紅色那些公式」也答得上。"""
    paper = ws.load("paper")
    blocks = {b.get("id"): b for b in paper.get("blocks", [])}
    order = {b.get("id"): i for i, b in enumerate(paper.get("blocks", []))}
    notes = [n for n in (ws.load("reader").get("notes") or {}).values() if not n.get("deleted")]
    if not notes:
        return ""
    notes.sort(key=lambda n: order.get(n.get("anchor"), 1e9))
    kinds = {"highlight": "劃線", "note": "筆記", "question": "問題"}  # i18n-ok
    groups: dict[str, list[str]] = {}
    shown: set[str] = set()
    for n in notes:
        color = COLOR_NAMES.get(n.get("color") or "yellow", "黃") if n.get("quote") else "無顏色"  # i18n-ok
        if colors and color not in colors:
            continue
        b = blocks.get(n.get("anchor")) or {}
        line = f"- [{n.get('anchor')}] {kinds.get(n.get('kind'), '筆記')}"  # i18n-ok
        if n.get("quote"):
            line += f"：「{n['quote']}」" + ("（英文原文）" if n.get("side") == "en" else "")  # i18n-ok 發給模型的上下文
        if n.get("body"):
            line += f"；讀者寫道：{n['body'][:300]}"  # i18n-ok
        if b and b.get("id") not in shown:
            shown.add(b["id"])
            line += f"\n  所在段落：{_block_text(b)[:600]}"  # i18n-ok
        groups.setdefault(color, []).append(line)
    parts, used = [], 0
    for color in ["紅", "黃", "綠", "藍", "無顏色"]:  # i18n-ok
        for line in groups.get(color, []):
            if used > MARKS_BUDGET:
                break
            if not parts or not parts[-1].startswith(f"【{color}"):  # i18n-ok 發給模型的上下文
                parts.append(f"【{color}色】" if color != "無顏色" else "【沒有顏色的筆記和問題】")  # i18n-ok
            parts.append(line)
            used += len(line)
    return ("讀者在譯文上做的標記（按顏色分組，讀者說「紅的」「黃色那些」就是指這裡；每處附所在段落譯文，行內公式是 $TeX$）：\n"  # i18n-ok
            + "\n".join(parts) + ("\n（標記太多，只列出一部分；Claude Code 可以 Read reader.json 檢視全部）" if used > MARKS_BUDGET else ""))  # i18n-ok


MARK_WORDS = re.compile(
    r"[标標][红紅黄黃绿綠蓝藍记記了过過的出注]|划线|劃線|划过|劃過|划的|劃的|画线|畫線|高亮|涂|塗|颜色|顏色|"  # i18n-ok
    r"[红紅黄黃绿綠蓝藍][色的]|笔记|筆記|批注|批註|标记|標記|我的问题|我的問題|highlight|"  # i18n-ok
    r"\b(?:destac\w*|destaqu\w*|grif\w*|sublinh\w*|marcaç\w*|marcad\w*|marqu\w*|anotaç\w*|anotei)\b|"
    r"\b(?:minhas?\s+(?:notas?|perguntas?|d[úu]vidas?)|meus?\s+coment[áa]rios?)\b|"
    r"\b(?:(?:em|na|no|de)\s+(?:vermelh[oa]s?|amarel[oa]s?|verdes?|azu(?:l|is)))\b",
    re.I,
)  # i18n-ok


def wants_marks(text: str) -> tuple[bool, set[str] | None]:
    """問題裡提到「標紅的」「劃線」「我的筆記」這類詞，才把讀者的標記帶上；提到具體顏色就只帶那幾種。"""
    if not MARK_WORDS.search(text or ""):
        return False, None
    colors = set()
    color_pairs = {"红": "紅", "紅": "紅", "黄": "黃", "黃": "黃", "绿": "綠", "綠": "綠", "蓝": "藍", "藍": "藍"}  # i18n-ok
    for source, output in color_pairs.items():
        if re.search(source + "[色的]|[标標]" + source, text):  # i18n-ok
            colors.add(output)
    latin_colors = [
        (r"\bvermelh[oa]s?\b|\bred\b", "紅"),  # i18n-ok
        (r"\bamarel[oa]s?\b|\byellow\b", "黃"),  # i18n-ok
        (r"\bverdes?\b|\bgreen\b", "綠"),  # i18n-ok
        (r"\bazu(?:l|is)\b|\bblue\b", "藍"),  # i18n-ok
    ]
    for pattern, output in latin_colors:
        if re.search(pattern, text, re.I):
            colors.add(output)
    has_uncolored = re.search(r"笔记|筆記|问题|問題|批注|批註|\b(?:anotaç\w*|anotei|notas?|perguntas?|d[úu]vidas?|coment[áa]rios?)\b", text, re.I)  # i18n-ok
    return True, (colors | {"無顏色"} if colors and has_uncolored else colors or None)  # i18n-ok


def _marks_summary(ws: Workspace) -> str:
    notes = [n for n in (ws.load("reader").get("notes") or {}).values() if not n.get("deleted")]
    if not notes:
        return ""
    counts: dict[str, int] = {}
    for n in notes:
        k = COLOR_NAMES.get(n.get("color") or "yellow", "黃") + "色" if n.get("quote") else "無顏色筆記"  # i18n-ok
        counts[k] = counts.get(k, 0) + 1
    return "讀者在論文上做過 " + str(len(notes)) + " 處標記（" + "、".join(f"{k} {v}" for k, v in counts.items()) + "），這次問題沒提到，所以沒有附上。"  # i18n-ok


def prompt(ws: Workspace, messages: list[dict], anchor: str | None, quote: str, engine: str, refs: list[dict] | None = None,
           answer_style: str = answer_styles.DEFAULT, context_scope: str = "paper", evidence: str | None = None,
           custom_prompt: str = "") -> str:
    answer_style = answer_styles.parse(answer_style)
    history = messages[-HISTORY:]
    convo = "\n\n".join(("讀者" if m["role"] == "user" else "你") + "：" + m["content"] for m in history[:-1])  # i18n-ok
    ask = history[-1]["content"] if history else ""
    tool = ("需要檢視全文時，使用 Read 工具讀取目前目錄的 paper.json（blocks 裡是譯文和原文）；讀者的全部標記在 reader.json 的 notes 裡。\n"  # i18n-ok
            if engine == "claude"
            else "需要核對原文細節時，可使用唯讀指令（如 rg 或 jq）檢視目前論文目錄的 `paper.json` 與 `extract/page-*.txt`；不可修改檔案或執行其他用途的指令。\n"  # i18n-ok
            if engine == "codex"
            else "")
    meta = ws.load("paper").get("meta") or {}
    if custom_prompt:
        style = "本次按讀者設定的回答要求作答：\n" + custom_prompt + "\n\n"  # i18n-ok
    else:
        style = answer_styles.builtin_prompt(answer_style, meta)
    if evidence is not None:
        focus = _context(ws, anchor, quote, refs) if anchor or refs else ""
        return "\n\n".join(filter(None, (style, evidence, focus, convo, ask)))
    if context_scope not in ("paper", "selection"):
        raise ValueError("Invalid paper context scope")
    want, colors = wants_marks(ask)
    marks = _marks(ws, colors) if want else _marks_summary(ws)
    focused = context_scope == "selection" and (anchor or refs)
    whole = _paper_context(ws) if (not focused and (answer_style in answer_styles.WHOLE_PAPER or custom_prompt)) else ""
    focus_note = "本輪參考引用段落及相鄰內容。其餘正文未附入。只依據已提供或已核對的材料回答。\n" if focused else ""  # i18n-ok
    return ("你正在陪讀者閱讀一篇學術論文，回答他邊讀邊產生的問題。\n" + style  # i18n-ok
            + focus_note
            + "區分「論文裡寫了什麼」和「你的補充解釋」，論文裡沒有的內容不要說成是論文說的。"  # i18n-ok
            "行內公式只使用 $TeX$，行間公式只使用 $$TeX$$。"  # i18n-ok
            r"不要使用 \(\) 或 \[\]，不要把公式放進反引號或程式碼區塊。"  # i18n-ok
            "行間公式的 $$ 必須單獨佔一行。公式內部可以換行，但不要在公式中插入空行；多行推導使用 aligned 環境。"  # i18n-ok
            "保留完整的上下標、括號和單位。提到本文有編號的圖、表、公式、章節、附錄、演算法、程式碼清單時寫成連結，和論文正文一樣：[表 3](#tab:3)、[圖 2](#fig:2)、式 [(5)](#eq:4)、第 [2.1](#sec:2.1) 節、[附錄 C](#sec:C)、[演算法 1](#alg:1)、[程式碼清單 3](#lst:3)；"  # i18n-ok
            "引用文獻也和正文一樣：編號式寫 [13]，作者-年份式寫 [Jimenez 等人（2024）](#cite:Jimenez-2024)，鍵照論文正文裡的寫。"  # i18n-ok
            "其他位置使用「第 4 頁那段」，不要寫 [p4-5] 這類內部編號。只輸出回答本身，不要客套，不要重複問題。\n" + tool + "\n"  # i18n-ok
            + _context(ws, anchor, quote, refs)
            + ("\n\n" + whole if whole else "")
            + ("\n\n" + marks if marks else "")
            + (f"\n\n先前的對話：\n{convo}" if convo else "")  # i18n-ok
            + f"\n\n讀者目前的問題：{ask}")  # i18n-ok


# ---------- 流式輸出 ----------
def receive_images(ws: Workspace, images, ecfg: dict) -> list[str]:
    """Validate clipboard images before persisting PNGs under this paper only."""
    if images is None:
        return []
    if not isinstance(images, list) or len(images) > 4:
        raise ValueError(tr("每次最多貼上 4 張圖片"))
    if images and ecfg.get("engine") != "openai" and engines.image_mode(ecfg) == "text":
        raise ValueError(tr("目前模型未啟用看圖，請選擇支援圖片的模型"))
    from PIL import Image
    prepared, total = [], 0
    for data in images:
        if not isinstance(data, str) or len(data) > 12 * 1024 * 1024:
            raise ValueError(tr("圖片過大，單張最多 8 MB"))
        match = re.fullmatch(r"data:image/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=]+)", data)
        if not match:
            raise ValueError(tr("僅支援 PNG、JPEG 或 WebP 圖片"))
        raw = base64.b64decode(match[1], validate=True)
        total += len(raw)
        if len(raw) > 8 * 1024 * 1024 or total > 20 * 1024 * 1024:
            raise ValueError(tr("單張圖片最多 8 MB，合計最多 20 MB"))
        try:
            with Image.open(io.BytesIO(raw)) as image:
                if image.format not in ("PNG", "JPEG", "WEBP") or image.width * image.height > 16000000:
                    raise ValueError(tr("圖片格式不支援或尺寸過大"))
                image.load()
                out = io.BytesIO()
                image.convert("RGBA" if "A" in image.getbands() else "RGB").save(out, "PNG")
                if out.tell() > 8 * 1024 * 1024 or sum(map(len, prepared)) + out.tell() > 20 * 1024 * 1024:
                    raise ValueError(tr("圖片轉存後過大，請縮小圖片後重新貼上"))
                prepared.append(out.getvalue())
        except (OSError, Image.DecompressionBombError) as error:
            raise ValueError(tr("圖片無法讀取，請重新複製後貼上")) from error
    names = []
    if prepared:
        folder = ws.root / "chat-media"
        folder.mkdir(exist_ok=True)
        if not folder.resolve().is_relative_to(ws.root.resolve()):
            raise ValueError(tr("圖片目錄無效"))
        for raw in prepared:
            name = "chat-media/" + uuid4().hex + ".png"
            with (ws.root / name).open("xb") as file:
                file.write(raw)
            names.append(name)
    return names


def image_paths(ws: Workspace, messages: list[dict]) -> list[Path]:
    paths = []
    for message in messages[-HISTORY:]:
        for name in message.get("images", []) if isinstance(message.get("images", []), list) else []:
            if isinstance(name, str) and re.fullmatch(r"chat-media/[0-9a-f]{32}\.png", name):
                path = (ws.root / name).resolve()
                if path.is_relative_to(ws.root.resolve()) and path.is_file() and path not in paths:
                    paths.append(path)
    return paths[-4:]


def stream(ecfg: dict, text: str, cwd: Path, cancel: threading.Event, on_model=None, meter=None, images: list[Path] | None = None, *, library_scope=False) -> Iterator[str]:
    """on_model(實際模型名)：Claude Code 開頭會報它實際用的模型。meter：傳了就記下這次回答的 token 用量。"""
    e = ecfg.get("engine")
    bad = netcheck.problem(ecfg)
    if bad:
        raise engines.EngineError(bad)
    images = images or []
    if images and e == "openai":
        ecfg["openai"]["vision"] = True  # Explicit attachments enable multimodal payloads for this request only.
    if images and engines.image_mode(ecfg) == "text":
        raise engines.EngineError(tr("目前模型未啟用看圖，請選擇支援圖片的模型"))
    if images and engines.image_mode(ecfg) == "claude":
        text += "\n\n讀者附上的圖片，請用讀圖工具檢視這些本機檔案：\n" + "\n".join(str(path) for path in images)  # i18n-ok
    try:
        if library_scope and e != "openai":
            ecfg.setdefault(e, {})["lean"] = True
            yield engines.run(ecfg, text, cwd, images, cancel, meter)
            return
        if e == "claude":
            yield from _stream_claude(ecfg["claude"], text, cwd, cancel, on_model, meter)
        elif e == "openai":
            yield from openai_api.stream(ecfg["openai"], text, cancel, meter, images=images)
        else:  # codex 沒有逐字輸出，整段給；不拉起使用者的 MCP 和用不到的功能（見 codex_lean）
            yield engines.run(engines.for_translation(ecfg), text, cwd, images, cancel, meter)
    except engines.EngineError as err:
        raise engines.EngineError(netcheck.explain(ecfg, str(err))) from None


def _stream_claude(c: dict, text: str, cwd: Path, cancel, on_model=None, meter=None) -> Iterator[str]:
    """只給 Read 一個工具（--tools Read）：其餘內建工具的定義每問一次都要發，約 2.7 萬 token。
    這版 Claude Code 不認 --tools、還沒輸出任何字時，去掉它再問一次。"""
    exe = engines.claude_path(c)
    if not exe:
        raise engines.EngineError(tr("找不到 Claude Code 指令。請先安裝並登入 Claude Code。"))
    args = [exe, "-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
            "--allowedTools", "Read", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"]
    if c.get("model"):
        args += ["--model", c["model"]]
    if c.get("reasoning_effort"):
        args += ["--effort", c["reasoning_effort"]]
    said = []
    try:
        for piece in _stream_once(args + engines.CLAUDE_LEAN, text, cwd, cancel, on_model, meter):
            said.append(piece)
            yield piece
    except engines.EngineError as e:
        if said or not engines.option_unknown(e):
            raise
        log.warning("Claude Code 不認 --tools，照舊呼叫：%s", str(e)[-300:])
        yield from _stream_once(args, text, cwd, cancel, on_model, meter)


def _stream_once(args: list[str], text: str, cwd: Path, cancel, on_model=None, meter=None) -> Iterator[str]:
    proc = engines._popen(args, cwd)
    proc.stdin.write(text)
    proc.stdin.close()
    done = threading.Event()

    def kill_on_cancel():
        while not done.wait(0.2):
            if cancel.is_set():
                if proc.poll() is None:
                    proc.kill()
                return

    threading.Thread(target=kill_on_cancel, daemon=True).start()
    got = False
    rate = None
    try:
        for line in proc.stdout:
            if cancel.is_set():
                raise engines.Cancelled()
            try:
                ev = json.loads(line)
            except json.JSONDecodeError:
                continue
            if ev.get("type") == "system" and ev.get("subtype") == "init" and ev.get("model") and on_model:
                on_model(ev["model"])
            if ev.get("type") == "stream_event":
                d = (ev.get("event") or {}).get("delta") or {}
                if d.get("type") == "text_delta" and d.get("text"):
                    got = True
                    yield d["text"]
            elif ev.get("type") == "rate_limit_event":
                rate = ev
            elif ev.get("type") == "result":
                if meter is not None:
                    meter.add(**usage.from_claude(ev, rate))
                if ev.get("is_error"):
                    raise engines.EngineError(tr("Claude Code 回報錯誤：{detail}", detail=str(ev.get("result") or ev.get("subtype"))))
                if not got and ev.get("result"):
                    yield ev["result"]
                return
        err = proc.stderr.read()[-400:]
        if not got:
            raise engines.EngineError(err or tr("Claude Code 沒有輸出內容。"))
    finally:
        if proc.poll() is None:
            proc.kill()
        done.set()  # 讓 kill_on_cancel 執行緒退出
