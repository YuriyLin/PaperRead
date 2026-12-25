"""必讀雷達：papers the library keeps citing but does not yet contain.

The ranking is derived from the library's own bibliographies (see
citations.co_citation_hubs) and kept in memory until a paper changes; only the
user's "ignore" choices and lazily fetched previews are stored.
"""
from __future__ import annotations

import re
import threading
from collections import OrderedDict
from urllib.parse import quote_plus

from .. import citations, planning_store
from ..i18n import tr

IGNORE_KEY = "radar:ignored"
PREVIEW_PREFIX = "radar:preview:"
CAT_SEP = "/"
MIN_SEEDS = 3
MAX_SEEDS = 5
MAX_RESULTS = 100

_HUBS_LOCK = threading.Lock()
_HUBS_KEEP = 6
_hubs: OrderedDict[tuple, tuple[tuple, dict]] = OrderedDict()


def _co_citations(lib, ids: list[str] | None) -> dict:
    """Parsed bibliographies per scope, reused until any paper or its metadata changes.

    Searching, sorting and the year filter all go through here, so without this
    every keystroke would re-parse every bibliography in the library.
    """
    stamp = tuple((ws.id, versions["paper"], versions["item"])
                  for ws in lib.all() for versions in (ws.versions(),))
    key = (str(lib.root), None if ids is None else tuple(sorted(ids)))
    with _HUBS_LOCK:
        cached = _hubs.get(key)
        if cached and cached[0] == stamp:
            _hubs.move_to_end(key)
            return cached[1]
        data = citations.co_citation_hubs(lib, ids)
        if not data["incomplete"]:
            _hubs[key] = (stamp, data)
            _hubs.move_to_end(key)
            while len(_hubs) > _HUBS_KEEP:
                _hubs.popitem(last=False)
        return data


def _ignored(root) -> dict:
    payload, _ = planning_store.cache_get(root, IGNORE_KEY)
    return payload if isinstance(payload, dict) and isinstance(payload.get("items"), dict) else {"items": {}}


def _ignored_aliases(store: dict) -> set[str]:
    return {alias for item in store["items"].values() for alias in (item.get("aliases") or [])}


def _in_category(tags, category: str) -> bool:
    return any(t == category or str(t).startswith(category + CAT_SEP) for t in tags or [])


def _scope_ids(lib, scope: str, category: str, seeds: list[str]) -> list[str] | None:
    if scope == "category":
        if not category:
            raise ValueError(tr("請選擇一個分類。"))
        ids = []
        for ws in lib.all():
            item = ws.load("item") or {}
            if not item.get("archived") and _in_category(item.get("tags"), category):
                ids.append(ws.id)
        return ids
    if scope == "seeds":
        picked = [s for s in dict.fromkeys(seeds) if lib.ws(s)]
        if not MIN_SEEDS <= len(picked) <= MAX_SEEDS:
            raise ValueError(tr("請挑選 {lo} 到 {hi} 篇種子論文。", lo=MIN_SEEDS, hi=MAX_SEEDS))
        return picked
    return None


def _clean_title(title: str) -> str:
    title = re.sub(r"\s+", " ", str(title or "")).strip(" .,;:\"'“”")
    return title[:1].upper() + title[1:] if title[:1].islower() else title


def _int(value, default=None):
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return default


def listing(lib, query: dict) -> dict:
    root = lib.root
    scope = query.get("scope") or "all"
    seeds = [s for s in str(query.get("seeds") or "").split(",") if s]
    ids = _scope_ids(lib, scope, str(query.get("category") or ""), seeds)
    data = _co_citations(lib, ids)
    minimum = max(1, _int(query.get("min"), 2) or 2)
    year_from, year_to = _int(query.get("year_from")), _int(query.get("year_to"))
    if year_from and year_to and year_from > year_to:
        year_from, year_to = year_to, year_from
    needle = " ".join(str(query.get("q") or "").casefold().split())
    show_ignored = str(query.get("show_ignored") or "") == "1"
    store = _ignored(root)
    ignored_aliases = _ignored_aliases(store)

    rows, ignored_count = [], 0
    for hub in data["hubs"]:
        if hub["co_citation_count"] < minimum:
            continue
        is_ignored = bool(ignored_aliases.intersection(hub["aliases"]))
        if is_ignored:
            ignored_count += 1
            if not show_ignored:
                continue
        year = hub.get("year_num")
        if (year_from and (not year or year < year_from)) or (year_to and (not year or year > year_to)):
            continue
        if needle:
            haystack = " ".join(str(hub.get(k) or "") for k in ("title", "authors", "venue", "citation_text")).casefold()
            if needle not in haystack:
                continue
        rows.append({**hub, "title": _clean_title(hub["title"]), "ignored": is_ignored})

    if query.get("sort") == "year":
        rows.sort(key=lambda h: (-(h.get("year_num") or 0), -h["co_citation_count"], h["title"].lower()))
    else:
        rows.sort(key=lambda h: (-h["co_citation_count"], -(1 if (h["doi"] or h["arxiv"]) else 0),
                                 -(h.get("year_num") or 0), h["title"].lower()))
    return {"hubs": rows[:MAX_RESULTS], "total": len(rows), "ignored_count": ignored_count,
            "scope": scope, "scope_count": data["scope_count"], "min": minimum,
            "incomplete": data["incomplete"]}


def summary(lib, category: str) -> dict:
    """Count of unignored gaps for the library page's category badge."""
    if not category:
        return {"count": 0}
    result = listing(lib, {"scope": "category", "category": category, "min": "2"})
    return {"count": result["total"], "category": category}


def set_ignored(lib, hub: dict, ignored: bool) -> dict:
    aliases = [str(a) for a in (hub.get("aliases") or []) if str(a).strip()]
    hub_id = str(hub.get("id") or "")
    if not hub_id or not aliases:
        raise ValueError(tr("缺少要忽略的書目資料。"))
    store = _ignored(lib.root)
    if ignored:
        store["items"][hub_id] = {"title": str(hub.get("title") or "")[:240], "aliases": aliases[:6]}
    else:
        wanted = set(aliases)
        store["items"] = {k: v for k, v in store["items"].items()
                          if k != hub_id and not wanted.intersection(v.get("aliases") or [])}
    planning_store.cache_put(lib.root, IGNORE_KEY, store)
    return {"ignored": ignored, "id": hub_id}


def _scholar_url(hub: dict) -> str:
    return "https://scholar.google.com/scholar?q=" + quote_plus(str(hub.get("title") or hub.get("citation_text") or "")[:300])


def preview(lib, hub: dict, fetch_work=None) -> dict:
    """Abstract and open-access status, fetched only when the user opens a card."""
    from .. import citation_resolve, sources

    cache_key = PREVIEW_PREFIX + str(hub.get("id") or "")
    cached, _ = planning_store.cache_get(lib.root, cache_key)
    if isinstance(cached, dict) and cached.get("found"):
        return cached
    text = str(hub.get("citation_text") or hub.get("title") or "").strip()[:2000]
    if not text:
        raise ValueError(tr("缺少可查詢的書目資料。"))
    doi, arxiv = str(hub.get("doi") or ""), str(hub.get("arxiv") or "")
    best = None
    if doi:
        best = citation_resolve._lookup_openalex_doi(doi)
    if not best:
        try:
            found = citation_resolve.search_candidates(text)
        except sources.SourceError:
            found = []
        best = next((c for c in found if c.get("score", 0) >= 0.7), None)
    abstract, complete = "", bool(best)
    work_doi = (best or {}).get("doi") or doi
    if fetch_work and work_doi:
        try:
            abstract = fetch_work(work_doi) or ""
        except Exception:  # A missing abstract must not hide the rest of the preview.
            complete = False
    best = best or {}
    arxiv = best.get("arxiv") or arxiv
    pdf_kind = "arxiv" if arxiv else ("oa" if best.get("pdf_url") else "none")
    result = {
        "id": hub.get("id"),
        "found": bool(best),
        "title": best.get("title") or _clean_title(hub.get("title")),
        "authors": best.get("authors") or hub.get("authors") or "",
        "year": str(best.get("year") or hub.get("year") or ""),
        "venue": best.get("venue") or hub.get("venue") or "",
        "doi": work_doi, "arxiv": arxiv,
        "abstract": abstract,
        "pdf_kind": pdf_kind,
        "pdf_url": best.get("pdf_url") or "",
        "page_url": best.get("page_url") or hub.get("url") or "",
        "scholar_url": _scholar_url(hub),
    }
    # 查無資料可能只是當下連不上來源，不能寫進快取，否則重試永遠得到同一個空結果。
    if complete:
        planning_store.cache_put(lib.root, cache_key, result)
    return result
