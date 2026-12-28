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
PT_BR_PATH = Path(__file__).resolve().parent / "web" / "i18n" / "pt-BR.json"
CHOICES = ("auto", "zh-TW", "en", "pt-BR")  # an older saved "zh" falls back to zh-TW


@lru_cache(maxsize=1)
def _dict_cached(mtime: float) -> dict:
    return json.loads(EN_PATH.read_text(encoding="utf-8"))


def en_dict() -> dict:
    try:
        return _dict_cached(EN_PATH.stat().st_mtime)
    except (OSError, ValueError):
        return {}


@lru_cache(maxsize=1)
def _pt_br_cached(mtime: float) -> dict:
    return json.loads(PT_BR_PATH.read_text(encoding="utf-8"))


def pt_br_dict() -> dict:
    try:
        return _pt_br_cached(PT_BR_PATH.stat().st_mtime)
    except (OSError, ValueError):
        return {}


def _is_zh(tag: str | None) -> bool:
    tag = (tag or "").strip().lower().replace("_", "-")
    return tag.startswith("zh") or tag.startswith("chinese")


def _locale(tag: str | None) -> str:
    tag = (tag or "").strip().lower().replace("_", "-")
    if _is_zh(tag):
        return "zh-TW"
    if tag.startswith(("pt", "portuguese")):
        return "pt-BR"
    return "en" if tag else "zh-TW"


@lru_cache(maxsize=1)
def system_lang() -> str:
    # 桌面版由 Electron 傳進來（macOS 從啟動台開啟時拿不到 LANG）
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
            primary = lang_id & 0x3FF
            if primary == 0x04:
                return "zh-TW"
            if primary == 0x16:
                return "pt-BR"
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
    forced = os.environ.get("EASYREAD_LANG")  # 測試、排查問題時暫時指定，優先於設定
    if _is_zh(forced):  # "zh" was a choice of its own before; it still has to win over the settings
        return "zh-TW"
    if forced and forced.strip().lower().replace("_", "-") in ("pt-br", "pt"):
        return "pt-BR"
    if forced == "en":
        return forced
    from . import prefs
    value = (prefs.load().get("ui") or {}).get("lang")
    return value if value in CHOICES else "zh-TW"


def lang() -> str:
    value = choice()
    return system_lang() if value == "auto" else value


def tr(text: str, /, **kw) -> str:
    """Translate one interface string, keeping Chinese content and variables intact."""
    current = lang()
    if current == "en":
        text = en_dict().get(text) or text
    elif current == "pt-BR":
        text = pt_br_dict().get(text) or text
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
    """回傳頁面時寫上語言，英文或葡萄牙語時把詞典也塞進去，前端同步就能用。"""
    picked = choice() if language is None else language  # 設定裡的「介面語言」要顯示目前選的是哪項
    language = language or lang()
    from . import config, langs  # 用到時再匯入，見檔案開頭
    target = langs.valid(config.load().get("target"))  # 設定裡的譯文語言：按鈕文字、沒譯過的論文用它
    html_lang = "en" if language == "en" else "pt-BR" if language == "pt-BR" else "zh-TW"
    page = page.replace('<html lang="zh-TW">', f'<html lang="{html_lang}" data-lang-choice="{picked}" data-target="{target}">', 1)
    if language in ("en", "pt-BR"):
        dictionary = pt_br_dict() if language == "pt-BR" else en_dict()
        payload = json.dumps(dictionary, ensure_ascii=False).replace("<", "\\u003c")
        page = page.replace("</title>", f'</title>\n<script id="pr-i18n" type="application/json">{payload}</script>', 1)
    return page
