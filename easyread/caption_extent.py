"""圖和表的原頁範圍：題註定位之後，往外擴到整張圖或整張表。

圖優先用 PDF 圖形邊界（figure_geometry），表格和認不出圖形的圖按題注所在欄估算。
欄和重疊判斷的小工具 pdfwork 截重疊、補公式框時也用。"""
from __future__ import annotations

from pathlib import Path


def overlap_x(a: list, x0: float, x1: float) -> bool:
    return max(a[0], x0) < min(a[2], x1) - 0.01


def column(locs: list[dict], box: list) -> tuple[float, float] | None:
    """雙欄頁上 box 所在那一欄的左右邊界；單欄頁或 box 本身橫跨兩欄時返回 None。"""
    left = [l["box"] for l in locs if l["box"][2] <= 0.55]
    right = [l["box"] for l in locs if l["box"][0] >= 0.45]
    if len(left) < 2 or len(right) < 2 or box[2] - box[0] > 0.5:
        return None
    col = right if (box[0] + box[2]) / 2 >= 0.5 else left
    return min(b[0] for b in col), max(b[2] for b in col)


def page_locs(layout: dict, page: int) -> list[dict]:
    return [{"page": page, "box": box, "src": loc["src"], "_parent": loc}
            for loc in layout.values()
            for region in loc.get("regions") or [{"page": loc["page"], "box": box}
                                                 for box in loc.get("boxes") or [loc["box"]]]
            if region["page"] == page for box in [region["box"]]]


def extend_captioned(blocks: list[dict], layout: dict, root: Path | None = None, stream=None):
    """圖優先用 PDF 圖形邊界（模型給的框只用來認圖）；認不出時用模型的框，沒有框再按題注所在欄估算。"""
    from .figure_geometry import locate_figures
    from . import numbered_listings
    visual = locate_figures(root, blocks, layout) if root else {}
    listing_pages = {}
    for block in blocks:
        loc = layout.get(block.get("id"))
        if block.get("type") not in ("table", "figure") or not loc or loc.get("src") == "manual":
            continue
        if stream and block["type"] == "figure" and block.get("caption_pos", "below") == "below":
            page = loc["page"]
            number = numbered_listings.figure_number(block.get("caption_en"))
            if number:
                if page not in listing_pages:
                    listing_pages[page] = numbered_listings.read_listings(root / "extract", page)
                listing = listing_pages[page].get(number)
                if listing:
                    bounds = numbered_listings.locate(listing, stream(page), loc["box"])
                    if bounds:
                        visual[block["id"]] = bounds
        if block["id"] in visual:
            loc.update(visual[block["id"]])
            loc.pop("boxes", None)
            loc["src"] = "graphic"
            continue
        if block.get("box"):
            layout[block["id"]] = {"page": block.get("page", loc["page"]), "box": block["box"], "src": "manual"}
            continue
        x0, y0, x1, y1 = loc["box"]
        others = [l for l in page_locs(layout, loc["page"]) if l["_parent"] is not loc]
        col = column(others, loc["box"])
        if col:
            x0, x1 = col
        elif x1 - x0 < 0.45 and abs((x0 + x1) / 2 - 0.5) > 0.1:  # 窄題注偏在一側：正文繞排的小表/小圖
            x0, x1 = max(0.05, x0 - 0.02), min(0.95, x1 + 0.02)
        else:
            x0, x1 = min(x0, 0.15), max(x1, 0.85)
        same_col = [l["box"] for l in others if overlap_x(l["box"], x0, x1)]
        if block.get("caption_pos", "below") == "below":
            above = [b[3] for b in same_col if b[3] < y0]
            y0 = max(above) + 0.005 if above else 0.08
        else:
            below = [b[1] for b in same_col if b[1] > y1]
            y1 = min(below) - 0.005 if below else 0.92
        loc["box"] = [x0, round(y0, 4), x1, round(y1, 4)]
        loc.pop("boxes", None)  # 圖表框要包含影象本身，按題注擴充套件後用整個區域。
        loc["src"] = "caption"  # 撐過的框旁邊常有繞排正文，後面截重疊時不能再截它
