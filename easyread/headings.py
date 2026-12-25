"""Section numbers and titles.

A heading stores its number apart from its text, but some models repeat the number in the text as well
(num "6", en "6. Conclusion"). Stored data is left alone; everything that shows both goes through here.
The reading page has the same rule in web/js/common/markup.js (PR.headingText).
"""
from __future__ import annotations

import re


def title(num, text) -> str:
    """Heading text without a leading copy of its own number."""
    text, num = str(text or "").strip(), str(num or "").strip().rstrip(".")
    if not num:
        return text
    # "A" and "I" can also start a title ("A Study of …"), so a lone letter needs punctuation after it
    gap = r"[.．、:：)]\s*" if re.fullmatch(r"[A-Za-z]", num) else r"(?:[.．、:：)]\s*|\s+)"  # i18n-ok
    return re.sub(r"^(\**)" + re.escape(num) + gap + r"(?=[^\s\d*.])", r"\1", text, count=1)


def label(block: dict, *keys: str) -> str:
    """Number and title(s) in one line: "6 Conclusion"."""
    num = str(block.get("num") or "").strip()
    return " ".join(x for x in (num, *(title(num, block.get(k)) for k in keys)) if x)
