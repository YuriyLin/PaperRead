"""設定和資料位置。

從原始碼目錄執行時，資料就放在原始碼目錄（library/、config.json）；安裝後放在 ~/PaperRead。
環境變數 EASYREAD_HOME 仍保留作為舊版相容設定，可用來改資料目錄；EASYREAD_LIBRARY 暫時指定文獻庫（測試、多庫）。
"""
from __future__ import annotations

import copy
import os
import shutil
from pathlib import Path
from threading import RLock

from .chat_models import DEFAULT_CHAT
from .presets import RETIRED
from .store import read_json, write_json_atomic

PACKAGE = Path(__file__).resolve().parent
WEB = PACKAGE / "web"
_SOURCE = PACKAGE.parent
_SOURCE_MODE = (_SOURCE / "pyproject.toml").exists()
HOME = Path(os.environ.get("EASYREAD_HOME") or (_SOURCE if _SOURCE_MODE else Path.home() / "PaperRead"))
LEGACY_HOME = Path.home() / "EasyRead"
PROJECT = HOME  # 舊名，cli 裡還在用
CONFIG_PATH = HOME / "config.json"
LOG_PATH = HOME / "easyread.log"
SERVER_INFO = HOME / ".server.json"

DEFAULTS = {
    "library_dir": str(HOME / "library"),
    "port": 8765,
    "engine": "claude",          # claude | codex（本機 CLI 無頭）| openai（任意 OpenAI 相容 API）| none
    "auto_translate": True,      # 匯入後自動開始翻譯
    "target": "zh-TW",           # Translation language is independent of the interface.
    "target_locale_v": 1,
    "check_updates": True,       # 啟動時檢查是否有新版本
    "batch_pages": 2,            # 每次交給模型的頁數
    "page_cap": 60,              # 全文超過多少頁先確認；0 表示不限
    "custom_prompt": "",         # 自訂翻譯補充指令（附加於規則之後）
    "concurrency": 0,            # 同時譯幾段（分段並行，見 segments.py）；0 是自動，每段約 2 批、最多 4 段；手動最多 8 段
    "concurrency_v": 2,          # 1.3.1 起 concurrency 的意思變了，舊設定的 1 當成自動，見 load
    "local_references": True,    # 本機解析參考文獻頁，免除參考文獻頁的 LLM 呼喚
    "claude": {"command": "claude", "model": "", "reasoning_effort": "", "extra_args": [], "timeout": 1200},
    "codex": {"command": "codex", "model": "", "reasoning_effort": "", "service_tier": "", "extra_args": [], "timeout": 1200},
    "antigravity": {"command": "agy", "model": "", "reasoning_effort": "", "extra_args": [], "timeout": 1200},
    # api：chat（/chat/completions）| responses（/responses），見 openai_api.py
    "openai": {"preset": "", "base_url": "", "api": "chat", "api_key": "", "model": "", "vision": False, "timeout": 600},
    # mineru：可選 PDF 結構解析引擎（cloud=mineru.net v4 / local=自建 FastAPI）
    "mineru": {"enabled": False, "mode": "cloud", "token": "", "base_url": "", "model_version": "vlm", "timeout": 300},
    # 閱讀頁右側「問 AI」的模型名單和預設模型，見 chat_models.py
    "chat": copy.deepcopy(DEFAULT_CHAT),
    "answer_prompts": {"templates": [], "default": "standard"},
}

def _merge(base: dict, over: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in (over or {}).items():
        out[k] = _merge(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return out


def is_first_run() -> bool:
    return not CONFIG_PATH.exists()


def _saved() -> dict:
    _migrate_legacy_home()
    raw = read_json(CONFIG_PATH, {}) or {}
    if raw.get("target") == "zh" and not raw.get("target_locale_v"):
        raw["target"] = "zh-TW"
    raw["target_locale_v"] = 1
    if raw.get("concurrency_v") != 2 and raw.get("concurrency") == 1:
        # 以前預設 1，而且切到本機 CLI 時設定頁會強制改回 1，舊設定裡的 1 多半不是自己選的：當成自動。
        # 存過一次之後帶上 concurrency_v，再選 1 就是真的要一段一段譯
        raw["concurrency"] = 0
    elif raw.get("concurrency_v") != 2 and isinstance(raw.get("concurrency"), int) and raw["concurrency"] > 4:
        raw["concurrency"] = 4  # 以前的 6 是「同時 6 批」，現在是「同時 6 段」：升級時不替舊使用者開到 4 段以上
    raw["concurrency_v"] = 2
    cards = [m for m in (raw.get("chat") or {}).get("models") or [] if isinstance(m, dict) and m.get("engine") == "openai"]
    for card in [raw.get("openai") or {}, *cards]:
        address, model = RETIRED.get(card.get("preset") or "", ("", ""))
        if address:
            card["base_url"] = card.get("base_url") or address
            card["model"] = card.get("model") or model
    return raw


def _migrate_legacy_home() -> None:
    """Migrate the old per-user data directory without discarding either copy.

    The desktop shell may create ``PaperRead`` before the Python backend starts.
    In that case a simple directory rename is no longer possible, so merge the
    legacy tree into the new location and leave the old tree as a recoverable
    backup. Existing files in the new location always win.
    """
    global HOME, PROJECT, CONFIG_PATH, LOG_PATH
    if _SOURCE_MODE or os.environ.get("EASYREAD_HOME") or not LEGACY_HOME.is_dir():
        return
    try:
        if not HOME.exists():
            HOME.parent.mkdir(parents=True, exist_ok=True)
            LEGACY_HOME.replace(HOME)
            return
        _merge_legacy_tree(LEGACY_HOME, HOME)
    except OSError:
        # A locked or read-only old directory remains usable through the legacy
        # path; never discard a user's library just because migration failed.
        HOME = LEGACY_HOME
        PROJECT = HOME
        CONFIG_PATH = HOME / "config.json"
        LOG_PATH = HOME / "easyread.log"
        return


def _merge_legacy_tree(src: Path, dst: Path) -> None:
    """Copy missing legacy files into an existing PaperRead data directory."""
    dst.mkdir(parents=True, exist_ok=True)
    for item in src.iterdir():
        target = dst / item.name
        if item.is_dir() and not item.is_symlink():
            if target.exists() and target.is_dir() and not target.is_symlink():
                _merge_legacy_tree(item, target)
            elif not target.exists():
                shutil.copytree(item, target, symlinks=True)
            continue
        if not target.exists():
            shutil.copy2(item, target, follow_symlinks=False)


def load() -> dict:
    cfg = _merge(DEFAULTS, _saved())
    lib = os.environ.get("EASYREAD_LIBRARY") or os.environ.get("COREAD_LIBRARY")
    if lib:  # 測試或多庫時暫時指定文獻庫
        cfg["library_dir"] = lib
    return cfg


def temp_library() -> bool:
    return bool(os.environ.get("EASYREAD_LIBRARY") or os.environ.get("COREAD_LIBRARY"))


write_lock = RLock()


def save(patch: dict) -> dict:
    with write_lock:
        cfg = _merge(_merge(DEFAULTS, _saved()), patch)
        write_json_atomic(CONFIG_PATH, cfg)
        return load()


def with_key(o: dict) -> dict:
    """頁面提交的 openai 設定 → 要存的樣子。每家服務商的 Key 分開存（keys[預設]），換來換去不用重填；
    頁面發回來的打碼 Key 或空 Key 表示不改。"""
    cur = load()["openai"]
    o = dict(o)
    key = o.pop("api_key", None)
    preset = o.get("preset", cur.get("preset")) or ""
    keys = dict(cur.get("keys") or {})
    if cur.get("api_key") and not keys:  # 舊設定只有一個 Key
        keys[cur.get("preset") or ""] = cur["api_key"]
    if key and not key.startswith("••••"):
        keys[preset] = key.strip()
    o["keys"] = keys
    o["api_key"] = keys.get(preset, "")
    return o


def with_mineru_token(m: dict) -> dict:
    """保留未修改的打碼 MinerU Token；只有提交新 Token 時才覆蓋。"""
    cur = load().get("mineru") or {}
    out = dict(m)
    out.pop("has_token", None)
    if "token" in out:
        tok = str(out.get("token") or "").strip()
        if tok.startswith("••••"):
            out["token"] = cur.get("token", "")
        else:
            out["token"] = tok
    return out


def public(cfg: dict) -> dict:
    """給頁面看的設定：金鑰只露後四位。"""
    out = copy.deepcopy(cfg)
    key = out["openai"].get("api_key") or ""
    out["openai"]["api_key"] = ("••••" + key[-4:]) if key else ""
    out["openai"]["has_key"] = bool(key)
    out["openai"]["saved_keys"] = [k for k, v in (out["openai"].pop("keys", None) or {}).items() if v]
    m = out.setdefault("mineru", copy.deepcopy(DEFAULTS["mineru"]))
    mtok = str(m.get("token") or "")
    m["token"] = ("••••" + mtok[-4:]) if mtok else ""
    m["has_token"] = bool(mtok)
    return out


def library_dir(cfg: dict | None = None) -> Path:
    p = Path((cfg or load())["library_dir"])
    p.mkdir(parents=True, exist_ok=True)
    return p
