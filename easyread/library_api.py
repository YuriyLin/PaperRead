"""雲文獻庫介面與遷移寫入閘門；切換後保持舊庫只讀，直到後端重啟。"""
from __future__ import annotations

import threading
from contextlib import contextmanager
from urllib.parse import unquote, urlparse

from . import cloudlib, config
from .cloudlib_lock import LibraryMarker
from .i18n import tr


class LibraryLocation:
    def __init__(self, app):
        self.app = app
        self.lock = threading.RLock()
        self.active = 0
        self.status = "idle"
        self.marker = LibraryMarker(app.lib.root)

    def _error(self):
        return ValueError(tr("文獻庫正在遷移，請稍後再試") if self.status == "moving"
                          else tr("文獻庫位置已更改，請重啟 PaperRead 後再修改"))

    def begin(self):
        with self.lock:
            if self.status != "idle":
                raise self._error()
            self.active += 1

    def end(self):
        with self.lock:
            self.active -= 1

    @contextmanager
    def request(self, method: str, raw_path: str):
        path = unquote(urlparse(raw_path).path)
        protected = method == "POST" and path not in ("/api/shutdown", "/api/presence/keep")
        if method in ("GET", "HEAD"):
            protected = path.startswith(("/read/", "/p/")) or (path.startswith("/api/p/") and not path.endswith("/versions"))
        entered = False
        if protected:
            with self.lock:
                # 重啟前閱讀介面繼續提供只讀資料；_get 不再做 state/圖片的惰性寫入。
                if self.status == "restart_required" and method in ("GET", "HEAD"):
                    protected = False
                else:
                    self.begin()
                    entered = True
        try:
            yield
        finally:
            if entered:
                self.end()

    def enter_page(self):
        with self.lock:
            if self.status == "moving":
                raise self._error()
            if self.app.presence:
                self.app.presence.enter()

    def _busy(self):
        # Jobs.bulk.get() 與登記 cancels 之間有短暫空檔；持久 job 狀態也必須核對。
        mig = getattr(self.app, "bulk", None)  # 正在從 Zotero 遷移或匯入資料夾
        return self.app.jobs.busy() or bool(mig and mig.busy()) or any((ws.load("job") or {}).get("state") in ("queued", "running")
                                           for ws in self.app.lib.all())

    def move(self, body: dict) -> dict:
        with self.lock:
            if self.status != "idle":
                raise self._error()
            if config.temp_library():
                raise ValueError(tr("臨時文獻庫不能更改位置"))
            if self._busy():
                raise ValueError(tr("還有翻譯或 AI 任務在執行，請等任務結束再更改文獻庫位置"))
            presence = self.app.presence
            if presence:
                with presence.lock:
                    if presence.pages > 1:
                        raise ValueError(tr("請先儲存並關閉其他閱讀頁或文獻庫視窗，再更改文獻庫位置"))
            if self.active:
                raise ValueError(tr("文獻庫仍在儲存或生成頁面，請稍後再試"))
            self.status = "moving"
        try:
            result = cloudlib.move(self.app.lib.root, body.get("path", ""), body.get("mode", ""))
            with self.lock:
                self.status = "restart_required"
            return result
        finally:
            with self.lock:
                if self.status == "moving":
                    self.status = "idle"

    def location(self) -> dict:
        current = cloudlib.inspect(self.app.lib.root, exact=True)
        candidates = []
        for candidate in cloudlib.detect():
            try:
                candidates.append({**candidate, **cloudlib.inspect(candidate["path"])})
            except cloudlib.Incomplete as e:
                candidates.append({**candidate, **incomplete(e)})
            except (ValueError, OSError):
                continue
        return {**current, "path": str(self.app.lib.root), "temp": config.temp_library(), "candidates": candidates,
                "library_status": self.status, "moving": self.status == "moving",
                "restart_required": self.status == "restart_required"}

    def shutdown(self):
        with self.lock:
            if self.status == "moving" or self.active or self._busy():
                raise ValueError(tr("文獻庫仍有操作未完成，請稍後再重啟"))
            self.status = "restart_required"
            stop = getattr(self.app, "shutdown", None)
            if not stop:
                raise ValueError(tr("當前服務無法自動重啟，請關閉後重新開啟"))
            self.marker.close()
            threading.Thread(target=stop, daemon=True).start()
        return {"ok": True}


def incomplete(e: "cloudlib.Incomplete") -> dict:
    """沒搬完的目標：不報錯，交給頁面顯示“清理”按鈕。"""
    return {"path": e.path, "exists": True, "writable": False, "papers": 0, "bytes": 0, "incomplete": str(e)}


def inspect(body: dict) -> dict:
    try:
        return cloudlib.inspect(body.get("path", ""))
    except cloudlib.Incomplete as e:
        return incomplete(e)


def get(app, path: str):
    return None


def post(app, path: str, body: dict):
    if path == "/api/library/inspect":
        return inspect(body)
    if path == "/api/library/pick-folder":  # 瀏覽器版：後端彈系統的選資料夾視窗
        from .folder_pick import pick
        chosen = pick(str(body.get("title") or "")[:100] or tr("選擇放文獻庫的資料夾"))
        return {"supported": chosen is not None, "path": chosen or ""}
    if path == "/api/library/cleanup":
        return cloudlib.cleanup(body.get("path", ""), app.lib.root)
    if path == "/api/library/move":
        return app.location.move(body)
    if path == "/api/library/reveal":
        from .reader_files import reveal
        reveal(app.lib.root)
        return {"ok": True}
    if path == "/api/shutdown":
        return app.location.shutdown()
    return None


POST = {"/api/shutdown", "/api/library/pick-folder"}
