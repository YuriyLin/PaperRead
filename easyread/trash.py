"""回收站：刪掉的論文整個資料夾挪到 文獻庫/.trash/<id>-<時間>，可以恢復、徹底刪除、清空。"""
from __future__ import annotations

import json
import os
import re
import shutil
import stat
import sys
import time
from datetime import datetime
from pathlib import Path

from .i18n import tr
from .store import read_json

_NAME = re.compile(r"^([0-9a-f]{12})-(\d{14})$")


def _rmtree(p: Path, waits=(0.5, 1, 2)) -> None:
    """刪整個資料夾。Windows 上只讀檔案先去掉只讀再刪；OneDrive 等同步盤正在同步時會短暫佔住檔案（WinError 5），等一下再試。"""
    def writable(func, path, *_):
        os.chmod(path, stat.S_IWRITE)
        func(path)
    hook = {"onexc": writable} if sys.version_info >= (3, 12) else {"onerror": writable}
    for wait in (*waits, None):
        try:
            shutil.rmtree(p, **hook)
            return
        except PermissionError:
            if wait is None:
                raise
            time.sleep(wait)


def _dir(root: Path) -> Path:
    return root / ".trash"


def _entry(root: Path, name: str) -> Path:
    if not _NAME.match(name or ""):
        raise ValueError(tr("回收站裡沒有這一項"))
    p = _dir(root) / name
    if not p.is_dir():
        raise ValueError(tr("回收站裡沒有這一項"))
    return p


def items(root: Path) -> list[dict]:
    out = []
    for p in _dir(root).glob("*") if _dir(root).is_dir() else []:
        m = _NAME.match(p.name)
        if not m or not p.is_dir():
            continue
        try:
            meta = (read_json(p / "paper.json", {}) or {}).get("meta", {})
        except (UnicodeError, json.JSONDecodeError):
            # The library also counts these entries during startup. A damaged
            # deleted paper must not block the active library or restoration.
            meta = {"title_en": m.group(1)}
        out.append({"name": p.name, "id": m.group(1), "title_zh": meta.get("title_zh", ""), "title_en": meta.get("title_en", ""),
                    "authors": meta.get("authors", ""), "deleted": datetime.strptime(m.group(2), "%Y%m%d%H%M%S").isoformat(timespec="seconds")})
    return sorted(out, key=lambda x: x["deleted"], reverse=True)


def restore(root: Path, name: str) -> str:
    src = _entry(root, name)
    pid = _NAME.match(name).group(1)
    if (root / pid).exists():
        raise ValueError(tr("文獻庫裡已經有這篇論文了（可能後來又匯入過一次）"))
    shutil.move(str(src), root / pid)
    return pid


def purge(root: Path, name: str) -> int:
    """徹底刪掉回收站裡的一篇。"""
    _rmtree(_entry(root, name))
    return 1


def empty(root: Path) -> int:
    """清空回收站，返回刪掉了幾篇。"""
    targets = [p for p in _dir(root).glob("*") if p.is_dir() and _NAME.match(p.name)] if _dir(root).is_dir() else []
    for p in targets:
        _rmtree(p)
    return len(targets)
