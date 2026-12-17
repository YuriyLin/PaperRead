"""從 PDF 影象和向量路徑確定圖的範圍，題注只用於關聯，不限制圖所在的欄。

模型給的裁剪框（hint）只用來認圖：框碰到的圖形算這張圖的，再按真實邊界撐開或收緊；
框沒碰到任何圖形時照舊按題注找。程式找不到圖形邊界時由呼叫方退回模型的框。"""
from __future__ import annotations

import math
from pathlib import Path

from . import figure_pixels, page_margins
from .figures import figure_box
from .log import log
from .paragraph_regions import matched_body_words
from .store import Workspace


def _bounds(boxes):
    return [min(b[0] for b in boxes), min(b[1] for b in boxes),
            max(b[2] for b in boxes), max(b[3] for b in boxes)]


def _area(box):
    return max(0, box[2] - box[0]) * max(0, box[3] - box[1])


def _overlap(a, b):
    return _area([max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])])


def _covered(box, regions, fraction=.6):
    area = _area(box)
    return any(_area([max(box[0], b[0]), max(box[1], b[1]),
                      min(box[2], b[2]), min(box[3], b[3])]) >= area * fraction
               for b in regions) if area else False


def _box(obj, page):
    try:
        box = [float(obj[k]) / size for k, size in
               (("x0", page.width), ("top", page.height), ("x1", page.width), ("bottom", page.height))]
    except (KeyError, TypeError, ValueError, ZeroDivisionError):
        return None
    if not all(math.isfinite(v) for v in box):
        return None
    box = [max(0, min(1, v)) for v in box]
    return box if box[0] <= box[2] and box[1] <= box[3] else None


def _distance(a, b, aspect):
    dx = max(a[0] - b[2], b[0] - a[2], 0) * aspect
    dy = max(a[1] - b[3], b[1] - a[3], 0)
    return math.hypot(dx, dy)


def _groups(boxes, aspect, gap):
    boxes = sorted(boxes, key=lambda b: b[0])
    parents = list(range(len(boxes)))

    def find(i):
        while parents[i] != i:
            parents[i] = parents[parents[i]]
            i = parents[i]
        return i

    for i, box in enumerate(boxes):
        for j in range(i + 1, len(boxes)):
            other = boxes[j]
            if other[0] > box[2] + gap / aspect:
                break
            if _distance(box, other, aspect) <= gap:
                parents[find(j)] = find(i)
    groups = {}
    for i, box in enumerate(boxes):
        groups.setdefault(find(i), []).append(box)
    return [_bounds(g) for g in groups.values()]


def _blank_fill(obj):
    """只填充不描邊、填的是白色（頁面底色）的路徑：PDF 常用它鋪背景，頁面上看不見。"""
    color = obj.get("non_stroking_color")
    if not obj.get("fill") or obj.get("stroke") or not isinstance(color, (tuple, list)) or not color:
        return False
    try:
        color = [float(v) for v in color]
    except (TypeError, ValueError):
        return False
    return all(v <= .04 for v in color) if len(color) == 4 else all(v >= .96 for v in color)


def _separator(box):
    width, height = box[2] - box[0], box[3] - box[1]
    return width > .65 and height < .004 or height > .75 and width < .004


def _separators(page):
    """頁首橫線、欄間豎線這類分隔線；渲染判斷可見範圍時也要抹掉，免得圖片白邊靠它撐到頁首。"""
    boxes = [_box(obj, page) for obj in page.lines + page.rects]
    return [b for b in boxes if b and _separator(b)]


def _clear_gap(a, b, blockers):
    """兩塊圖形之間沒有正文或別的題注隔開。"""
    if a[3] <= b[1] or b[3] <= a[1]:
        gap = [min(a[0], b[0]), min(a[3], b[3]), max(a[2], b[2]), max(a[1], b[1])]
    else:
        gap = [min(a[2], b[2]), max(a[1], b[1]), max(a[0], b[0]), min(a[3], b[3])]
    return not any(min(gap[2], c[2]) - max(gap[0], c[0]) > .002 and min(gap[3], c[3]) - max(gap[1], c[1]) > .002
                   for c in blockers)


def _graphics(page, occupied, captions, visible):
    images = []
    for obj in page.images:
        box = _box(obj, page)
        box = visible(box) if box else None  # 圖片自帶的白邊不算圖
        if box and _area(box) < .8 and box[3] > .06 and box[1] < .94 \
                and box[2] - box[0] >= .04 and box[3] - box[1] >= .025 \
                and not (box[2] - box[0] < .2 and box[3] - box[1] < .08 and _covered(box, occupied)):
            # A matched paragraph can enclose a figure when PDF text order crosses
            # columns. Only use that approximate text box to reject small inline images.
            images.append(box)

    paths = []
    for obj in page.lines + page.rects + page.curves:
        box = _box(obj, page)
        if not box or _area(box) >= .8 or box[3] < .06 or box[1] > .94 or _blank_fill(obj):
            continue
        if _separator(box):
            continue  # Page separators, not figure components.
        # Give lines a small area for the text/background exclusion tests.
        box = visible([max(0, box[0] - .001), max(0, box[1] - .001),
                       min(1, box[2] + .001), min(1, box[3] + .001)])
        if not box:
            continue  # 被裁剪路徑擋住或畫成底色，頁面上看不見
        if _covered(box, occupied + images) or _covered(box, captions, .5) \
                or any(_covered(cap, [box], .8) for cap in captions):
            continue
        paths.append(box)
    vectors = _groups(paths, page.width / page.height, .008)
    large = [b for b in vectors if b[2] - b[0] >= .045 and b[3] - b[1] >= .025]
    # 太小的組（勾叉記號、虛線分隔）不單獨當圖，但能像標籤一樣把圖裡分開的幾塊連起來。
    return images + large, [b for b in vectors if b not in large]


def _score(graphic, caption, aspect):
    box = caption["box"]
    # Side captions overlap vertically with the drawing, so either direction is valid.
    if caption.get("caption_pos", "below") == "below":
        if graphic[1] > box[3] + .02:
            return math.inf
    elif graphic[3] < box[1] - .02:
        return math.inf
    return _distance(graphic, box, aspect)


def _page_regions(page, captions, occupied, render, running=(), paragraphs=()):
    aspect = page.width / page.height
    page_words = page.extract_words()
    all_words = [b for b in (_box(word, page) for word in page_words) if b]
    # A paragraph can start on the previous page, or have only its head located
    # in the other column. Recover its actual words before growing figure labels.
    occupied = occupied + [b for b in (_box(word, page) for word in matched_body_words(page_words, paragraphs)) if b]
    separators = _separators(page)
    top, bottom = page_margins.margins(separators, running)
    masks = render(all_words + separators)
    if masks is None:
        return {}  # 渲染不了就無法確認哪些圖形看得見，交給題注估算
    mask, ink = masks
    graphics, marks = _graphics(page, occupied, [c["box"] for c in captions.values()],
                                lambda box: figure_pixels.trim(mask, box))
    assigned = {bid: [] for bid in captions}
    for graphic in graphics:
        bid = min(captions, key=lambda key: _score(graphic, captions[key], aspect))
        if math.isfinite(_score(graphic, captions[bid], aspect)):
            assigned[bid].append(graphic)

    result = {}
    # 頁首頁尾裡的字不能當圖的標籤。
    words = [b for b in all_words if b[3] > top + .002 and b[1] < bottom - .002
             and not _covered(b, occupied) and figure_pixels.inked(ink, b)]
    marks = [b for b in marks if b[3] > top + .002 and b[1] < bottom - .002]
    for bid, caption in captions.items():
        candidates = assigned[bid]
        if caption["type"] != "figure" or caption.get("fixed"):
            continue
        hint = caption.get("hint")
        # 模型框壓到的圖形就是這張圖（框偏緊時只壓到一部分也算），不再按離題注遠近挑。
        selected = [g for g in graphics if hint and _overlap(g, hint) >= _area(g) * .3]
        by_hint = bool(selected)
        if by_hint:
            candidates = candidates + [g for g in selected if g not in candidates]
        else:
            if not candidates:
                continue
            nearest = min(_score(b, caption, aspect) for b in candidates)
            if nearest > .18:
                continue
            selected = [b for b in candidates if _score(b, caption, aspect) <= nearest + .012]
        others = [c["box"] for key, c in captions.items() if key != bid]
        # 模型認出的圖在題注一側時，題注另一側的圖形不跟著連進來。
        blockers = occupied + others + ([caption["box"]] if by_hint else [])
        # A distant top row belongs to the same figure when it connects to the
        # bottom row. Do not require every panel to be near the caption itself.
        # 隔著空白、但中間沒有正文的上一排子圖也算同一張圖。
        while True:
            near = [b for b in candidates if b not in selected and
                    any(_distance(b, chosen, aspect) <= .045 or _distance(b, chosen, aspect) <= .2
                        and _clear_gap(b, chosen, blockers) for chosen in selected)]
            if not near:
                break
            selected.extend(near)

        # Vector plots can put labels just outside their paths. Keep those labels,
        # while excluding body paragraphs and captions belonging to other figures.
        # 標籤可以一個挨一個連出去（圖裡的小標題、座標軸說明常是 PDF 文字）。
        # A single-column drawing and its caption establish a column boundary.
        # Label flood-fill must not jump the gutter into neighboring prose.
        anchor = _bounds(selected + [caption["box"]])
        left, right = (0., .5) if anchor[2] <= .5 else ((.5, 1.) if anchor[0] >= .5 else (0., 1.))
        # 單欄圖上方橫跨欄間的文字（如首頁作者、單位）不屬於圖。
        # 先找整行的下沿，再按欄過濾，避免只留下半行並沿著它一直連到標題。
        label_top = 0.
        if left or right < 1:
            label_top = max((b[3] for b in all_words
                             if b[0] <= .5 <= b[2] and b[3] <= anchor[1]), default=0.)
        labels, pending = [], [b for b in words + marks if not _covered(b, others)
                               and b[0] >= left and b[2] <= right and b[1] >= label_top]
        while True:
            near = [b for b in pending if any(_distance(b, g, aspect) <= .03 for g in selected + labels)]
            if not near:
                break
            labels.extend(near)
            pending = [b for b in pending if b not in near]
        bounds = _bounds(selected + labels + [caption["box"]])
        cap, drawing = caption["box"], _bounds(selected)
        # 截圖只要圖本身：題注那幾行字已經作為文字顯示在圖下面了。
        crop = _bounds(selected + [b for b in labels if not _covered(b, [cap], .5)])
        # 題注整個在圖下方（或上方）時，圖框不越過題注繼續往外擴；側邊題注和圖上下重疊，不受限。
        # 截圖另外再看題注是不是壓在圖片的底邊（頂邊）上：橫向和圖對齊、落在圖的下半（上半）就截到題注為止。
        aligned = min(cap[2], drawing[2]) - max(cap[0], drawing[0]) >= (cap[2] - cap[0]) * .5
        middle = (drawing[1] + drawing[3]) / 2
        if caption.get("caption_pos", "below") == "below":
            if cap[1] >= drawing[3] - .01:
                bounds[3] = cap[3]
            if cap[1] >= drawing[3] - .01 or aligned and cap[1] > middle:
                crop[3] = min(crop[3], cap[1] - .008)
        else:
            if cap[3] <= drawing[1] + .01:
                bounds[1] = cap[1]
            if cap[3] <= drawing[1] + .01 or aligned and cap[3] < middle:
                crop[1] = max(crop[1], cap[3] + .008)
        result[bid] = {"box": _padded(bounds), "crop": _padded(crop)}
    return result


def _padded(box):
    return [round(max(0, box[0] - .008), 4), round(max(0, box[1] - .008), 4),
            round(min(1, box[2] + .008), 4), round(min(1, box[3] + .008), 4)]


def _oversized_form(page) -> bool:
    """Reject tiled pages before a PDF layout engine expands their shared canvas.

    Paginated web exports can nest an entire book in every page's Form XObject.
    Reading Form dictionaries is cheap; extracting that Form's text/paths is not.
    Account for Form matrices so ordinary scaled artwork keeps its geometry.
    The conservative fallback also bounds cyclic/deep resource graphs.
    """
    def resolved(value):
        return value.get_object() if hasattr(value, "get_object") else value

    width, height = float(page.cropbox.width), float(page.cropbox.height)
    pending = [(resolved(page.get("/Resources", {})), (1., 0., 0., 1.), frozenset())]
    seen = set()
    while pending:
        resources, parent, ancestors = pending.pop()
        objects = resolved(resources.get("/XObject", {}))
        for ref in objects.values():
            form = resolved(ref)
            if form.get("/Subtype") != "/Form":
                continue
            identity = id(form)
            if identity in ancestors or len(ancestors) >= 32:
                return True
            matrix = [float(v) for v in form.get("/Matrix", [1, 0, 0, 1, 0, 0])]
            box = [float(v) for v in form.get("/BBox", [])]
            if len(matrix) != 6 or len(box) != 4 or not all(math.isfinite(v) for v in matrix + box):
                return True
            a, b, c, d = parent
            x, y, z, w = matrix[:4]
            transform = (a*x + c*y, b*x + d*y, a*z + c*w, b*z + d*w)
            key = (identity, transform)
            if key in seen:
                continue
            seen.add(key)
            if len(seen) > 128:
                return True
            fw, fh = abs(box[2] - box[0]), abs(box[3] - box[1])
            a, b, c, d = transform
            if abs(a)*fw + abs(c)*fh > width * 4 or abs(b)*fw + abs(d)*fh > height * 4:
                return True
            pending.append((resolved(form.get("/Resources", {})), transform, ancestors | {identity}))
    return False


def _unsafe_pages(path: Path, pages) -> set[int]:
    """Inspect only candidate pages, without decompressing Form content streams."""
    from pypdf import PdfReader

    pages = set(pages)
    try:
        with path.open("rb") as source:
            pdf = PdfReader(source)
            return {pn for pn in pages if 1 <= pn <= len(pdf.pages) and _oversized_form(pdf.pages[pn - 1])}
    except Exception:  # noqa: BLE001
        log.exception("檢查 PDF 圖形資源失敗 %s", path)
        return pages  # 無法確認安全時保留題注估算，不展開未知的大畫布。


def locate_figures(root: Path, blocks: list[dict], layout: dict) -> dict[str, dict]:
    """{塊 id: {"box": 原頁上圖連題注的範圍, "crop": 截圖用的圖本身範圍}}。
    沒有可靠圖形邊界時不返回這張圖，讓呼叫方用模型的框或題注估算。"""
    by_page = {}
    caption_ids = {b.get("id") for b in blocks if b.get("type") in ("figure", "table")}
    for block in blocks:
        loc = layout.get(block.get("id"))
        if block.get("type") not in ("figure", "table") or not loc:
            continue
        hint = figure_box(block.get("box")) if block.get("page") == loc["page"] else None
        by_page.setdefault(loc["page"], {})[block["id"]] = {
            "box": loc["box"], "type": block["type"], "caption_pos": block.get("caption_pos", "below"),
            "fixed": loc.get("src") == "manual", "hint": hint}
    # Keep fixed captions as blockers only on pages with a figure that needs work.
    by_page = {pn: captions for pn, captions in by_page.items()
               if any(c["type"] == "figure" and not c["fixed"] for c in captions.values())}
    if not by_page:
        return {}
    source = Workspace(root).source_pdf
    if not source.is_file():
        return {}
    unsafe = _unsafe_pages(source, by_page)
    by_page = {pn: captions for pn, captions in by_page.items() if pn not in unsafe}
    if not by_page:
        return {}
    import pdfplumber

    result = {}
    try:
        with pdfplumber.open(source) as pdf:
            running = page_margins.running_lines(root / "extract", len(pdf.pages))
            for pn, captions in by_page.items():
                if not any(c["type"] == "figure" for c in captions.values()) or not 1 <= pn <= len(pdf.pages):
                    continue
                from .caption_extent import page_locs
                occupied = [loc["box"] for loc in page_locs(
                    {bid: loc for bid, loc in layout.items() if bid not in caption_ids}, pn)]
                def render(erase, pn=pn):
                    try:
                        return figure_pixels.visible_mask(source, pn - 1, erase)
                    except Exception:  # noqa: BLE001
                        log.exception("渲染原頁失敗 %s 第 %s 頁", root, pn)
                        return None
                page = pdf.pages[pn - 1]
                from .pdfwork import block_english  # link targets in en are not printed on the page
                paragraphs = [block_english(block) for block in blocks if block.get("type") in ("para", "list", "heading")
                              and block.get("page") in (pn - 1, pn)]
                try:
                    result.update(_page_regions(page, captions, occupied, render, running.get(pn, ()), paragraphs))
                except Exception:  # noqa: BLE001
                    log.exception("讀取 PDF 圖形邊界失敗 %s 第 %s 頁", root, pn)
                finally:
                    page.close()  # pdfplumber caches the whole parsed layout until explicitly closed.
    except Exception:  # noqa: BLE001
        log.exception("讀取 PDF 圖形邊界失敗 %s", root)
    return result
