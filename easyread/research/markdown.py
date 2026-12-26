from __future__ import annotations

import re
import uuid
from dataclasses import dataclass
from pathlib import Path


FRONTMATTER = re.compile(r"\A---\r?\n(.*?)\r?\n---\r?\n?", re.S)


@dataclass
class MarkdownNote:
    identity: str
    kind: str
    title: str
    body: str
    path: str
    headings: tuple[str, ...]
    tags: tuple[str, ...]


def metadata(text: str) -> tuple[dict[str, str], str]:
    match = FRONTMATTER.match(text)
    fields = {}
    if not match:
        return fields, text
    for line in match.group(1).splitlines():
        found = re.match(r"^([\w-]+):\s*(.*?)\s*$", line)
        if found:
            fields[found.group(1)] = found.group(2).strip("\"'")
    return fields, text[match.end():]


# Same rules as TOKENS in web/js/common/markup.js: a "$" before a number is only a formula when it closes like one.
MATH = re.compile(
    r"(?<!\\)\$\$.+?(?<!\\)\$\$"
    r"|(?<![\\$])\$(?![\d$])(?:\\.|[^$\\])+\$(?!\$)"
    r"|(?<![\\$])\$\d(?:\\.|[^$\\])*(?<![\s，。；、：（(\u3400-\u9fff])\$(?![\d$])"
    r"|(?<!\\)\\\[.+?\\\]|(?<!\\)\\\(.+?\\\)", re.S)


def split_text(text: str, cap: int) -> list[str]:
    """Overlapping pieces of about cap characters. An edge that falls inside a formula moves out to its end."""
    formulas = [match.span() for match in MATH.finditer(text)]
    step = max(1, cap - min(100, cap // 4))
    pieces, last = [], None
    for offset in range(0, len(text), step):
        start = next((a for a, b in formulas if a < offset < b), offset)
        end = next((b for a, b in formulas if a < offset + cap < b), offset + cap)
        piece = text[start:end].strip()
        if piece and (start, end) != last:
            pieces.append(piece)
        last = (start, end)
    return pieces


def readable(text: str, keep_math: bool = False) -> str:
    """Plain text of a Markdown passage. keep_math leaves formulas untouched, so $x_i$ does not become $xi$."""
    if keep_math:
        formulas: list[str] = []

        def stash(match: re.Match) -> str:
            formulas.append(re.sub(r"\s+", " ", match.group()))
            return f"\ue000{len(formulas) - 1}\ue001"

        plain = readable(MATH.sub(stash, text))
        return re.sub("\ue000(\\d+)\ue001", lambda m: formulas[int(m.group(1))] if int(m.group(1)) < len(formulas) else "", plain)
    _, body = metadata(text)
    body = re.sub(r"```.*?```", " ", body, flags=re.S)
    body = re.sub(r"`([^`]*)`", r"\1", body)
    body = re.sub(r"!?(?:\[([^\]]*)\]\([^)]+\)|\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\])", lambda m: m.group(3) or m.group(1) or m.group(2) or "", body)
    body = re.sub(r"^\s{0,3}(?:>|[-*+] |\d+\. )", "", body, flags=re.M)
    body = re.sub(r"[*_~#]", "", body)
    return re.sub(r"\s+", " ", body).strip()


def _bare_formula(text: str) -> bool:
    """A display equation is indexed as its TeX alone, without dollar signs around it."""
    if "$" in text or not re.search(r"\\[a-zA-Z]+", text) or text.count("{") != text.count("}"):
        return False
    rest = re.sub(r"\\(?:text\w*|mathrm|operatorname\*?|begin|end|tag\*?|label)\s*\{[^{}]*\}|\\[a-zA-Z]+", " ", text)
    return not re.search(r"[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]|[A-Za-z]{3,}\s+[A-Za-z]{3,}", rest)


def snippet(text: str, terms: list[str], limit: int = 640) -> str:
    """The part of a passage around the first matching term, never cut in the middle of a formula."""
    if _bare_formula(text):
        return "$$" + re.sub(r"\s+", " ", text).strip() + "$$"
    body = readable(text, keep_math=True)
    if len(body) <= limit + 60:
        return body
    folded = body.casefold()
    found = next((at for at in (folded.find(term.casefold()) for term in terms if term) if at >= 0), -1)
    start = max(0, found - 240)
    end = min(len(body), start + limit)
    for match in MATH.finditer(body):
        if match.start() < start < match.end():
            start = match.start()
        if match.start() < end < match.end():
            end = match.end()
    return ("…" if start else "") + body[start:end] + ("…" if end < len(body) else "")


def parse_note(path: Path, relative: str, text: str) -> MarkdownNote:
    meta, body = metadata(text)
    title = next((m.group(1).strip() for line in body.splitlines() if (m := re.match(r"^#\s+(.+)$", line))), path.stem)
    headings = tuple(m.group(1).strip() for line in body.splitlines() if (m := re.match(r"^#{1,4}\s+(.+)$", line)))
    identity = meta.get("research_id") or "note-" + __import__("hashlib").sha256(relative.encode()).hexdigest()[:24]
    tags = tuple(m.group(1) for m in re.finditer(r"(?<![\w/])#([\w/-]{2,})", body))
    return MarkdownNote(identity, meta.get("type", "note"), title, body, relative, headings, tags)


def chunks(note: MarkdownNote, text: str, max_chars: int = 1050) -> list[tuple[str, str]]:
    _, body = metadata(text)
    section = "Introduction"
    paragraphs: list[tuple[str, str]] = []
    current: list[str] = []
    current_section = section

    def flush():
        value = "\n".join(current).strip()
        if value:
            paragraphs.append((current_section, value))
        current.clear()

    for line in body.splitlines():
        heading = re.match(r"^#{1,4}\s+(.+)$", line)
        if heading:
            flush()
            section = heading.group(1).strip()
            current_section = section
        elif not line.strip():
            flush()
            current_section = section
        else:
            current.append(line)
    flush()

    output: list[tuple[str, str]] = []
    for heading, paragraph in paragraphs:
        cjk = sum("\u3400" <= char <= "\u9fff" for char in paragraph) / max(1, len(paragraph)) > 0.08
        cap = min(max_chars, 320) if cjk else max_chars
        if len(paragraph) <= cap:
            output.append((heading, paragraph))
            continue
        output.extend((heading, piece) for piece in split_text(paragraph, cap))
    return output


def new_note(kind: str, title: str, body: str, extra: dict | None = None) -> str:
    identity = str(uuid.uuid4())
    safe_title = title.strip() or kind.title()
    lines = ["---", f'research_id: "{identity}"', f'type: "{kind}"', 'schema_version: 1']
    for key, value in (extra or {}).items():
        if key in ("source_papers", "source_evidence") and isinstance(value, list):
            lines.append(f"{key}:")
            lines.extend(f'  - "{str(item).replace(chr(34), chr(92) + chr(34))}"' for item in value)
        elif re.fullmatch(r"[\w-]+", key):
            escaped = str(value).replace('"', '\\"').replace("\n", " ")
            lines.append(f'{key}: "{escaped}"')
    lines.extend(["---", "", f"# {safe_title}", "", body.strip(), ""])
    return "\n".join(lines)
