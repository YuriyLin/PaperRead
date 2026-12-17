"""找 Zotero 的資料目錄（放 zotero.sqlite 和 storage/ 的地方）。

預設在 ~/Zotero；使用者在 Zotero 設定裡改過的話，寫在 Zotero 配置目錄的 prefs.js 裡（extensions.zotero.dataDir）。
“連結到檔案”的附件可能存成相對路徑 attachments:xxx，相對的是 prefs.js 裡的 extensions.zotero.baseAttachmentPath。"""
from __future__ import annotations

import os
import re
import sys
from pathlib import Path

from ..i18n import tr

DB = "zotero.sqlite"


def _profile_roots() -> list[Path]:
    home = Path.home()
    if sys.platform == "win32":
        appdata = os.environ.get("APPDATA")
        return [Path(appdata) / "Zotero" / "Zotero" / "Profiles"] if appdata else []
    if sys.platform == "darwin":
        return [home / "Library" / "Application Support" / "Zotero" / "Profiles"]
    return [home / ".zotero" / "zotero"]


def _pref(text: str, name: str) -> str:
    m = re.search(r'user_pref\("' + re.escape(name) + r'",\s*"((?:[^"\\]|\\.)*)"\);', text)
    return re.sub(r"\\(.)", lambda e: e.group(1), m.group(1)) if m else ""  # prefs.js 只轉義反斜槓和引號


def _prefs() -> list[dict]:
    """每個 Zotero 配置裡寫的 dataDir 和 baseAttachmentPath。"""
    out = []
    for root in _profile_roots():
        for prefs in root.glob("*/prefs.js") if root.is_dir() else []:
            try:
                text = prefs.read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            out.append({"data_dir": _pref(text, "extensions.zotero.dataDir"),
                        "base": _pref(text, "extensions.zotero.baseAttachmentPath")})
    return out


def candidates() -> list[dict]:
    """可能的資料目錄：[{path, base}]，有 zotero.sqlite 的才算；base 是相對附件的根目錄（不知道就空）。"""
    found: dict[str, dict] = {}
    prefs = _prefs()
    base = next((p["base"] for p in prefs if p["base"]), "")
    for d in [p["data_dir"] for p in prefs if p["data_dir"]] + [str(Path.home() / "Zotero")]:
        path = Path(d)
        if (path / DB).is_file() and str(path) not in found:
            found[str(path)] = {"path": str(path), "base": base}
    return list(found.values())


def resolve(path: str) -> Path:
    """使用者給的路徑：可以是資料目錄，也可以直接是 zotero.sqlite 檔案。"""
    p = Path(path).expanduser()
    if p.is_file() and p.name.endswith(".sqlite"):
        p = p.parent
    if not (p / DB).is_file():
        raise ValueError(tr("這個資料夾裡沒有 Zotero 的資料庫（{db}）：{path}", db=DB, path=str(p)))
    return p
