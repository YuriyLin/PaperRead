"""同步目錄中的裝置佔用提醒；它不是跨裝置互斥鎖。"""
from __future__ import annotations

import os
import socket
import threading
import time
from datetime import datetime
from pathlib import Path
from uuid import uuid4

from .log import log
from .store import now_iso, read_json, write_json_atomic


class LibraryMarker:
    def __init__(self, root: Path):
        self.path = root / ".easyread-lock.json"
        self.host, self.pid = socket.gethostname(), os.getpid()
        self.owner = uuid4().hex
        self.other = {}
        self.stopped = threading.Event()
        self.thread = None

    def _read(self):
        try:
            data = read_json(self.path, {})
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    def other_device(self) -> str:
        data = self._read()
        if data.get("host") and data.get("host") != self.host:
            self.other = data
        try:
            at = datetime.fromisoformat(self.other.get("at", "")).timestamp()
            return str(self.other["host"]) if -60 <= time.time() - at < 180 else ""
        except (ValueError, TypeError, KeyError):
            return ""

    def refresh(self):
        self.other_device()  # 寫自身心跳之前，記下另一臺電腦的近期心跳。
        write_json_atomic(self.path, {"host": self.host, "pid": self.pid, "at": now_iso(), "owner": self.owner})

    def start(self):
        def run():
            while not self.stopped.wait(60):
                try:
                    self.refresh()
                except OSError:
                    log.exception("更新文獻庫裝置標記失敗")
        try:
            self.refresh()
        except OSError:
            log.exception("寫入文獻庫裝置標記失敗")
        self.thread = threading.Thread(target=run, daemon=True)
        self.thread.start()

    def close(self):
        self.stopped.set()
        if self.thread:
            self.thread.join(timeout=2)
        if self._read().get("owner") == self.owner:
            try:
                self.path.unlink(missing_ok=True)
            except OSError:
                log.exception("移除文獻庫裝置標記失敗")
