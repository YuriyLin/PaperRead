"""一批幾頁裡模型漏掉了某一頁：別的頁有內容，這一頁一個塊都沒有，原文卻有正文（#55）。

以前整批只要有塊就整批記“已譯”，漏掉的那頁在文獻庫裡也算譯完，使用者看不出來。
現在逐頁核對：原頁正文在這批任何塊的英文裡都找不到，才算漏了。
跨頁續文（上一頁那段接著寫到這頁）、模型把頁碼標錯的塊，原文都能在別的塊裡找到，不算漏。
舊版本已經誤記成“已譯”的頁，repair_done 在文獻庫列表裡每篇查一次，把它們改回沒譯。
"""
from __future__ import annotations

import json
import re

from .store import Workspace

MIN_LETTERS = 80   # 原頁字母少於這個數（空白頁、只有頁碼或一張圖）不核對
PROBE = 30         # 每個探針取多少個字母


def _letters(text: str) -> str:
    return re.sub(r"[^a-z]", "", text.lower())


def _source(ws: Workspace, n: int) -> str:
    try:
        return (ws.root / "extract" / f"page-{n:03d}.txt").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def _found(page: str, have: str) -> bool:
    """原頁正文取前、中、後三段字母，有一段出現在塊裡就算這頁譯到了（公式、斷詞可能讓個別探針對不上）。"""
    spots = [len(page) // 4, len(page) // 2, len(page) * 3 // 4]
    return any(page[i:i + PROBE] in have for i in spots)


_REF_HEADING = re.compile(r"^\s*(?:references|bibliography)\s*$", re.I | re.M)


def _bibliography(ws: Workspace, n: int) -> bool:
    """這頁有參考文獻條目（References 標題之後、或整頁都是）：只有一個落在頁底的標題不算。"""
    src = _source(ws, n)
    head = _REF_HEADING.search(src)
    return len(_letters(src[head.end():] if head else src)) >= MIN_LETTERS


def missing_continuation(ws: Workspace, batch: list[int], blocks: list[dict]) -> int | None:
    """Catch a cut-off prose paragraph when the next rendered page starts at a later heading."""
    neighbors = {batch[0] - 1, batch[-1] + 1}
    saved = ws.load("paper").get("blocks", [])
    by_page = {}
    for b in saved:
        if b.get("page") in neighbors:
            by_page.setdefault(b["page"], []).append(b)
    for b in blocks:
        if b.get("page") in batch:
            by_page.setdefault(b["page"], []).append(b)

    for n in sorted(by_page):
        if n - 1 not in by_page:
            continue
        last, first = by_page[n - 1][-1], by_page[n][0]
        if last.get("type") != "para" or last.get("role") or first.get("type") != "heading":
            continue
        end = (last.get("en") or "").rstrip()
        # Both the PDF and the reading text stop mid-sentence at this same word.
        if not re.search(r"\b(?:because|although|that|which|whose|whereas|and|or|the)$", end):
            continue
        tail = _letters(end)[-48:]
        if len(tail) < 20 or not _letters(_source(ws, n - 1)).endswith(tail):
            continue
        source = _source(ws, n).lstrip()
        opening = re.match(r"[a-z][a-z']*(?:\s+[A-Za-z]+){5}\b", source)
        heading = _letters(first.get("en") or "")
        if not opening or not heading or heading not in _letters(source[opening.end():]):
            continue
        probe = _letters(opening[0])
        if all(probe not in _letters(str(b)) for b in by_page[n - 1] + by_page[n]):
            return n
    return None


def displaced_heading(ws: Workspace, batch: list[int], blocks: list[dict], *, opening=None) -> int | None:
    """A section ends a page, followed by a prose introduction and two separate items."""
    for n in ([opening] if opening is not None else sorted(set(batch) | {p + 1 for p in batch})):
        if n < 2:
            continue
        previous = _source(ws, n - 1).strip()
        section = re.search(r"(?:^|\n)[IVXLCDM]{1,7}\s+[-–—]\s+([A-Z][^\n]{8,150}(?:\n[^\n]{1,80})?)\Z", previous)
        if not section:
            continue
        paragraphs = re.split(r"\n[ \t]*\n+", _source(ws, n).strip(), maxsplit=3)
        if len(paragraphs) < 3 or not paragraphs[0].rstrip().endswith(":"):
            continue
        opening_parts = [_letters(part) for part in paragraphs[:3]]
        if any(len(part) < 20 for part in opening_parts):
            continue
        if n - 1 in batch:
            title = _letters(section[1])
            preceding = [b for b in blocks if b.get("page") == n - 1]
            if not any(b.get("type") == "heading" and title in _letters(str(b.get("en") or "")) for b in preceding):
                return n - 1
            # A short standalone sentence immediately above the heading is easy
            # to drop with it, e.g. “Let's begin.” in the reported original.
            before = previous[:section.start()].rstrip().splitlines()
            if before and re.fullmatch(r"[A-Z][\w'’ -]{4,70}[.!?]", before[-1]):
                line = _letters(before[-1])
                if not any(b.get("type") == "para" and line in _letters(str(b.get("en") or "")) for b in preceding):
                    return n - 1
        first = next((b for b in blocks if b.get("page") == n), {})
        if first.get("type") == "heading" and "".join(opening_parts) in _letters(first.get("en") or ""):
            return n
    return None


def missing_pages(ws: Workspace, batch: list[int], data: dict) -> list[int]:
    """這批裡漏譯的頁。整批為空另有處理（continuation），這裡只管“有的頁有、有的頁沒有”，
    以及給了參考文獻標題塊、卻一條條目都沒給的參考文獻頁（條目丟了，正文鏈不過去）。"""
    blocks = data.get("blocks") or []
    refs = [b.get("page") or batch[0] for b in blocks if b.get("type") == "references"]
    if refs and not data.get("references"):
        have = _letters(json.dumps(blocks, ensure_ascii=False))
        lost = []
        for n in batch:
            if n < min(refs) or not _bibliography(ws, n):
                continue
            has_heading = bool(_REF_HEADING.search(_source(ws, n)))
            has_body = any(b.get("page") == n and b.get("type") != "references" for b in blocks)
            if not has_heading and has_body and _found(_letters(_source(ws, n)), have):
                continue
            lost.append(n)
        if lost:
            return lost
    if len(batch) < 2 or not blocks:
        return []
    if data.get("references") and not refs:
        return []  # 參考文獻續頁只給 references，沒有塊，也沒法逐頁對
    have = _letters(json.dumps(blocks, ensure_ascii=False))
    out = []
    for n in batch:
        if any(b.get("page") == n for b in blocks) or (refs and n >= min(refs)):
            continue
        page = _letters(_source(ws, n))
        if len(page) >= MIN_LETTERS and not _found(page, have):
            out.append(n)
    return out


def stale_done(ws: Workspace, paper: dict) -> list[int]:
    """記成已譯、卻一個塊都沒有、原文又有正文且在全文哪個塊裡都找不到的頁（舊版本按批記完成留下的）。"""
    blocks = paper.get("blocks") or []
    on = {b.get("page") for b in blocks}
    refs = [b.get("page") or 0 for b in blocks if b.get("type") == "references"]
    have, out = None, []
    for n in sorted((paper.get("translation") or {}).get("done_pages", [])):
        if n in on or (refs and n >= min(refs)):
            continue
        page = _letters(_source(ws, n))
        if len(page) < MIN_LETTERS:
            continue
        if have is None:
            have = _letters(json.dumps(blocks, ensure_ascii=False))
        if not _found(page, have):
            out.append(n)
    return out


def repair_done(ws: Workspace) -> list[int]:
    """每篇只查一次（記 translation.gaps_checked）；新的翻譯已經逐頁核對，不會再留下這種頁。返回改回沒譯的頁。"""
    def apply(paper):
        tr = paper.setdefault("translation", {})
        if tr.get("gaps_checked"):
            return []
        bad = stale_done(ws, paper)
        if bad:
            tr["done_pages"] = [n for n in tr.get("done_pages", []) if n not in bad]
        tr["gaps_checked"] = 1
        return bad
    return ws.update("paper", apply)


class MissingPages(Exception):
    """這批其餘的頁已經並進去了，只有 pages 這幾頁漏了，單獨再譯一次。"""

    def __init__(self, pages: list[int]):
        super().__init__(pages)
        self.pages = pages
