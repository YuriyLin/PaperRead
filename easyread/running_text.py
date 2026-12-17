"""頁首、頁尾、出版商水印：在多頁的頁首頁尾反覆出現的行，送給模型前去掉。

不按出版商寫規則（Cambridge、Elsevier、arXiv……各家格式不同，列不完），只看統計：
同一行（數字歸一成 #、去掉程式標出的 Markdown 後）出現在足夠多頁的邊緣，就當成版面雜訊。
奇偶頁不同的頁首（左頁作者名、右頁期刊名）各佔約一半頁數，比例門檻要低於 1/2。
只動送給模型的文字，磁碟上的 extract/page-*.txt 不變（emphasis、xrefs、links 的偏移都基於原文）。
"""
from __future__ import annotations

import math
import re
import threading
from pathlib import Path

EDGE_LINES = 4          # 每頁只看頭尾各幾行非空行
MIN_PAGES = 3           # 少於這麼多頁的論文不判斷（樣本太少）
REPEAT_RATIO = 0.3      # 出現在至少這個比例的頁上才算重複（奇偶頁頁首約 0.5）

_MD_LINK = re.compile(r"\[([^\]]*)\]\([^)]*\)")
_DIGITS = re.compile(r"\d+")

_cache: dict[Path, tuple[tuple, frozenset[str]]] = {}
_lock = threading.Lock()


def normalize(line: str) -> str:
    """比較用的形式：去掉 Markdown 連結和粗斜體標記，數字歸一（頁碼、日期、IP 每頁不同）。"""
    plain = _MD_LINK.sub(r"\1", line).replace("*", "").strip()
    return _DIGITS.sub("#", plain).lower()


def _edges(lines: list[str]) -> list[str]:
    body = [ln for ln in lines if ln.strip()]
    k = min(EDGE_LINES, (len(body) - 1) // 2)
    return body[:k] + body[-k:] if k >= 1 else []


def _signature(files: list[Path]) -> tuple:
    return tuple((f.name, f.stat().st_mtime_ns, f.stat().st_size) for f in files)


def repeated_lines(extract_dir: Path) -> frozenset[str]:
    """在足夠多頁邊緣重複出現的行（normalize 之後的形式）。按抽取檔案的修改時間快取。"""
    files = sorted(extract_dir.glob("page-*.txt")) if extract_dir.exists() else []
    if len(files) < MIN_PAGES:
        return frozenset()
    sig = _signature(files)
    with _lock:
        hit = _cache.get(extract_dir)
        if hit and hit[0] == sig:
            return hit[1]
    counts: dict[str, int] = {}
    for f in files:
        lines = f.read_text(encoding="utf-8", errors="replace").splitlines()
        for norm in {normalize(ln) for ln in _edges(lines)}:
            if norm.strip("# "):  # 只有數字的行另外處理（見 is_page_number）
                counts[norm] = counts.get(norm, 0) + 1
    need = max(MIN_PAGES, math.ceil(REPEAT_RATIO * len(files)))
    found = frozenset(k for k, v in counts.items() if v >= need)
    with _lock:
        _cache[extract_dir] = (sig, found)
    return found


def is_page_number(norm: str) -> bool:
    return norm.strip() in {"#", "- # -", "— # —", "page #", "p. #"}


def strip(text: str, extract_dir: Path) -> str:
    """去掉這頁頭尾連續出現的重複行和孤立頁碼；碰到第一行正文就停，且至少保留一行非空正文。"""
    if not text.strip():
        return text
    repeated = repeated_lines(extract_dir)
    lines = text.splitlines()
    body = [i for i, ln in enumerate(lines) if ln.strip()]

    def is_noise(idx: int) -> bool:
        norm = normalize(lines[idx])
        return norm in repeated or is_page_number(norm)

    drop: set[int] = set()
    for idx in body[:EDGE_LINES]:
        if len(drop) >= len(body) - 1 or not is_noise(idx):
            break
        drop.add(idx)
    for idx in reversed(body[-EDGE_LINES:]):
        if idx in drop or len(drop) >= len(body) - 1 or not is_noise(idx):
            break
        drop.add(idx)
    return "\n".join(ln for i, ln in enumerate(lines) if i not in drop)
