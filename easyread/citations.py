"""Derive citation links from the library's existing metadata and reference lists.

No graph is persisted: edits, imports and deletions are reflected on the next request.
An ambiguous identifier or title is deliberately left unresolved.
"""
from __future__ import annotations

import hashlib
import re
import unicodedata
from collections import defaultdict
from urllib.parse import quote

from . import headings
from .i18n import tr
from .store import DataReadError

_DOI = re.compile(r"\b10\.\d{4,9}/[^\s\"<>\[\]]+", re.I)
_ARXIV = re.compile(r"(?:arxiv\s*:\s*|arxiv\.org/(?:abs|pdf)/)(\d{4}\.\d{4,5}(?:v\d+)?)", re.I)


def _doi(text):
    identifiers = set()
    for match in _DOI.finditer(str(text or "")):
        doi = match.group().lower().rstrip(".,;:")
        while doi.endswith(")") and doi.count(")") > doi.count("("):
            doi = doi[:-1].rstrip(".,;:")
        identifiers.add(doi)
    return identifiers


def _arxiv(text):
    return {re.sub(r"v\d+$", "", m.group(1).lower()) for m in _ARXIV.finditer(str(text or ""))}


def _paper_url(text):
    urls = set()
    for url in re.findall(r"https?://[^\s<>\"'，。；]+", text, re.I):  # i18n-ok
        url = url.rstrip(".,;:!?")
        for left, right in (("(", ")"), ("[", "]")):
            while url.endswith(right) and url.count(right) > url.count(left):
                url = url[:-1]
        urls.add(url)
    pdfs = {url for url in urls if re.search(r"\.pdf(?:[?#]|$)", url, re.I)}
    choices = pdfs or urls
    return next(iter(choices)) if len(choices) == 1 else None


def _words(text):
    text = unicodedata.normalize("NFKC", str(text or "")).casefold()
    return " ".join(re.findall(r"[^\W_]+", text, re.UNICODE))


def _build_indexes(papers):
    doi_index, arxiv_index = defaultdict(set), defaultdict(set)
    titles = {}
    for p in papers.values():
        for d in _doi(p["doi"]):
            doi_index[d].add(p["id"])
        for a in _arxiv(p["arxiv"]):
            arxiv_index[a].add(p["id"])
        title = _words(p["title_en"])
        if len(title) >= 16 and len(title.split()) >= 3:
            titles[p["id"]] = " " + title + " "
    return doi_index, arxiv_index, titles


def _resolve_reference(papers, doi_index, arxiv_index, titles, ref, source):
    text = str(ref.get("text") or "")
    ref_dois, ref_arxivs = _doi(text), _arxiv(text)

    def compatible(ident):
        other_dois, other_arxivs = _doi(papers[ident]["doi"]), _arxiv(papers[ident]["arxiv"])
        return not ((ref_dois and other_dois and ref_dois.isdisjoint(other_dois)) or
                    (ref_arxivs and other_arxivs and ref_arxivs.isdisjoint(other_arxivs)))

    ids = set()
    for d in ref_dois:
        ids.update(doi_index[d])
    for a in ref_arxivs:
        ids.update(arxiv_index[a])
    ids.discard(source)
    # Never guess if an identifier matches multiple library entries.
    if len(ids) == 1:
        ident = next(iter(ids))
        return ident if compatible(ident) else None
    if ids:
        return None
    normalized = " " + _words(text) + " "
    ids = set()
    for ident, title in titles.items():
        if ident == source or title not in normalized:
            continue
        if compatible(ident):
            ids.add(ident)
    return next(iter(ids)) if len(ids) == 1 else None


def _manual_target(paper, ref, papers, source, targets_by_text):
    manual = paper["citation_links"].get(str(ref.get("id", ""))) or {}
    target = manual.get("target") if manual.get("text") == str(ref.get("text") or "") else None
    previous = targets_by_text.get(ref.get("text"))
    if not target and previous and len(previous) == 1:
        target = next(iter(previous))
    if target not in papers or target == source:
        return None
    return target


def graph_for(lib, pid):
    papers = {}
    incomplete = False
    for ws in lib.all():
        try:
            paper = ws.load("paper") or {}
            item = ws.load("item") or {}
        except (DataReadError, OSError):
            if ws.id == pid:
                raise
            incomplete = True
            continue
        meta = dict(paper.get("meta") or {})
        meta.update({k: v for k, v in (item.get("meta_override") or {}).items() if v or k == "doi"})
        papers[ws.id] = {"id": ws.id, "title": meta.get("title_zh") or meta.get("title_en") or ws.id,
                         "title_en": meta.get("title_en") or "", "doi": meta.get("doi") or "",
                         "arxiv": meta.get("arxiv") or "", "references": paper.get("references") or [],
                         "citation_links": item.get("citation_links") or {}}
    if pid not in papers:
        raise KeyError(pid)
    doi_index, arxiv_index, titles = _build_indexes(papers)

    outward = {}
    inward = defaultdict(list)
    for source, paper in papers.items():
        refs = []
        # A later translation batch can reveal a duplicate printed key and
        # assign new IDs. Preserve a unique manual link to the unchanged text.
        targets_by_text = defaultdict(set)
        for link in paper["citation_links"].values():
            if isinstance(link, dict) and link.get("target") in papers:
                targets_by_text[link.get("text")].add(link["target"])
        for ref in paper["references"]:
            if not isinstance(ref, dict):
                continue
            target = _manual_target(paper, ref, papers, source, targets_by_text)
            if not target:
                target = _resolve_reference(papers, doi_index, arxiv_index, titles, ref, source)
            row = {"id": str(ref.get("id", "")), "text": str(ref.get("text") or ""), "target": target}
            if ref.get("cite_key"):
                row["cite_key"] = ref["cite_key"]
            dois, arxivs = _doi(row["text"]), _arxiv(row["text"])
            row["fingerprint"] = hashlib.sha256(row["text"].encode("utf-8")).hexdigest()
            if len(dois) == 1:
                row["source_url"] = "https://doi.org/" + quote(next(iter(dois)), safe="/")
            elif len(arxivs) == 1:
                row["source_url"] = "https://arxiv.org/abs/" + quote(next(iter(arxivs)), safe="")
            elif (url := _paper_url(row["text"])):
                row["source_url"] = url
            if target:
                row["title"] = papers[target]["title"]
                inward[target].append({"id": source, "title": paper["title"], "ref_id": row["id"]})
            refs.append(row)
        outward[source] = refs
    return {"paper": {"id": pid, "title": papers[pid]["title"]}, "references": outward[pid],
            "cited_by": inward[pid], "incomplete": incomplete}


_CITE_LINK = re.compile(r"\]\(#cite:([^)\s]+)\)")
_CITE_NUM = re.compile(r"\[(\d+(?:\s*[,，–-]\s*\d+)*)\]")  # i18n-ok: citation pattern


def _cited_numbers(inner):
    """Expand '3, 5–7' into {'3', '5', '6', '7'} (ranges capped to stay cheap)."""
    found = set()
    for part in re.split(r"\s*[,，]\s*", inner):  # i18n-ok: citation pattern
        bounds = re.split(r"\s*[–-]\s*", part)
        if len(bounds) == 2 and bounds[0].isdigit() and bounds[1].isdigit():
            lo, hi = int(bounds[0]), int(bounds[1])
            if 0 < hi - lo <= 30:
                found.update(str(n) for n in range(lo, hi + 1))
                continue
        found.update(b for b in bounds if b.isdigit())
    return found


def _excerpt(text, start, end, width=90):
    left, right = max(0, start - width), min(len(text), end + width)
    snippet = text[left:right].replace("\n", " ")
    snippet = re.sub(r"\]\(#[^)]*\)", "]", snippet)
    snippet = re.sub(r"\s+", " ", snippet).strip()
    return ("…" if left else "") + snippet + ("…" if right < len(text) else "")


def _citation_passages(blocks):
    """Map a cite key or printed number to the first passages that cite it."""
    found = defaultdict(list)
    section = ""
    for block in blocks:
        if not isinstance(block, dict):
            continue
        kind = block.get("type") or "paragraph"
        if kind == "references":
            continue
        if kind == "heading":
            section = headings.label(block, "en") or section
            continue
        text = str(block.get("en") or block.get("zh") or "")
        if not text:
            continue
        hits = [(m.group(1).casefold(), m.start(), m.end()) for m in _CITE_LINK.finditer(text)]
        for m in _CITE_NUM.finditer(text):
            hits.extend((n, m.start(), m.end()) for n in _cited_numbers(m.group(1)))
        for key, start, end in hits:
            rows = found[key]
            if len(rows) < 2 and not any(r["block"] == block.get("id") for r in rows):
                rows.append({"block": str(block.get("id") or ""), "page": block.get("page"),
                             "section": section[:120], "excerpt": _excerpt(text, start, end)})
    return found


_parse_cache = {}


def _parse_reference(text):
    from . import citation_resolve
    hit = _parse_cache.get(text)
    if hit is None:
        if len(_parse_cache) > 50000:
            _parse_cache.clear()
        hit = _parse_cache[text] = citation_resolve.parse_citation_text(text)
    return hit


_NOT_TITLE = re.compile(r"(?i)^(?:in\b|proc(?:eedings)?\b|arxiv|doi|https?:|vol\.?\b|pp?\.|pages\b|(?:19|20)\d{2}\b|preprint\b|journal\b|conference\b|advances in\b|ieee\b|acm\b|springer\b|elsevier\b|association for computational linguistics\b)")  # i18n-ok: citation pattern
_AUTHORISH = re.compile(r"(?:\bet al\.?\b|^[A-Z][\w'’-]*,\s*[A-Z](?:\.?-?[A-Z])?$|^(?:[A-Z]\.?\s*)+$|^[A-Z][\w'’-]+$)")


_NAME = re.compile(r"^(?:(?:[A-Z]\.\s*-?\s*)+[A-Z][\w'’-]+|[A-Z][\w'’-]+,?\s+(?:[A-Z]\.\s*)+)(?:\s+et al\.?)?$")

_ACRONYM_FIXES = (
    (re.compile(r"\bqwen2\.5-vl\b", re.I), "Qwen2.5-VL"),
    (re.compile(r"\bqwen2-vl\b", re.I), "Qwen2-VL"),
    (re.compile(r"\bqwen-vl\b", re.I), "Qwen-VL"),
    (re.compile(r"\bblip-2\b", re.I), "BLIP-2"),
    (re.compile(r"\bblip\b", re.I), "BLIP"),
    (re.compile(r"\bgpt-4v\b", re.I), "GPT-4V"),
    (re.compile(r"\bgpt-4o\b", re.I), "GPT-4o"),
    (re.compile(r"\bgpt-4\b", re.I), "GPT-4"),
    (re.compile(r"\bgpt-3\.5\b", re.I), "GPT-3.5"),
    (re.compile(r"\bgpt-3\b", re.I), "GPT-3"),
    (re.compile(r"\binternvl\b", re.I), "InternVL"),
    (re.compile(r"\binstructblip\b", re.I), "InstructBLIP"),
    (re.compile(r"\bsharegpt4v\b", re.I), "ShareGPT4V"),
    (re.compile(r"\bcogvlm\b", re.I), "CogVLM"),
    (re.compile(r"\bllava-onevision\b", re.I), "LLaVA-OneVision"),
    (re.compile(r"\bscannet\b", re.I), "ScanNet"),
    (re.compile(r"\bpalm-e\b", re.I), "PaLM-E"),
    (re.compile(r"\bpalm\b", re.I), "PaLM"),
    (re.compile(r"\bllava\b", re.I), "LLaVA"),
    (re.compile(r"\bvlms\b", re.I), "VLMs"),
    (re.compile(r"\bvlm\b", re.I), "VLM"),
    (re.compile(r"\bllms\b", re.I), "LLMs"),
    (re.compile(r"\bllm\b", re.I), "LLM"),
    (re.compile(r"\bmllms\b", re.I), "MLLMs"),
    (re.compile(r"\bmllm\b", re.I), "MLLM"),
    (re.compile(r"\bcoco\b", re.I), "COCO"),
    (re.compile(r"\bvqa\b", re.I), "VQA"),
    (re.compile(r"\bclip\b", re.I), "CLIP"),
    (re.compile(r"\bvit\b", re.I), "ViT"),
    (re.compile(r"\bnerf\b", re.I), "NeRF"),
)


def _normalize_bib_text(raw):
    text = str(raw or "")
    text = re.sub(r"(?<=[A-Za-z])\x02(?=[A-Za-z])", "", text)
    cleaned = re.sub(r"[\x00-\x1f]+", " ", text)
    cleaned = re.sub(r"^\s*(?:\[\d+\]|\d+[.)])\s*", "", " ".join(cleaned.split()))
    return re.sub(r"(\d)\.\s+(\d)", r"\1.\2", cleaned)


def _is_author_like_title(text):
    s = str(text or "").strip(" .,;:\"'“”")
    if not s:
        return True
    if ":" not in s and re.search(r"\bet\s+al\.?$", s, re.I):
        return True
    if ":" in s:
        return False
    parts = [p.strip() for p in re.split(r"\s*,\s*(?:and\s+)?|\s+and\s+|\s*&\s*", s) if p.strip()]
    if len(parts) >= 3:
        title_stop = re.compile(r"\b(?:the|for|with|from|into|using|towards|learning|models?|vision|language|survey|report|benchmark)\b", re.I)
        if not any(title_stop.search(p) for p in parts) and sum(1 <= len(p.split()) <= 3 for p in parts) >= len(parts) - 1:
            return True
    if parts and any(re.search(r"\b[A-Z]\.", p) for p in parts) and all(_NAME.match(p) for p in parts):
        return True
    return False


def _is_venue_like_title(text):
    s = re.sub(r"[*_]+", "", str(text or "")).strip(" .,;:\"'“”()")
    return bool(s and _NOT_TITLE.match(s))


def _clean_title(title):
    s = _normalize_bib_text(title)
    s = _ARXIV.sub("", _DOI.sub("", re.sub(r"https?://\S+", "", s)))
    s = re.sub(r"[*_]+", "", s)
    s = re.sub(r"(?i)\b(?:arxiv|doi)\s*[:：]?\s*$", "", s.strip(" .,;:\"'()[]"))  # i18n-ok: citation identifier
    # Remove redundant trailing publication year (e.g. ", 2024" or "(2024)")
    s = re.sub(r"(?:\s*[,;]\s*|\s*\(\s*)(?:19|20)\d{2}[a-z]?\s*\)?\s*$", "", s)
    s = s.strip(" .,;:\"'()[]")
    for pattern, repl in _ACRONYM_FIXES:
        s = pattern.sub(repl, s)
    return s


def _clean_venue(venue):
    v = _DOI.sub("", _ARXIV.sub("", re.sub(r"https?://\S+", "", str(venue or ""))))
    v = re.sub(r"[*_]+", "", v)
    v = re.sub(r"(?i)\b(?:doi|arxiv)\s*[:：]?", "", v)  # i18n-ok
    v = re.sub(r"(?i)\bpreprint\b", "", v)
    v = re.sub(r"\(?\b(?:19|20)\d{2}[a-z]?\b\)?", "", v)
    v = re.sub(r"(?i)\b(?:pages\b\s*(?:[\d–\-]+(?:\s*,\s*[\d–\-]+)*)?|pp?\.\s*(?:[\d–\-]+(?:\s*,\s*[\d–\-]+)*)?)", "", v)
    v = re.sub(r"\b\d+\s*[–-]\s*\d+\b", "", v)
    v = re.sub(r"(?i)\bCoRR\s*,\s*abs/[\d.]+", "", v)
    v = re.sub(r"(?i)[,\s]*\bURL\b(?:\s*\[)?\s*$", "", v)
    # Strip trailing hyperref backref page fragments (e.g. ", . 2", ", . 2, 3")
    prev = None
    while prev != v:
        prev = v
        v = re.sub(r"(?:[.,;]\s*)+\d+(?:\s*,\s*\d+)*\s*$", "", v)
        v = re.sub(r"[.,;]+\s*[.,;]+", ",", v)
        v = v.strip(" .,;:\"'“”()-–")
    v = re.sub(r"^(?:In|in)\s+", "", v)
    v = re.sub(r",\s*,+", ",", v)
    v = re.sub(r"\s*,\s*", ", ", v)
    v = re.sub(r"\s+", " ", v).strip(" .,;:\"'“”()-–")
    return v[:120]


def _guess_title(raw):
    """Pick the title out of an 'Authors. Title. Venue, Year.' bibliography entry."""
    text = _normalize_bib_text(raw)
    quoted = re.search(r"[\"“]([^\"”]{12,240})[\"”]", text)
    if quoted:
        return _clean_title(quoted.group(1))
    for segment in re.split(r"(?<!\b[A-Z])\.\s+|\?\s+", text):
        segment = re.sub(r"[*_]+", "", segment).strip(" .,;:")
        words = _words(segment).split()
        if len(words) < 3 or _NOT_TITLE.match(segment) or _AUTHORISH.search(segment) or _is_author_like_title(segment):
            continue
        cleaned = _clean_title(segment)
        if len(_words(cleaned).split()) >= 3:
            return cleaned[:240]
    return ""


def _venue_and_authors(raw, title):
    """Split the bibliography text around the parsed title into author and venue hints."""
    text = _normalize_bib_text(raw)
    if not title:
        return "", ""
    if title in text:
        before, _, after = text.partition(title)
    else:
        stripped_title = _clean_title(title)
        m = re.search(re.escape(stripped_title), text, re.I) if stripped_title else None
        if not m:
            return "", ""
        before, after = text[:m.start()], text[m.end():]
    authors = re.sub(r"\(?\b(?:19|20)\d{2}[a-z]?\b\)?", "", before).strip(" .,;:\"'“”")
    return authors[:160], _clean_venue(after)


def co_citation_hubs(lib, scope_ids=None):
    """Bibliography entries that are not in the library, grouped across citing papers.

    Every library paper is used to decide whether an entry is already in the
    library; only papers in scope_ids (all papers when None) count as citers.
    """
    papers = {}
    blocks = {}
    incomplete = False
    for ws in lib.all():
        try:
            paper = ws.load("paper") or {}
            item = ws.load("item") or {}
        except (DataReadError, OSError):
            incomplete = True
            continue
        meta = dict(paper.get("meta") or {})
        meta.update({k: v for k, v in (item.get("meta_override") or {}).items() if v or k == "doi"})
        papers[ws.id] = {
            "id": ws.id,
            "title": meta.get("title_zh") or meta.get("title_en") or ws.id,
            "title_en": meta.get("title_en") or "",
            "doi": meta.get("doi") or "",
            "arxiv": meta.get("arxiv") or "",
            "references": paper.get("references") or [],
            "citation_links": item.get("citation_links") or {},
        }
        blocks[ws.id] = paper.get("blocks") or []

    doi_index, arxiv_index, titles = _build_indexes(papers)
    lib_title_norms = {v.strip() for v in titles.values() if v and v.strip()}
    scope = set(papers) if scope_ids is None else {pid for pid in scope_ids if pid in papers}
    hub_buckets = {}
    hub_alias_map = {}

    for source in [pid for pid in papers if pid in scope]:
        paper = papers[source]
        passages = None
        targets_by_text = defaultdict(set)
        for link in paper["citation_links"].values():
            if isinstance(link, dict) and link.get("target") in papers:
                targets_by_text[link.get("text")].add(link["target"])
        for ref in paper["references"]:
            if not isinstance(ref, dict):
                continue
            target = _manual_target(paper, ref, papers, source, targets_by_text)
            if not target:
                target = _resolve_reference(papers, doi_index, arxiv_index, titles, ref, source)
            if target:
                continue
            raw_text = str(ref.get("text") or "").strip()
            if len(raw_text) < 12:
                continue
            parsed = _parse_reference(raw_text)
            dois, arxivs = _doi(raw_text), _arxiv(raw_text)
            doi = parsed.get("doi") or (next(iter(dois)) if len(dois) == 1 else "")
            arxiv = parsed.get("arxiv") or (next(iter(arxivs)) if len(arxivs) == 1 else "")
            arxiv_norm = re.sub(r"v\d+$", "", arxiv.lower()) if arxiv else ""
            parsed_title = _clean_title(parsed.get("title") or "")
            if (len(_words(parsed_title).split()) < 3 or len(parsed_title) > 0.8 * len(raw_text)
                    or _is_author_like_title(parsed_title) or _is_venue_like_title(parsed_title)):
                guessed = _guess_title(raw_text)
                if guessed:
                    parsed_title = _clean_title(guessed)
            title_norm = _words(parsed_title)
            if title_norm and title_norm in lib_title_norms:
                continue

            aliases = []
            if doi:
                aliases.append("doi:" + doi.lower())
            if arxiv_norm:
                aliases.append("arxiv:" + arxiv_norm)
            if len(title_norm) >= 14 and len(title_norm.split()) >= 3:
                aliases.append("title:" + title_norm)
            if not aliases:
                continue

            hub_key = next((hub_alias_map[a] for a in aliases if a in hub_alias_map), aliases[0])
            bucket = hub_buckets.get(hub_key)
            authors, venue = _venue_and_authors(raw_text, parsed_title)
            if not authors and parsed.get("first_author") and _is_author_like_title(parsed_title):
                guessed = _guess_title(raw_text)
                if guessed and not _is_author_like_title(guessed):
                    parsed_title = _clean_title(guessed)
                    authors, venue = _venue_and_authors(raw_text, parsed_title)
            year_val = str(parsed.get("year") or "").strip()
            if not bucket:
                bucket = hub_buckets[hub_key] = {
                    "id": "hub:" + hashlib.sha1(hub_key.encode("utf-8")).hexdigest()[:12],
                    "title": parsed_title or _clean_title(raw_text[:140]),
                    "year": year_val,
                    "first_author": parsed.get("first_author") or "",
                    "authors": authors, "venue": venue,
                    "doi": doi, "arxiv": arxiv_norm,
                    "url": parsed.get("url") or (
                        f"https://doi.org/{quote(doi, safe='/')}" if doi else (
                            f"https://arxiv.org/abs/{quote(arxiv_norm, safe='')}" if arxiv_norm else "")),
                    "citation_text": raw_text[:1800],
                    "aliases": set(),
                    "cited_by": {},
                }
            else:
                for field, value in (("doi", doi), ("arxiv", arxiv_norm), ("year", year_val),
                                     ("url", parsed.get("url")), ("authors", authors), ("venue", venue)):
                    if not bucket[field] and value:
                        bucket[field] = value
                if arxiv_norm and len(arxiv_norm) >= 4 and arxiv_norm[:2].isdigit():
                    arxiv_year = "20" + arxiv_norm[:2]
                    if year_val == arxiv_year and bucket["year"] != arxiv_year:
                        bucket["year"] = arxiv_year
                if len(parsed_title) > len(bucket["title"]) and len(parsed_title) <= 240 and not _is_author_like_title(parsed_title):
                    bucket["title"] = parsed_title
            for alias in aliases:
                hub_alias_map[alias] = hub_key
            bucket["aliases"].update(aliases)
            if source not in bucket["cited_by"]:
                if passages is None:
                    passages = _citation_passages(blocks[source])
                ref_id = str(ref.get("id", ""))
                cite_key = str(ref.get("cite_key") or "")
                where = passages.get(cite_key.casefold()) or passages.get(ref_id.casefold()) or passages.get(ref_id) or []
                bucket["cited_by"][source] = {
                    "id": source, "title": paper["title"], "ref_id": ref_id,
                    "ref_label": cite_key or ref_id,
                    "fingerprint": hashlib.sha256(str(ref.get("text") or "").encode("utf-8")).hexdigest(),
                    "passages": where,
                }

    hubs = []
    for bucket in hub_buckets.values():
        year_match = re.search(r"\b(19|20)\d{2}\b", str(bucket["year"] or ""))
        hubs.append({**bucket, "aliases": sorted(bucket["aliases"]),
                     "year_num": int(year_match.group()) if year_match else None,
                     "co_citation_count": len(bucket["cited_by"]),
                     "cited_by": list(bucket["cited_by"].values())})
    return {"hubs": hubs, "scope_count": len(scope), "incomplete": incomplete}


def link_reference(lib, ws, ref_id, expected_hash, target):
    """Record the reader's choice, tied to the specific bibliography text."""
    if target == ws.id or not lib.ws(target):
        raise ValueError(tr("目標論文不在文獻庫中"))

    # Translation can replace the reference list while a download is in flight.
    # The item and paper share the workspace write lock used by paper updates.
    def apply(item):
        refs = (ws.load("paper") or {}).get("references") or []
        matches = [r for r in refs if isinstance(r, dict) and str(r.get("id", "")) == ref_id]
        text = str(matches[0].get("text") or "") if len(matches) == 1 else ""
        if len(matches) != 1 or hashlib.sha256(text.encode("utf-8")).hexdigest() != expected_hash:
            raise ValueError(tr("參考文獻已變化，請重新選擇條目"))
        item.setdefault("citation_links", {})[ref_id] = {"text": text, "target": target}
    ws.update("item", apply)
    return {"ok": True, "target": target}
