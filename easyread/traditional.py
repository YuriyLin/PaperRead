"""Traditional translation normalization and reversible migration of legacy Chinese papers."""
from __future__ import annotations

import copy
import re
from functools import lru_cache

from .store import dir_lock, text_hash, write_json_atomic


# OpenCC's s2twp turns Simplified text into Taiwanese wording. It must not see text that is already Traditional:
# it would take 算法 out of 演算法 and make 演演算法, or read 實例 as a mainland term and make 例項. So every text is
# looked at first (_converter), and only a Simplified one goes through convert().

# Mainland terms that s2twp narrows to one programming sense, with the word a paper needs; 演算法 is already done
_TERMS = {"参数": "參數", "像素": "像素", "扩展": "擴展", "演算法": "演算法"}  # i18n-ok: dictionary of terms
_TERM = re.compile("(演算法|参数|像素|扩展(?!名))")  # i18n-ok: dictionary of terms; 扩展名 is 副檔名
# Rare in Big5, so they look Simplified, but Taiwan writes them too (胜肽, 栖息, the surname 涂)
_ALSO_TAIWANESE = frozenset("胜栖涂炖膻蚝瓮")  # i18n-ok: dictionary of characters


@lru_cache(maxsize=None)
def _opencc(name: str):
    from opencc import OpenCC
    return OpenCC(name)


def convert(text):
    """Simplified Chinese → Traditional Chinese with Taiwanese terms. For Simplified text only."""
    if not isinstance(text, str):
        return text
    # split() with one group puts the terms at the odd positions
    return "".join(_TERMS[part] if i % 2 else _opencc("s2twp").convert(part)
                   for i, part in enumerate(_TERM.split(text)))


@lru_cache(maxsize=None)
def _script(char: str) -> int:
    """1: only Simplified text has this character, -1: only Traditional text, 0: both."""
    if not "\u4e00" <= char <= "\u9fff":
        return 0
    if _opencc("s2t").convert(char) != char:
        try:
            common = char.encode("big5")[0] < 0xC9  # 后, 里 and 面 are everyday characters in Taiwan as well
        except UnicodeEncodeError:
            common = False
        return 0 if common or char in _ALSO_TAIWANESE else 1
    return -1 if _opencc("t2s").convert(char) != char else 0


def _count(text: str) -> tuple[int, int]:
    scripts = [_script(char) for char in text]
    return scripts.count(1), scripts.count(-1)


def _convert_strays(text: str) -> str:
    """Traditional text in which the model let a few Simplified characters slip: change those and nothing else."""
    whole = _opencc("s2tw").convert(text)  # knows from the words around it whether 发 is 發 or 髮
    if len(whole) != len(text):
        whole = [_opencc("s2t").convert(char) for char in text]
    return "".join(new if _script(old) == 1 else old for old, new in zip(text, whole))


def _keep(text: str) -> str:
    return text


def _converter(text: str, around: tuple[int, int] = (0, 0)):
    """What `text` needs. When its own characters do not tell (算法), the texts around it decide."""
    simplified, traditional = _count(text)
    if not simplified and not traditional:
        simplified, traditional = around
    if simplified > traditional:
        return convert
    return _convert_strays if simplified else _keep


_ZH_FIELDS = ("zh", "caption_zh", "title_zh", "short_zh")


def normalize(data: dict):
    """Convert authored translation fields only; never touch English, TeX, IDs or source hashes.

    Returns the choice made for a text, `choose(text)(part of it)`, for offsets and quotes kept elsewhere.
    """
    texts = []

    def collect(value):
        if isinstance(value, dict):
            for key, child in value.items():
                if key in _ZH_FIELDS and isinstance(child, str):
                    texts.append(child)
                elif key == "zh" and isinstance(child, dict):
                    texts.extend(v for v in child.values() if isinstance(v, str))
                else:
                    collect(child)
        elif isinstance(value, list):
            for child in value: collect(child)
    collect(data)
    around = _count("".join(texts))

    def choose(text):
        return _converter(text, around)

    def fix(text):
        return choose(text)(text) if isinstance(text, str) else text

    def walk(value):
        if isinstance(value, dict):
            original = value.get("zh")
            for key, child in list(value.items()):
                if key in _ZH_FIELDS and isinstance(child, str):
                    value[key] = fix(child)
                elif key == "zh" and isinstance(child, dict):
                    value[key] = {k: fix(v) for k, v in child.items()}
                else:
                    walk(child)
            if isinstance(original, str) and original != value.get("zh"):
                # Phrase conversion may change UTF-16 sentence offsets. Recompute
                # each existing boundary from the original prefix.
                for pair in value.get("sents", []):
                    prefix = original.encode("utf-16-le")[:pair[1] * 2].decode("utf-16-le")
                    pair[1] = len(choose(original)(prefix).encode("utf-16-le")) // 2
            if value.get("type") == "table":
                for field in ("head", "rows"):
                    value[field] = [[fix(cell) for cell in row] for row in value.get(field, [])]
        elif isinstance(value, list):
            for child in value: walk(child)
    walk(data)
    return choose


def _translations(paper: dict) -> dict:
    result = {}
    for block in paper.get("blocks", []):
        bid = block.get("id", "")
        result[bid] = block.get("zh") or block.get("en") or ""
        result[bid + "#caption"] = block.get("caption_zh") or block.get("caption_en") or ""
        for i, item in enumerate(block.get("items", [])):
            result[f"{bid}#{i}"] = item.get("zh") or item.get("en") or ""
    return result


def migrate(ws) -> bool:
    """Preserve both originals before converting translator text and quote anchors.

    Handwritten note bodies and user translation edits remain byte-for-byte text.
    Existing stale edit bases remain stale; current bases follow the conversion.
    """
    with dir_lock(ws.root):
        paper = ws.load("paper") or {}
        meta = paper.get("meta") or {}
        if meta.get("target") not in (None, "zh") or meta.get("paperread_traditional_v"):
            return False
        if not any(b.get("zh") or b.get("caption_zh") for b in paper.get("blocks", [])):
            return False
        reader = ws.load("reader")
        originals = _translations(paper)
        history = ws.root / "history" / "before-paperread-zh-TW"
        history.mkdir(parents=True, exist_ok=True)
        for name in ("paper", "reader"):
            source = ws.root / f"{name}.json"
            backup = history / source.name
            if source.exists() and not backup.exists():
                backup.write_bytes(source.read_bytes())
        choose = normalize(paper)
        paper.setdefault("meta", {}).update(target="zh-TW", paperread_traditional_v=1)
        converted = _translations(paper)
        for key, edit in reader.get("edits", {}).items():
            if edit.get("base") == text_hash(originals.get(key, "")):
                edit["base"] = text_hash(converted.get(key, ""))
        for note in reader.get("notes", {}).values():
            if note.get("quote") and note.get("side") != "en" and not reader.get("edits", {}).get(note.get("key") or note.get("anchor"), {}).get("zh"):
                block_text = originals.get(note.get("key") or note.get("anchor")) or note["quote"]
                note["quote"] = choose(block_text)(note["quote"])
        write_json_atomic(ws.paper_path, paper)
        write_json_atomic(ws.reader_path, reader)
        return True


# Terms that converting Traditional text broke, and what they were: (broken, right, in the source text, not in it).
# The source text decides, because each broken form is also a real word: a loop is 迴圈, a recurrent network 循環.
_REPAIRS = [(re.compile(broken), right, re.compile(source), re.compile(other) if other else None)
            for broken, right, source, other in (
    ("(?<![推導表扮操重開講飾搬公])演{2,}算法", "演算法", "", ""),  # i18n-ok: dictionary of terms; 推演＋演算法 is right
    ("線上上(?![傳課])", "線上", "", ""),  # i18n-ok: dictionary of terms
    ("例項(?!目)", "實例", "", ""),  # i18n-ok: dictionary of terms
    ("引數(?![據字])", "參數", "param", "argument"),  # i18n-ok: dictionary of terms
    ("擴充套件", "擴展", "scal|expan|exten(?!sion)", r"\bextensions?\b|plug-?in"),  # i18n-ok: dictionary of terms
    ("迴圈", "循環", r"recurren|\bcycl", r"\bloop"),  # i18n-ok: dictionary of terms
    ("區域性", "局部", r"\blocal", "regional"),  # i18n-ok: dictionary of terms
    ("檔案", "文件", r"\bdocument", r"\bfiles?\b|archiv"),  # i18n-ok: dictionary of terms
    ("型別", "類型", r"\btypes?\b", r"data types?|typed"),  # i18n-ok: dictionary of terms
)]
_BROKEN = re.compile("|".join(broken.pattern for broken, *_ in _REPAIRS))


def _fix_terms(zh: str, en: str | None) -> str:
    """Undo what earlier versions did to one translated text. `en` is its source text."""
    en = (en or "").lower()
    for broken, right, source, other in _REPAIRS:
        if source.search(en) and not (other and other.search(en)):
            zh = broken.sub(right, zh)
    return zh


def _fix_block(block: dict, paper_en: str) -> None:
    def fix(holder, field, source):
        old = holder.get(field)
        if not isinstance(old, str):
            return
        en = holder.get(source)
        holder[field] = _fix_terms(old, en)
        if field == "zh" and holder[field] != old:
            for pair in holder.get("sents") or []:  # sentence ends are UTF-16 offsets
                prefix = old.encode("utf-16-le")[:pair[1] * 2].decode("utf-16-le", "ignore")
                pair[1] = len(_fix_terms(prefix, en).encode("utf-16-le")) // 2

    fix(block, "zh", "en")
    fix(block, "caption_zh", "caption_en")
    for item in block.get("items") or []:
        if isinstance(item, dict):
            fix(item, "zh", "en")
    if block.get("type") == "table":  # cells keep no source text, so the whole paper decides
        for field in ("head", "rows"):
            if isinstance(block.get(field), list):
                block[field] = [[_fix_terms(cell, paper_en) if isinstance(cell, str) else cell for cell in row]
                                if isinstance(row, list) else row for row in block[field]]


def repair_terms(ws) -> bool:
    """Correct terms that earlier versions broke in a stored translation by converting Traditional text.

    Quotes of notes and AI marks follow, so they still find their passage. A user's own edit is only
    corrected where it took the wrong word over from the translation. The files are kept in history first.
    """
    if not _BROKEN.search(str(ws.load("paper"))):
        return False
    with dir_lock(ws.root):
        paper = ws.load("paper") or {}
        if (paper.get("meta") or {}).get("target") != "zh-TW":
            return False
        before = copy.deepcopy(paper)
        texts = [b.get(k) for b in paper.get("blocks", []) for k in ("en", "caption_en")]
        paper_en = " ".join(t for t in texts if isinstance(t, str))
        for block in paper.get("blocks", []):
            _fix_block(block, paper_en)
        for term in paper.get("glossary") or []:
            if isinstance(term, dict) and isinstance(term.get("zh"), str):
                term["zh"] = _fix_terms(term["zh"], term.get("en"))
        if paper == before:
            return False
        reader = ws.load("reader")
        reader_before = copy.deepcopy(reader)
        old, new = _translations(before), _translations(paper)
        sources = {}
        for block in paper.get("blocks", []):
            bid = block.get("id", "")
            sources[bid], sources[bid + "#caption"] = block.get("en"), block.get("caption_en")
            for i, item in enumerate(block.get("items") or []):
                sources[f"{bid}#{i}"] = item.get("en") if isinstance(item, dict) else None
        changed = {key for key in new if new[key] != old.get(key)}
        for key, edit in (reader.get("edits") or {}).items():
            if key not in changed:
                continue
            if edit.get("base") == text_hash(old[key]):
                edit["base"] = text_hash(new[key])
            if isinstance(edit.get("zh"), str):
                edit["zh"] = _fix_terms(edit["zh"], sources.get(key))
        for group in ("notes", "ai_annotations"):
            for mark in (reader.get(group) or {}).values():
                key = mark.get("key") or mark.get("anchor")
                if key not in changed:
                    continue
                fields = ("source_quote_zh",) if mark.get("side") == "en" else ("quote", "prefix", "suffix", "source_quote_zh")
                for field in fields:
                    if isinstance(mark.get(field), str):
                        mark[field] = _fix_terms(mark[field], sources.get(key))
                for field in ("source_zh_hash", "source_text_hash"):
                    if mark.get(field) == text_hash(old[key]):
                        mark[field] = text_hash(new[key])
        history = ws.root / "history" / "before-term-repair"
        history.mkdir(parents=True, exist_ok=True)
        for name in ("paper", "reader"):
            source, backup = ws.root / f"{name}.json", history / f"{name}.json"
            if source.exists() and not backup.exists():
                backup.write_bytes(source.read_bytes())
        if reader != reader_before:
            write_json_atomic(ws.reader_path, reader)
        write_json_atomic(ws.paper_path, paper)
        return True
