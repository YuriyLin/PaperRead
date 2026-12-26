"""顯著性星號：0.25***、(0.05)**、*p < .05 裡的 * 不是粗體、斜體記號。

Same rule as PR.significanceStars in web/js/common/markup.js; both are tested with
tests/fixtures/significance_stars.json. The exported page and the EPUB use this one.
"""
from __future__ import annotations

import re
from typing import Callable

_PARTS = re.compile(r"(\n[ \t]*\n|\|)")
_RUNS = re.compile(r"\\[\s\S]|\*+")
_NUMBER = re.compile(r"[\d)）%][})\]]*$")  # i18n-ok
_DECIMAL = re.compile(r"\.\d+\s*%?[)）]?$")  # i18n-ok
_P = re.compile(r"\s*[pP]\s*(?:\\(?:l|g)(?:t|eq?)\b|[<>=≤≥＜＞])")  # i18n-ok
_ITALIC_P = re.compile(r"[pP]\*\s*[<>=≤≥＜＞]")  # i18n-ok
_TIMES = re.compile(r"[A-Za-z0-9_\uE000\x00]")
_TIMES_GROUP = re.compile(r"\((?!\s*[-−–]?\s*[\d.])")
_CLOSING = re.compile(r"[\s，。；、：！？,.;:!?)）\]%…]")  # i18n-ok


class _Run:
    def __init__(self, part: str, m: re.Match, expand: Callable[[str], str]):
        self.at, self.end = m.span()
        self.n = self.end - self.at
        self.prev = part[self.at - 1] if self.at else " "
        self.next = part[self.end] if self.end < len(part) else " "
        self.before = expand(part[max(0, self.at - 120):self.at])
        self.after = expand(part[self.end:self.end + 120])
        self.touches = not self.prev.isspace()


def find(text: str, expand: Callable[[str], str] = lambda s: s) -> list[tuple[int, int]]:
    """[(start, length), ...] of the stars that mark significance.

    expand(text) puts back the formula that a piece of text ends or starts with.
    """
    found: list[tuple[int, int]] = []
    base = 0
    for part in _PARTS.split(text):  # emphasis never crosses a paragraph or a table cell
        runs = [_Run(part, m, expand) for m in _RUNS.finditer(part) if m.group()[0] == "*"]
        open_: list[int] = []
        for i, r in enumerate(runs):
            stars = _significant(runs, i, open_)
            if stars:
                found.append((base + r.at, stars))
        base += len(part)
    return found


def _significant(runs: list[_Run], i: int, open_: list[int]) -> int:
    """How many stars at the start of run i mark significance. Keeps the emphasis still open in open_."""
    r, later = runs[i], runs[i + 1:]
    number = bool(_NUMBER.search(r.before))
    if open_ and r.touches:
        total = sum(open_)
        if r.n == total:
            open_.clear()
            return 0
        if r.n == open_[-1]:
            open_.pop()
            return 0
        if number and 0 < r.n - total <= 3:  # **0.25***** ends the bold too
            open_.clear()
            return r.n - total
    # *p < .05, **p < .01; the p itself may be italic: ***p* < .001
    if not re.match(r"[A-Za-z0-9]", r.prev):
        if r.n <= 3 and _P.match(r.after):
            bold = (later and later[0].n == r.n and not r.next.isspace()
                    and not re.match(r"[\s,，;；、]", later[0].prev)  # i18n-ok
                    and not _P.match(later[0].after) and not (r.n > 1 and _ITALIC_P.match(later[0].after)))
            if not bold:
                return r.n
        if 2 <= r.n <= 4 and _ITALIC_P.match(r.after):
            open_.append(1)
            return r.n - 1
    times = _TIMES.match(r.next) or (r.n == 1 and _TIMES_GROUP.match(r.after))
    if number and r.n <= 3 and not times:
        end = next((x for x in later if x.n == r.n and x.touches), None)
        opens = end is not None and not _CLOSING.match(r.next)
        # "表 3**重點**" starts bold; "0.25**與 0.31**" does not
        if not opens or (re.search(r"\d[)）%]*$", end.before) and _DECIMAL.search(r.before)):  # i18n-ok
            return r.n
    if r.n <= 3 and not r.next.isspace() and any(x.n >= r.n and x.touches for x in later):
        open_.append(r.n)
    return 0


def mask(text: str, stash: Callable[[str], str], expand: Callable[[str], str] = lambda s: s) -> str:
    """Replace those stars with stash("***"), so that the bold and italic rules never see them."""
    if "*" not in text:
        return text
    out, start = [], 0
    for at, n in find(text, expand):
        out += [text[start:at], stash(text[at:at + n])]
        start = at + n
    return "".join(out) + text[start:]
