"""Check that a sentence a model quotes really stands in the paper.

Spacing, hyphenation, punctuation, markup and citation marks may differ. Words, numbers, signs and comparison
operators may not, so a paraphrase or a changed figure is never reported as found.
"""
from __future__ import annotations

import re
import threading
import unicodedata
from collections import OrderedDict

from ..store import file_version
from .evidence import block_text

FOUND, MISSING, NO_QUOTE, CONFIRMED = "found", "missing", "none", "confirmed"  # confirmed: the reader looked it up
MAX_QUOTE = 300
SHORT = 24        # characters; a shorter quote must also start and end on a word boundary
RELOCATE = 16     # characters; shorter quotes are too common to look for outside the cited block
CACHED_PAPERS = 400  # a matrix reads all its papers on every refresh; only text and answers are kept

_SIGNS = set("<>=≤≥≠≈±+%")
_LINK = re.compile(r"\[([^\]\[]+)\]\([^)\s]*\)")
_TAG = re.compile(r"</?(?:sup|sub|b|i|em|strong|u|br)\s*/?>", re.I)
_CITE = re.compile(r"\[\d+(?:\s*[,;–-]\s*\d+)*\]"  # [12, 13] and [Ravi et al., 2024; Lee, 2023b]
                   r"|[\[(](?:(?:e\.g\.|see|cf\.),?\s*)?[A-Z][^\[\]()]{0,300}?\s(?:19|20)\d{2}[a-z]?(?:\s*;[^\[\]()]{0,300})?[\])]")
_ELLIPSIS = re.compile(r"\[\s*(?:\.{3}|…)\s*\]|\.{3,}|…+")
_NUMBER = re.compile(r"(?<![\w.])-?\d+(?:[.,]\d+)*")


def _plain(text: str, drop_cites: bool = False) -> str:
    text = _TAG.sub("", _LINK.sub(r"\1", str(text or "").replace("‖", "").replace("\u200b", "").replace("\u00ad", "")))
    text = unicodedata.normalize("NFKC", text).replace("−", "-").replace("–", "-")
    return _CITE.sub(" ", text) if drop_cites else text


def _stream(plain: str) -> tuple[str, list[int]]:
    chars, positions = [], []
    for index, char in enumerate(plain):
        if char.isalnum() or char in _SIGNS:
            for folded in char.casefold():
                chars.append(folded)
                positions.append(index)
    return "".join(chars), positions


def _numbers(plain: str) -> list[str]:
    return [re.sub(r",(?=\d{3}(?!\d))", "", n) for n in _NUMBER.findall(plain)]


def _letter(char: str) -> bool:
    return char.isalnum() and ord(char) < 0x2E80  # Chinese and Japanese have no spaces between words


def _cut_number(plain: str, begin: int, end: int, truncated: bool) -> bool:
    """The match starts or stops inside a number, e.g. "28" taken from "28.4" or "5.3" from "-5.3"."""
    if plain[begin].isdigit() and re.search(r"(?:\d[.,]?|(?<!\w)-|(?<!\d)\.)$", plain[max(0, begin - 3):begin]):
        return True
    return not truncated and plain[end - 1].isdigit() and bool(re.match(r"[.,]?\d", plain[end:end + 2]))


def _find(plain: str, stream: tuple[str, list[int]], quote: str, offset: int = 0, truncated: bool = False) -> int | None:
    """Stream position right after the quote, or None."""
    chars, positions = stream
    target, _ = _stream(quote)
    if len(target) < 2:
        return None
    wanted = _numbers(quote)
    at = chars.find(target, offset)
    while at >= 0:
        begin, end = positions[at], positions[at + len(target) - 1] + 1
        inside_word = len(target) < SHORT and (
            (begin > 0 and _letter(plain[begin - 1]) and _letter(plain[begin])) or
            (end < len(plain) and _letter(plain[end]) and _letter(plain[end - 1])))
        # The sign or point in front of the first number belongs to the match
        signed = begin and plain[begin - 1] == "-" and not (begin > 1 and plain[begin - 2].isalnum())  # not the dash of "0.25-0.30"
        head = begin - 1 if signed and quote.lstrip(" \"'“‘(").startswith("-") else begin
        if not inside_word and not (head == begin and _cut_number(plain, begin, end, truncated)) and _numbers(plain[head:end]) == wanted:
            return at + len(target)
        at = chars.find(target, at + 1)
    return None


class Passages:
    """The source text of one paper, block by block."""

    def __init__(self, blocks: list[dict]):
        self.pages: dict[str, object] = {}
        self.texts: dict[str, str] = {}
        for block in blocks or []:
            bid = str(block.get("id") or "").strip() if isinstance(block, dict) else ""
            if bid and block.get("type") != "references":
                self.pages[bid] = block.get("page")
                self.texts[bid] = block_text(block)
        self.order = list(self.texts)
        self._place = {bid: n for n, bid in enumerate(self.order)}
        self._prepared: dict[tuple[str, bool], tuple[str, tuple[str, list[int]]]] = {}
        self._answers: dict[tuple[str, str], tuple[str, str]] = {}

    def _source(self, bid: str, drop_cites: bool):
        key = (bid, drop_cites)
        source = self._prepared.get(key)
        if source is None:
            plain = _plain(self.texts[bid], drop_cites)
            source = self._prepared[key] = (plain, _stream(plain))
        return source

    def _joined(self, pair: list[str], drop_cites: bool):
        plain = _plain(" ".join(self.texts[b] for b in pair), drop_cites)
        return plain, _stream(plain)

    @staticmethod
    def _in(source, quote: str, truncated: bool) -> bool:
        plain, stream = source
        if _find(plain, stream, quote, truncated=truncated) is not None:
            return True
        parts = [p for p in _ELLIPSIS.split(quote) if p.strip()]
        if len(parts) < 2:
            return False
        offset = 0
        for n, part in enumerate(parts):  # every piece of a shortened quote, in the original order
            offset = _find(plain, stream, part, offset, truncated and n == len(parts) - 1)
            if offset is None:
                return False
        return True

    def _holds(self, bid: str, quote: str, truncated: bool) -> bool:
        return self._matches(self._source(bid, False), lambda: self._source(bid, True), quote, truncated)

    def _matches(self, source, without_cites, quote: str, truncated: bool) -> bool:
        if self._in(source, quote, truncated):
            return True
        # A model often leaves citation marks out; those it does give must be in the passage
        given = ["".join(c.split()) for c in _CITE.findall(quote)]
        if given and not all(c in "".join(source[0].split()) for c in given):
            return False
        return self._in(without_cites(), _CITE.sub(" ", quote), truncated)

    def resolve(self, bid: str, quote: str) -> tuple[str, str]:
        """(block id, FOUND / MISSING / NO_QUOTE); the block changes when the quote stands in another one."""
        bid, raw = str(bid or "").strip(), str(quote or "").strip()
        key = (bid, raw)
        if key not in self._answers:
            self._answers[key] = self._resolve(bid, raw)
        return self._answers[key]

    def _resolve(self, bid: str, raw: str) -> tuple[str, str]:
        quote = _plain(raw).strip()
        size = len(_stream(quote)[0])
        if not size:
            return bid, NO_QUOTE
        truncated = len(raw) >= MAX_QUOTE
        if bid in self.texts and self._holds(bid, quote, truncated):
            return bid, FOUND
        if size >= RELOCATE:
            near = self._place.get(bid, 0)
            for other in sorted(self.order, key=lambda b: abs(self._place[b] - near)):
                if other != bid and self._holds(other, quote, truncated):
                    return other, FOUND
        if bid in self.texts:  # a paragraph that runs on after a page break is stored as two blocks
            at = self._place[bid]
            for pair in (self.order[at:at + 2], self.order[at - 1:at + 1] if at else []):
                if len(pair) == 2 and self._matches(self._joined(pair, False), lambda: self._joined(pair, True), quote, truncated):
                    return bid, FOUND
        return bid, MISSING

    def check(self, evidence) -> list[dict]:
        """Copies of the evidence items with "check" set and the block and page they were really found on."""
        out = []
        for item in evidence if isinstance(evidence, list) else []:
            if not isinstance(item, dict):
                continue
            bid, state = self.resolve(item.get("block_id"), item.get("quote"))
            if state != FOUND and item.get("confirmed") is True:
                state = CONFIRMED
            page = self.pages.get(bid)
            out.append({**item, "block_id": bid, "page": page if page is not None else item.get("page"), "check": state})
        self._prepared = {}  # large, and the answers are remembered
        return out


_cache: OrderedDict[str, tuple[str, Passages]] = OrderedDict()
_lock = threading.Lock()


def passages(ws) -> Passages:
    """Passages of a paper in the library, kept until its text changes."""
    path = ws.root / "paper.json"
    version, key = file_version(path), str(path)
    with _lock:
        held = _cache.get(key)
        if held and held[0] == version:
            _cache.move_to_end(key)
            return held[1]
    made = Passages((ws.load("paper") or {}).get("blocks") or [])
    with _lock:
        _cache[key] = (version, made)
        _cache.move_to_end(key)
        while len(_cache) > CACHED_PAPERS:
            _cache.popitem(last=False)
    return made
