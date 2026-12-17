"""Resolve bibliography strings via direct IDs and multi-engine academic lookup."""
from __future__ import annotations

import re
import unicodedata
import urllib.parse
import xml.etree.ElementTree as ET

from . import http
from .i18n import tr

API_TIMEOUT = 12
UA = "PaperRead/1.5 (https://github.com/YuriyLin/PaperRead)"
OPENALEX_FIELDS = "id,doi,ids,title,publication_year,authorships,primary_location,best_oa_location,open_access,locations"
CROSSREF_SELECT = "DOI,title,author,issued,container-title,URL,link"

_EXPLICIT_ARXIV_RE = re.compile(
    r"(?:arxiv\s*(?:preprint)?\s*[:\s]\s*|arxiv\.org/(?:abs|pdf)/)(\d{4}\.\d{4,5}(?:v\d+)?|[a-z\-]+(?:\.[A-Z]{2})?/\d{7}(?:v\d+)?)",
    re.I,
)
_URL_RE = re.compile(r"https?://[^\s<>\"'，。；]+", re.I)  # i18n-ok
_YEAR_RE = re.compile(r"\b((?:19|20)\d{2})[a-z]?\b")
_QUOTED_RE = re.compile(r'["“]([^"”]{12,320})["”]')
_YEAR_TITLE_RE = re.compile(r"(?:^|[\s.(])(?:19|20)\d{2}[a-z]?(?:\)\.|\)|\.)\s+(.+)")
_TRAILING_VENUE_RE = re.compile(
    r"^(?:In\s+|Proceedings\s+of\b|Proc\.?\s|arXiv\b|IEEE\b|ACM\b|Springer\b|Advances\s+in\b|vol\.|pp\.|pages\b|\d)",
    re.I,
)


def _words_list(text: str) -> list[str]:
    norm = unicodedata.normalize("NFKC", str(text or "")).casefold()
    return re.findall(r"[^\W_]+", norm, re.UNICODE)


def _norm_title(text: str) -> str:
    return " ".join(_words_list(text))


def _clean_doi(raw: str) -> str:
    doi = str(raw or "").strip().rstrip(".,;:")
    while doi.endswith(")") and doi.count(")") > doi.count("("):
        doi = doi[:-1].rstrip(".,;:")
    return doi


def _clean_url(raw: str) -> str:
    url = str(raw or "").strip().rstrip(".,;:!?")
    for left, right in (("(", ")"), ("[", "]")):
        while url.endswith(right) and url.count(right) > url.count(left):
            url = url[:-1]
    return url


def _json_get(url: str) -> dict | None:
    import urllib.request

    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": UA,
            "Accept": "application/json",
            "Accept-Language": "en,zh;q=0.8",
        },
    )
    try:
        with http.urlopen(req, timeout=API_TIMEOUT) as resp:
            data = resp.read(3_000_000)
        import json

        return json.loads(data)
    except Exception:  # noqa: BLE001
        return None


def _text_get(url: str, accept: str = "application/atom+xml,text/xml,*/*") -> bytes | None:
    import urllib.request

    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": accept})
    try:
        with http.urlopen(req, timeout=API_TIMEOUT) as resp:
            return resp.read(2_000_000)
    except Exception:  # noqa: BLE001
        return None


def _extract_first_author(prefix: str) -> str:
    clean = re.sub(r"^\s*(?:\[\d+\]|\d+[.)])\s*", "", prefix or "").strip()
    clean = re.split(r"\bet\s+al\b", clean, maxsplit=1, flags=re.I)[0].strip()
    first_chunk = re.split(r"\s*;\s*|\s+and\s+|\s*,\s*", clean, maxsplit=1)[0].strip()
    words = _words_list(first_chunk)
    words = [w for w in words if len(w) >= 2]
    if not words:
        return ""
    # "Simone Antonelli, Danilo Avola..." -> last word before comma is surname;
    # "Antonelli, Simone" -> single surname before comma.
    return words[-1]


def parse_citation_text(text: str) -> dict:
    """Repair line-wrapped hyphens and extract identifiers, title, author surname, and year."""
    from . import sources

    collapsed = " ".join(str(text or "").split())
    clean = re.sub(r"([A-Za-z])-\s+([A-Za-z])", r"\1-\2", collapsed)
    stripped = re.sub(r"^\s*(?:\[\d+\]|\d+[.)])\s*", "", clean).strip()

    arxiv = ""
    am = _EXPLICIT_ARXIV_RE.search(clean)
    if am:
        arxiv = am.group(1).rstrip(".,;:")

    doi = ""
    dm = sources.DOI_RE.search(clean)
    if dm:
        doi = _clean_doi(dm.group(1))

    urls = [_clean_url(u) for u in _URL_RE.findall(clean)]
    urls = [u for u in urls if u]
    pdf_urls = [u for u in urls if re.search(r"\.pdf(?:[?#]|$)", u, re.I)]
    non_doi_urls = [u for u in urls if "doi.org/" not in u.lower()]
    url = (pdf_urls[0] if pdf_urls else (non_doi_urls[0] if non_doi_urls else (urls[0] if urls else "")))

    masked = _URL_RE.sub(" ", clean)
    masked = _EXPLICIT_ARXIV_RE.sub(" ", masked)
    masked = sources.DOI_RE.sub(" ", masked)
    years = [int(y) for y in _YEAR_RE.findall(masked) if 1950 <= int(y) <= 2035]
    year = str(years[0]) if years else ""

    title = ""
    author_hint_prefix = stripped
    qm = _QUOTED_RE.search(stripped)
    if qm:
        title = qm.group(1).strip().rstrip(".,")
        author_hint_prefix = stripped[: qm.start()]
    else:
        ym = _YEAR_TITLE_RE.search(stripped)
        if ym:
            rest = ym.group(1).strip()
            author_hint_prefix = stripped[: ym.start()]
            parts = re.split(r"(?:\.\s+(?=[A-Z0-9“\"(])|[?!]\s+)", rest, maxsplit=1)
            cand = parts[0].strip().rstrip(".,")
            if len(_words_list(cand)) >= 3 or len(cand) >= 12:
                title = cand

    if not title:
        segments = [seg.strip().rstrip(".,") for seg in re.split(r"\.\s+", stripped) if seg.strip()]
        for seg in segments[1:]:
            if _TRAILING_VENUE_RE.match(seg):
                continue
            if len(_words_list(seg)) >= 3 and len(seg) >= 14:
                title = seg
                break
        if not title and segments:
            # Fallback to longest clean segment that is not purely venue/page numbers
            candidates = [s for s in segments if len(_words_list(s)) >= 3 and not _TRAILING_VENUE_RE.match(s)]
            if candidates:
                title = max(candidates, key=len)

    first_author = _extract_first_author(author_hint_prefix)
    return {
        "clean": clean,
        "arxiv": arxiv,
        "doi": doi,
        "url": url,
        "title": title,
        "year": year,
        "first_author": first_author,
    }


def _crossref_candidate(work: dict) -> dict | None:
    titles = work.get("title") or []
    title = " ".join(str(titles[0] if titles else "").split())
    if not title:
        return None
    authors_list = []
    for a in (work.get("author") or [])[:12]:
        if not isinstance(a, dict):
            continue
        name = " ".join(part for part in (a.get("given") or "", a.get("family") or "") if part).strip()
        if name:
            authors_list.append(name)
    parts = ((work.get("issued") or {}).get("date-parts") or [[]])[0]
    year = str(parts[0]) if parts and parts[0] else ""
    venue_list = work.get("container-title") or []
    venue = str(venue_list[0] if venue_list else "").strip()
    doi = _clean_doi(str(work.get("DOI") or ""))
    pdf_url = ""
    for link in work.get("link") or []:
        if isinstance(link, dict) and "pdf" in str(link.get("content-type") or "").lower() and link.get("URL"):
            pdf_url = str(link["URL"]).strip()
            break
    page_url = str(work.get("URL") or (f"https://doi.org/{doi}" if doi else "")).strip()
    return {
        "title": title,
        "authors": ", ".join(authors_list),
        "year": year,
        "venue": venue,
        "doi": doi,
        "arxiv": "",
        "pdf_url": pdf_url,
        "page_url": page_url,
        "source": "Crossref",
    }


def _search_crossref(raw_text: str) -> list[dict]:
    q = urllib.parse.urlencode({"query.bibliographic": raw_text[:400], "rows": 3, "select": CROSSREF_SELECT})
    data = _json_get(f"https://api.crossref.org/works?{q}")
    items = ((data or {}).get("message") or {}).get("items") or []
    return [c for w in items if isinstance(w, dict) and (c := _crossref_candidate(w))]


def _openalex_candidate(work: dict) -> dict | None:
    from . import sources

    title = " ".join(str(work.get("title") or "").split())
    if not title:
        return None
    authors = [
        str(((a.get("author") or {}).get("display_name")) or "").strip()
        for a in (work.get("authorships") or [])[:12]
        if isinstance(a, dict)
    ]
    authors = [a for a in authors if a]
    year = str(work.get("publication_year") or "").strip()
    primary = work.get("primary_location") or {}
    venue = str(((primary.get("source") or {}).get("display_name")) or "").strip()
    doi = _clean_doi(str(work.get("doi") or "").removeprefix("https://doi.org/"))

    arxiv = ""
    ids = work.get("ids") or {}
    if isinstance(ids, dict) and ids.get("arxiv"):
        m = sources.ARXIV_RE.search(str(ids["arxiv"]))
        if m:
            arxiv = m.group(1)

    best_oa = work.get("best_oa_location") or {}
    oa = work.get("open_access") or {}
    pdf_url = str(best_oa.get("pdf_url") or "").strip()
    page_url = str(best_oa.get("landing_page_url") or primary.get("landing_page_url") or (f"https://doi.org/{doi}" if doi else "")).strip()

    for loc in work.get("locations") or []:
        if not isinstance(loc, dict):
            continue
        for field in ("landing_page_url", "pdf_url"):
            u = str(loc.get(field) or "")
            if not arxiv and "arxiv.org" in u.lower():
                m = sources.ARXIV_RE.search(u)
                if m:
                    arxiv = m.group(1)
        if not pdf_url and loc.get("pdf_url"):
            pdf_url = str(loc["pdf_url"]).strip()

    if not pdf_url and oa.get("oa_url"):
        oa_url = str(oa["oa_url"]).strip()
        if "arxiv.org" in oa_url.lower():
            m = sources.ARXIV_RE.search(oa_url)
            if m and not arxiv:
                arxiv = m.group(1)
        elif re.search(r"\.pdf(?:[?#]|$)|/pdf\b", oa_url, re.I):
            pdf_url = oa_url

    return {
        "title": title,
        "authors": ", ".join(authors),
        "year": year,
        "venue": venue,
        "doi": doi,
        "arxiv": arxiv,
        "pdf_url": pdf_url,
        "page_url": page_url,
        "source": "OpenAlex",
    }


def _lookup_openalex_doi(doi: str) -> dict | None:
    if not doi:
        return None
    encoded = urllib.parse.quote(doi, safe="/")
    url = f"https://api.openalex.org/works/https://doi.org/{encoded}?select={OPENALEX_FIELDS}"
    data = _json_get(url)
    return _openalex_candidate(data) if isinstance(data, dict) else None


def _search_openalex(query: str) -> list[dict]:
    if not query or len(query.strip()) < 6:
        return []
    q = urllib.parse.urlencode({"search": query[:300], "per-page": 4, "select": OPENALEX_FIELDS})
    data = _json_get(f"https://api.openalex.org/works?{q}")
    results = (data or {}).get("results") or []
    return [c for w in results if isinstance(w, dict) and (c := _openalex_candidate(w))]


def _search_arxiv_title(title: str) -> list[dict]:
    from . import sources

    cleaned = re.sub(r'["\\]+', " ", str(title or "")).strip()
    if len(_words_list(cleaned)) < 2:
        return []
    query = urllib.parse.quote(f'ti:"{cleaned[:240]}"', safe=":")
    xml = _text_get(f"https://export.arxiv.org/api/query?search_query={query}&max_results=3")
    if not xml:
        return []
    ns = {"a": "http://www.w3.org/2005/Atom", "ax": "http://arxiv.org/schemas/atom"}
    try:
        root = ET.fromstring(xml)
    except ET.ParseError:
        return []
    out: list[dict] = []
    for entry in root.findall("a:entry", ns):
        id_text = (entry.findtext("a:id", "", ns) or "").strip()
        m = sources.ARXIV_RE.search(id_text)
        if not m:
            continue
        aid = re.sub(r"v\d+$", "", m.group(1))
        title_txt = " ".join((entry.findtext("a:title", "", ns) or "").split())
        if not title_txt:
            continue
        authors = [" ".join((a.findtext("a:name", "", ns) or "").split()) for a in entry.findall("a:author", ns)]
        published = (entry.findtext("a:published", "", ns) or "").strip()
        doi = _clean_doi(" ".join((entry.findtext("ax:doi", "", ns) or "").split()))
        out.append({
            "title": title_txt,
            "authors": ", ".join(a for a in authors if a),
            "year": published[:4],
            "venue": "arXiv",
            "doi": doi,
            "arxiv": aid,
            "pdf_url": f"https://arxiv.org/pdf/{aid}",
            "page_url": f"https://arxiv.org/abs/{aid}",
            "source": "arXiv",
        })
    return out


def _s2_to_candidate(paper: dict) -> dict | None:
    if not isinstance(paper, dict) or not paper.get("title"):
        return None
    ext = paper.get("externalIds") or {}
    aid = str(ext.get("ArXiv") or "").strip()
    doi = _clean_doi(str(ext.get("DOI") or ""))
    oa_pdf = str(((paper.get("openAccessPdf") or {}).get("url")) or "").strip()
    authors = ", ".join(str(a.get("name") or "").strip() for a in (paper.get("authors") or [])[:12] if a.get("name"))
    return {
        "title": " ".join(str(paper["title"]).split()),
        "authors": authors,
        "year": str(paper.get("year") or "").strip(),
        "venue": str(paper.get("venue") or "").strip(),
        "doi": doi,
        "arxiv": aid,
        "pdf_url": f"https://arxiv.org/pdf/{aid}" if aid else oa_pdf,
        "page_url": str(paper.get("url") or (f"https://arxiv.org/abs/{aid}" if aid else (f"https://doi.org/{doi}" if doi else ""))).strip(),
        "source": "Semantic Scholar",
    }


def _score_candidate(cand: dict, parsed: dict, entry_norm: str, entry_words: set[str], parsed_title_words: set[str]) -> float:
    ct_words = _words_list(cand.get("title") or "")
    if len(ct_words) < 2:
        return 0.0
    ct_norm = " ".join(ct_words)
    ct_set = set(ct_words)

    if len(ct_norm) >= 10 and f" {ct_norm} " in entry_norm:
        title_sim = 1.0
    else:
        entry_recall = len(ct_set & entry_words) / len(ct_set)
        parsed_f1 = (2 * len(ct_set & parsed_title_words) / (len(ct_set) + len(parsed_title_words))) if parsed_title_words else 0.0
        title_sim = max(entry_recall, parsed_f1)

    if title_sim < 0.50:
        return 0.0

    score = title_sim
    fa = parsed.get("first_author") or ""
    cand_authors = cand.get("authors") or ""
    if fa and cand_authors:
        author_words = set(_words_list(cand_authors))
        if fa in author_words:
            score += 0.05
        elif title_sim < 0.95:
            score -= 0.15

    py = parsed.get("year") or ""
    cy = str(cand.get("year") or "").strip()
    if py.isdigit() and cy.isdigit():
        diff = abs(int(py) - int(cy))
        if diff <= 1:
            score += 0.03
        elif diff > 2:
            score -= 0.10

    return round(max(0.0, min(score, 1.08)), 4)


def _merge_candidates(raw: list[dict], parsed: dict) -> list[dict]:
    entry_words_list = _words_list(parsed["clean"])
    entry_norm = " " + " ".join(entry_words_list) + " "
    entry_words = set(entry_words_list)
    parsed_title_words = set(_words_list(parsed.get("title") or ""))

    merged: list[dict] = []
    by_doi: dict[str, int] = {}
    by_title: dict[str, int] = {}

    for item in raw:
        sc = _score_candidate(item, parsed, entry_norm, entry_words, parsed_title_words)
        if sc < 0.55:
            continue
        ndoi = (item.get("doi") or "").lower()
        ntitle = _norm_title(item.get("title") or "")
        idx = by_doi.get(ndoi) if ndoi else None
        if idx is None and ntitle:
            idx = by_title.get(ntitle)

        if idx is None:
            entry = {**item, "score": sc, "sources": [item["source"]]}
            idx = len(merged)
            merged.append(entry)
            if ndoi:
                by_doi[ndoi] = idx
            if ntitle:
                by_title[ntitle] = idx
        else:
            cur = merged[idx]
            cur["score"] = max(cur["score"], sc)
            if item["source"] not in cur["sources"]:
                cur["sources"].append(item["source"])
            for field in ("arxiv", "pdf_url", "doi", "page_url", "authors", "year", "venue"):
                if not cur.get(field) and item.get(field):
                    cur[field] = item[field]
            if ndoi and ndoi not in by_doi:
                by_doi[ndoi] = idx
            if ntitle and ntitle not in by_title:
                by_title[ntitle] = idx

    for c in merged:
        c["has_pdf"] = bool(c.get("arxiv") or c.get("pdf_url"))
        c["pdf_ref"] = f"arXiv:{c['arxiv']}" if c.get("arxiv") else (c.get("pdf_url") or "")

    merged.sort(key=lambda c: (c["has_pdf"] and c["score"] >= 0.85, c["score"], c["has_pdf"]), reverse=True)
    return merged[:3]


def search_candidates(text: str, parsed: dict | None = None) -> list[dict]:
    """Query Crossref, OpenAlex, arXiv, and Semantic Scholar to collect ranked paper candidates."""
    from . import sources

    parsed = parsed or parse_citation_text(text)
    raw: list[dict] = []

    if parsed["doi"]:
        oa_doi = _lookup_openalex_doi(parsed["doi"])
        if oa_doi:
            raw.append(oa_doi)

    raw.extend(_search_crossref(parsed["clean"]))

    # If Crossref found a promising DOI without OA/arXiv link yet, enrich it via OpenAlex
    probe = _merge_candidates(raw, parsed)
    for c in probe[:2]:
        if c.get("doi") and not c.get("has_pdf"):
            oa_doi = _lookup_openalex_doi(c["doi"])
            if oa_doi:
                raw.append(oa_doi)

    query_title = parsed["title"] or (probe[0]["title"] if probe else parsed["clean"][:200])
    raw.extend(_search_openalex(query_title))

    merged_so_far = _merge_candidates(raw, parsed)
    if not any(c.get("arxiv") and c["score"] >= 0.85 for c in merged_so_far):
        raw.extend(_search_arxiv_title(query_title))

    merged_so_far = _merge_candidates(raw, parsed)
    top = merged_so_far[0] if merged_so_far else None
    if top and top.get("doi") and not top.get("has_pdf"):
        s2_c = _s2_to_candidate(sources.s2_lookup("DOI:" + top["doi"]))
        if s2_c:
            raw.append(s2_c)
    elif not top or top["score"] < 0.75:
        s2_c = _s2_to_candidate(sources.s2_search_title(query_title))
        if s2_c:
            raw.append(s2_c)

    return _merge_candidates(raw, parsed)


def _download_candidate(cand: dict) -> tuple[bytes, str, dict]:
    from . import sources

    meta = {
        k: v
        for k, v in (
            ("title_en", cand.get("title") or ""),
            ("authors", cand.get("authors") or ""),
            ("year", cand.get("year") or ""),
            ("venue", cand.get("venue") or ""),
            ("doi", cand.get("doi") or ""),
            ("url", cand.get("page_url") or ""),
        )
        if v
    }
    if cand.get("arxiv"):
        aid = cand["arxiv"]
        data, name, arxiv_m = sources.fetch(f"arXiv:{aid}")
        return data, name, {**meta, **arxiv_m}
    if cand.get("pdf_url"):
        pdf_url = cand["pdf_url"]
        data = sources._pdf(pdf_url)
        return data, sources._name(pdf_url), meta
    raise sources.SourceError(tr("沒有公開的 PDF 連結"))


def _serialize_candidate(cand: dict) -> dict:
    if cand.get("arxiv"):
        kind = "arxiv"
    elif cand.get("pdf_url"):
        kind = "oa"
    else:
        kind = "none"
    return {
        "title": cand.get("title") or "",
        "authors": cand.get("authors") or "",
        "year": cand.get("year") or "",
        "venue": cand.get("venue") or "",
        "source": " / ".join(cand.get("sources") or [cand.get("source") or ""]),
        "pdf_kind": kind,
        "has_pdf": bool(cand.get("has_pdf")),
        "pdf_ref": cand.get("pdf_ref") or "",
        "page_url": cand.get("page_url") or "",
    }


def resolve_citation(text: str) -> dict:
    """Resolve a raw bibliography string into a fetched PDF or a list of candidate papers."""
    from . import sources

    parsed = parse_citation_text(text)

    # 1. Explicit identifiers inside the citation text take priority
    if parsed["arxiv"]:
        try:
            return {"status": "fetched", "result": sources.fetch(f"arXiv:{parsed['arxiv']}")}
        except sources.SourceError:
            pass
    if parsed["doi"]:
        try:
            return {"status": "fetched", "result": sources.fetch(parsed["doi"])}
        except sources.SourceError:
            pass
    if parsed["url"] and "doi.org/" not in parsed["url"].lower():
        try:
            return {"status": "fetched", "result": sources.fetch(parsed["url"])}
        except sources.SourceError:
            pass

    # 2. Multi-engine bibliographic search
    candidates = search_candidates(text, parsed=parsed)
    for cand in candidates:
        title_words = _words_list(cand.get("title") or "")
        strong_title = len(title_words) >= 3 or len(" ".join(title_words)) >= 12
        if cand["score"] >= 0.85 and strong_title and cand.get("has_pdf"):
            try:
                return {"status": "fetched", "result": _download_candidate(cand)}
            except sources.SourceError:
                cand["has_pdf"] = False
                cand["pdf_ref"] = ""

    # 3. Return interactive candidates if any reasonable match was found
    if candidates:
        any_pdf = any(c.get("has_pdf") for c in candidates)
        if any_pdf:
            msg = tr("找到以下可能相符的論文，請選擇要匯入的版本。")
        elif candidates[0]["score"] >= 0.80 and candidates[0].get("title"):
            msg = tr("找到了《{title}》，但沒有找到公開的 PDF。可開啟論文頁取得，或直接拖入 PDF。", title=candidates[0]["title"])
        else:
            msg = tr("未找到可自動下載的 PDF，可開啟下列候選頁面確認或手動提供連結。")
        return {
            "status": "candidates",
            "message": msg,
            "candidates": [_serialize_candidate(c) for c in candidates],
        }

    raise sources.SourceError(tr("未找到可確認的論文，請提供連結或 PDF。"))
