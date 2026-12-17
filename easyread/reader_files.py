"""閱讀頁檔案準備：定位與小圖預熱，參與文獻庫遷移的在途操作計數。"""
from __future__ import annotations

import sys
import threading
from pathlib import Path

from . import foreground, pdfwork
from .log import log

_warming: set[str] = set()


def refresh_layout(ws) -> None:
    if (ws.load("job") or {}).get("state") in ("queued", "running"):
        return
    try:
        pdfwork.refresh_layout(ws.root)
    except Exception:  # noqa: BLE001
        log.exception("重算原頁定位失敗 %s", ws.root)
    try:
        from . import links
        links.refresh(ws)
    except Exception:  # noqa: BLE001
        log.exception("恢復連結失敗 %s", ws.root)


def warm(root: Path, gate=None) -> None:
    if str(root) in _warming or (root / "pages" / f"w{pdfwork.PANEL_WIDTH}").exists() and \
            len(list((root / "pages" / f"w{pdfwork.PANEL_WIDTH}").glob("*.webp"))) >= len(list((root / "pages").glob("page-*.webp"))):
        return
    if gate:
        gate.begin()  # 線上程啟動前登記，避免請求結束到後臺啟動之間的遷移空檔。
    _warming.add(str(root))

    def run():
        try:
            pdfwork.warm_variants(root)
        except Exception:  # noqa: BLE001
            log.exception("生成面板圖失敗 %s", root)
        finally:
            _warming.discard(str(root))
            if gate:
                gate.end()
    try:
        threading.Thread(target=run, daemon=True).start()
    except Exception:
        _warming.discard(str(root))
        if gate:
            gate.end()
        raise


def reveal(path: Path):
    import subprocess
    if sys.platform.startswith("win"):
        foreground.open_folder(str(path))
    elif sys.platform == "darwin":
        subprocess.Popen(["open", str(path)])
    else:
        subprocess.Popen(["xdg-open", str(path)])
