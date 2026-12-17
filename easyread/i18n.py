"""PaperRead 介面多語言：以繁體中文為預設，並支援英文。

代碼裡只寫中文：前端 `PR.t("中文 {n}", {n})`，後端 `tr("中文 {n}", n=…)`。
中文原文就是詞條的鍵，英文在 web/i18n/en.json；缺了哪條英文，tests/test_i18n.py 會報出來。
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from functools import lru_cache
from pathlib import Path

# 不匯入 config：config 間接匯入了很多用 tr 的模組，這裡保持沒有套件內依賴
EN_PATH = Path(__file__).resolve().parent / "web" / "i18n" / "en.json"
CHOICES = ("auto", "zh-TW", "zh", "en")


@lru_cache(maxsize=1)
def _dict_cached(mtime: float) -> dict:
    return json.loads(EN_PATH.read_text(encoding="utf-8"))


def en_dict() -> dict:
    try:
        return _dict_cached(EN_PATH.stat().st_mtime)
    except (OSError, ValueError):
        return {}


def _is_zh(tag: str | None) -> bool:
    tag = (tag or "").strip().lower().replace("_", "-")
    return tag.startswith("zh") or tag.startswith("chinese")


def _locale(tag: str | None) -> str:
    tag = (tag or "").strip().lower().replace("_", "-")
    if tag.startswith(("zh-tw", "zh-hk", "zh-mo", "zh-hant")):
        return "zh-TW"
    if _is_zh(tag):
        return "zh"
    return "en" if tag else "zh-TW"


@lru_cache(maxsize=1)
def system_lang() -> str:
    # 桌面版由 Electron 傳進來（macOS 從啟動台打開時拿不到 LANG）
    tag = os.environ.get("EASYREAD_SYSTEM_LANG")
    if tag:
        return _locale(tag)
    for var in ("LC_ALL", "LC_MESSAGES", "LANG", "LANGUAGE"):
        value = os.environ.get(var)
        if value and value not in ("C", "POSIX", "C.UTF-8"):
            return _locale(value)
    if sys.platform == "win32":
        try:
            import ctypes
            lang_id = ctypes.windll.kernel32.GetUserDefaultUILanguage()
            if (lang_id & 0x3FF) == 0x04:
                return "zh-TW" if lang_id in (0x0404, 0x0C04, 0x1404) else "zh"
            return "en"
        except (AttributeError, OSError):
            pass
    if sys.platform == "darwin":
        try:
            out = subprocess.run(["defaults", "read", "-g", "AppleLanguages"], capture_output=True, text=True, timeout=3).stdout
            first = next((line.strip(' ",()') for line in out.splitlines() if line.strip(' ",()')), "")
            return _locale(first)
        except (OSError, subprocess.SubprocessError):
            pass
    return "zh-TW"


def choice() -> str:
    forced = os.environ.get("EASYREAD_LANG")  # 測試、排查問題時臨時指定，優先於設定
    if forced in CHOICES and forced != "auto":
        return forced
    from . import prefs
    value = (prefs.load().get("ui") or {}).get("lang")
    return value if value in CHOICES else "zh-TW"


def lang() -> str:
    value = choice()
    return system_lang() if value == "auto" else value


def tr(text: str, /, **kw) -> str:
    """Translate one interface string, keeping Chinese content and variables intact."""
    # 原始碼已統一為繁體中文，zh-TW 與 zh 皆直接回傳原始字串
    if lang() == "en":
        text = en_dict().get(text) or text
    return text.format(**kw) if kw else text


_TW = None


@lru_cache(maxsize=1)
def _tw_converter():
    global _TW
    if _TW is None:
        try:
            from opencc import OpenCC
            _TW = OpenCC("s2twp")
        except ImportError:
            _TW = False
    return _TW


def inject(page: str, language: str | None = None) -> str:
    """回傳頁面時寫上語言，英文時把詞典也塞進去，前端同步就能用。"""
    picked = choice() if language is None else language  # 設定裡的「介面語言」要顯示目前選的是哪項
    language = language or lang()
    from . import config, langs  # 用到時再匯入，見檔案開頭
    target = langs.valid(config.load().get("target"))  # 設定裡的譯文語言：按鈕文字、沒譯過的論文用它
    html_lang = {"zh-TW": "zh-TW", "zh": "zh-CN", "en": "en"}.get(language, "zh-TW")
    page = page.replace('<html lang="zh-CN">', f'<html lang="{html_lang}" data-lang-choice="{picked}" data-target="{target}">', 1)
    if language == "en":
        payload = json.dumps(en_dict(), ensure_ascii=False).replace("<", "\\u003c")
        page = page.replace("</title>", f'</title>\n<script id="pr-i18n" type="application/json">{payload}</script>', 1)
    return page
