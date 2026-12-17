"""Tests for concurrent write_json_atomic temp naming and HTTP listen backlog."""
import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

from easyread import launch, store


class AtomicWriteAndBacklogTest(unittest.TestCase):
    def test_write_json_atomic_uses_unique_temp_filenames_under_concurrency(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "state.json"
            seen_tmps: set[str] = set()
            real_replace = store.os.replace
            lock = threading.Lock()

            def recording_replace(src, dst):
                res = real_replace(src, dst)
                with lock:
                    seen_tmps.add(Path(src).name)
                return res

            errors: list[BaseException] = []

            def worker(idx: int):
                try:
                    store.write_json_atomic(target, {"worker": idx})
                except BaseException as exc:  # pragma: no cover
                    errors.append(exc)

            with mock.patch.object(store.time, "monotonic_ns", return_value=123), \
                 mock.patch.object(store.os, "replace", side_effect=recording_replace):
                threads = [threading.Thread(target=worker, args=(i,)) for i in range(16)]
                for t in threads:
                    t.start()
                for t in threads:
                    t.join()

            self.assertEqual(errors, [])
            self.assertEqual(len(seen_tmps), 16)
            self.assertIn("worker", json.loads(target.read_text(encoding="utf-8")))

    def test_server_listen_backlog_at_least_64(self):
        self.assertGreaterEqual(launch._Server.request_queue_size, 64)


if __name__ == "__main__":
    unittest.main()
