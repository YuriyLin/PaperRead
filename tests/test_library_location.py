import tempfile
import threading
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from easyread.cloudlib_lock import LibraryMarker
from easyread.library import Library
from easyread.library_api import LibraryLocation
from easyread.store import write_json_atomic


class LibraryLocationTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.stopped = threading.Event()
        self.app = SimpleNamespace(lib=Library(self.root), jobs=SimpleNamespace(busy=lambda: False), presence=None,
                                   shutdown=self.stopped.set)
        self.app.location = self.location = LibraryLocation(self.app)

    def test_shutdown_waits_for_writes_and_jobs_then_blocks_new_writes(self):
        with self.location.request("POST", "/api/p/paper001/ops"), self.assertRaises(ValueError):
            self.location.shutdown()
        self.app.jobs.busy = lambda: True
        with self.assertRaises(ValueError):
            self.location.shutdown()
        self.app.jobs.busy = lambda: False
        self.assertFalse(self.stopped.is_set())
        self.assertEqual(self.location.shutdown(), {"ok": True})
        self.assertTrue(self.stopped.wait(2))
        with self.assertRaises(ValueError), self.location.request("POST", "/api/import"):
            pass
        with self.location.request("GET", "/api/p/paper001/state"):
            pass

    def test_marker_recent_other_host_and_owned_cleanup(self):
        marker = LibraryMarker(self.root)
        for minutes, expected in ((2, "other-pc"), (10, "")):
            write_json_atomic(marker.path, {"host": "other-pc", "pid": 123,
                "at": (datetime.now(timezone.utc) - timedelta(minutes=minutes)).isoformat()})
            self.assertEqual(marker.other_device(), expected)
        marker.refresh()
        marker.close()
        self.assertFalse(marker.path.exists())
        write_json_atomic(marker.path, {"owner": "someone-else"})
        marker.close()
        self.assertTrue(marker.path.exists())

    def test_get_cannot_shut_down_and_removed_routes_are_gone(self):
        from easyread.server import Handler
        handler = Handler.__new__(Handler)
        handler.app = self.app
        handler._json = Mock()
        with patch("easyread.library_api.post") as post:
            for path in ("/api/shutdown", "/api/library/move", "/api/library/chats"):
                handler.path = path
                handler._get()
                self.assertEqual(handler._json.call_args.args[0], 404)
            post.assert_not_called()


if __name__ == "__main__":
    unittest.main()
