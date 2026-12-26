"""Library write gate used while the backend shuts down, and the folder picker for the browser version."""
from __future__ import annotations

import threading
from contextlib import contextmanager
from urllib.parse import unquote, urlparse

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
        return ValueError(tr("PaperRead 正在關閉，請重新開啟後再修改"))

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
            if self.app.presence:
                self.app.presence.enter()

    def _busy(self):
        # Jobs.bulk.get() 與登記 cancels 之間有短暫空檔；持久 job 狀態也必須核對。
        mig = getattr(self.app, "bulk", None)  # 正在從 Zotero 遷移或匯入資料夾
        return self.app.jobs.busy() or bool(mig and mig.busy()) or any((ws.load("job") or {}).get("state") in ("queued", "running")
                                           for ws in self.app.lib.all())

    def shutdown(self):
        with self.lock:
            if self.active or self._busy():
                raise ValueError(tr("文獻庫仍有操作未完成，請稍後再重新啟動"))
            self.status = "restart_required"
            stop = getattr(self.app, "shutdown", None)
            if not stop:
                raise ValueError(tr("目前的服務無法自動重新啟動，請關閉後重新開啟"))
            self.marker.close()
            threading.Thread(target=stop, daemon=True).start()
        return {"ok": True}


def post(app, path: str, body: dict):
    if path == "/api/library/pick-folder":  # 瀏覽器版：後端彈系統的選資料夾視窗
        from .folder_pick import pick
        chosen = pick(str(body.get("title") or "")[:100] or tr("選擇放文獻庫的資料夾"))
        return {"supported": chosen is not None, "path": chosen or ""}
    if path == "/api/shutdown":
        return app.location.shutdown()
    return None


POST = {"/api/shutdown", "/api/library/pick-folder"}
