"""跨頁續文核對：模型對一批頁返回空（整批都是上一頁那段的續文，已經併進上一段），確認屬實才算譯完。

只有原頁文字完整出現在上一段英文的結尾、原頁上又沒有圖形時才接受，不能據此吞掉沒譯的內容。
（思路和測試來自 NGman-s 的 PR #30。）
"""
from __future__ import annotations

import re
import unicodedata
from contextlib import closing

from . import engines, page_furniture, pdfwork
from .i18n import tr
from .paperdata import fill_zh
from .prompts import _is_note
from .store import Workspace

_LIGATURES = str.maketrans({"ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl", "ﬅ": "st", "ﬆ": "st"})
_BREAK = re.compile(
    r"(?<=[^\W\d_])[\u00ad\ufffe](?:[ \t]*\n[ \t]*)?(?=[^\W\d_])"
    r"|(?<=[^\W\d_]{2})-[ \t]*\n[ \t]*(?=[^\W\d_]{2})"
)


def _text(text: str) -> str:
    """只統一空白和 PDF 連字，保留大小寫、詞間邊界、連字級及上下標。"""
    return re.sub(r"\s+", " ", unicodedata.normalize("NFC", text).translate(_LIGATURES)).strip()


def _pattern(text: str) -> str:
    """僅原頁明確的斷詞位置允許有/無連字級，不刪除普通詞中或公式裡的減號。"""
    text = unicodedata.normalize("NFC", text).translate(_LIGATURES).strip()
    return "[-\u00ad\ufffe]?".join(re.escape(_text(part)) for part in _BREAK.split(text))


def _source(ws: Workspace, batch: list[int]) -> str | None:
    """文字吻合不能證明圖形也已處理；只接受可核對的純文字 PDF 頁。"""
    import pypdfium2 as pdfium

    parts = []
    try:
        source = ws.source_pdf
        if not source.exists():
            return None
        with pdfwork.open_pdf(source) as doc:
            for n in batch:
                path = ws.root / "extract" / f"page-{n:03d}.txt"
                if not path.exists():
                    return None
                lines = [line.strip() for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
                with closing(doc[n - 1]) as page, closing(page.get_textpage()) as textpage:
                    if not textpage.count_chars() or any(obj.type != pdfium.raw.FPDF_PAGEOBJ_TEXT for obj in page.get_objects()):
                        return None
                    width, height = page.get_size()
                    footer = _text(textpage.get_text_bounded(0, 0, width, height * 0.08))
                    if lines and lines[-1] == str(n) and footer == str(n):
                        lines.pop()  # 僅忽略原頁底部單獨的頁碼，不把正文數字當頁碼丟掉
                text = "\n".join(lines)
                if not text or not any(c.isalpha() for c in text):
                    return None  # 空白頁、掃描頁、只有頁碼，都沒有可核對的正文
                parts.append(text)
        return "\n".join(parts)
    except (OSError, UnicodeError, pdfium.PdfiumError, IndexError, ValueError):
        return None  # 原頁讀不出就保留失敗狀態，不能僅憑快取文本宣告完成


def covered(ws: Workspace, batch: list[int], read: bool) -> bool:
    """這批（連續的頁、上面還沒有塊）的原文已經完整並在上一段結尾：空輸出算譯完。
    read：只讀原文，上一段有英文就行；否則上一段還得已經有譯文。在合併鎖裡調。"""
    paper = ws.load("paper")
    if not batch or batch != list(range(batch[0], batch[-1] + 1)):
        return False
    if batch[0] - 1 not in paper.get("translation", {}).get("done_pages", []):
        return False
    blocks = paper.get("blocks", [])
    if any(b.get("page") in batch for b in blocks):
        return False  # 重譯空輸出不能刪掉這些頁上已有的塊
    # 腳註不算上一段（和 prompts._context 一致：模型常把腳註排在頁的最後一塊）
    prev = next((b for b in reversed(blocks) if (b.get("page") or 0) < batch[0] and not _is_note(b)), None)
    if not prev or prev.get("type") != "para" or not prev.get("en") or (not read and not (prev.get("zh") or "").strip()):
        return False
    text = _source(ws, batch)
    return text is not None and re.search(_pattern(text) + r"\Z", _text(prev["en"])) is not None


class WaitPrev(Exception):
    """這幾頁模型沒給新內容，可能整頁都是上一頁那段的續文，但上一頁還在別的段裡譯，現在核對不了：
    先放著，全部譯完再核對（settle）。核對通過就調 finish 把這幾頁記為完成。"""

    def __init__(self, pages: list[int], read: bool, finish):
        super().__init__(pages)
        self.pages, self.read, self.finish = pages, read, finish


def _runs(pages: list[int]) -> list[list[int]]:
    """把頁碼切成幾段連續的。"""
    out: list[list[int]] = []
    for n in pages:
        if out and out[-1][-1] == n - 1:
            out[-1].append(n)
        else:
            out.append([n])
    return out


def _saved_reference_pages(ws: Workspace, empty: list[int]) -> set[int]:
    """只讀原文時整批條目記在批首頁，後續頁可能既沒有塊，也沒有自己的條目頁碼。"""
    if not empty:
        return set()
    paper = ws.load("paper")
    refs = [r for r in paper.get("references", []) if isinstance(r, dict) and r.get("text")]
    if not refs:
        return set()
    progress = paper.get("translation", {})
    done = set(progress.get("done_pages", []))
    candidates = set(empty) & done & set(progress.get("en_pages", []))
    blocks = [b for b in paper.get("blocks", []) if b.get("page") and not _is_note(b)]
    source, _ = page_furniture.source_reader(ws.root / "extract")

    def letters(text):
        # 條目編號可能只儲存在 id 裡，PDF 的斷詞、連字和標點也可能不同。
        return "".join(c for c in _text(text).casefold() if c.isalpha())

    saved = letters(" ".join(r["text"] for r in refs))
    covered_pages = set()
    for n in candidates:
        prev = next((b for b in reversed(blocks) if b["page"] < n), None)
        if n - 1 not in done or not prev or prev["type"] != "references":
            continue
        lines = [letters(line) for line in source(n).splitlines()]
        if any(lines) and all(line in saved for line in lines):
            covered_pages.add(n)
        elif not lines and not (ws.root / "extract" / f"page-{n:03d}.txt").exists():
            # 缺少擷取快取的舊庫只認緊鄰標題、且同批確實存有條目的續頁。
            if prev["page"] == n - 1 and any(r.get("page") == n - 1 for r in refs):
                covered_pages.add(n)
    return covered_pages


def fill_empty(ws: Workspace, empty: list[int], wait: bool) -> None:
    """補譯文時沒有塊的頁：上一段已經有譯文、續文核對得上，就移出 en_pages；
    核對不上拋錯，wait（上一頁還在別的段裡譯）時拋 WaitPrev 等全部譯完再核對。在合併鎖裡調。"""
    references = _saved_reference_pages(ws, empty)
    remaining = [n for n in empty if n not in references]
    left = [n for run in _runs(remaining) if not covered(ws, run, read=False) for n in run]
    done = [n for n in empty if n not in left]
    if done:
        fill_zh(ws, {}, done, set())
    if left and wait:
        raise WaitPrev(left, False, lambda: fill_zh(ws, {}, left, set()))
    if left:
        raise engines.EngineError(tr("模型沒有產生任何譯文。"))


def settle(ws: Workspace, later: WaitPrev, lock, retry=None, note=lambda m: None) -> str:
    """全部譯完後核對先放著的頁：是續文就記完成；核對不上再調 retry 譯一次（相當於失敗重試，挪到了最後）。
    返回失敗原因，成功返回 ""。note 寫翻譯記錄。"""
    with lock:
        if covered(ws, later.pages, later.read):
            later.finish()
            note(tr("整頁是上一段的續文"))
            return ""
    err = tr("模型沒有產生可用的整理內容。") if later.read else tr("模型沒有產生任何譯文。")
    if not retry:
        return err
    note(tr("核對不是上一段的續文，再譯一次"))
    try:
        retry()
        return ""
    except engines.Cancelled:
        raise
    except Exception as e:  # noqa: BLE001
        return (str(e) if isinstance(e, engines.EngineError) else f"{type(e).__name__}: {e}")[:300]
