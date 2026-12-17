"""檢查新版本：版本號比較、一天只問一次、沒網不報錯、關掉後不聯網。  python -m unittest tests.test_updates"""
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from easyread import config, updates


class UpdatesTest(unittest.TestCase):
    def setUp(self):
        self.home = Path(tempfile.mkdtemp())
        self.patches = [mock.patch.object(config, "HOME", self.home), mock.patch.object(config, "CONFIG_PATH", self.home / "config.json")]
        self.patches.append(mock.patch.object(updates, "REPO", "example/research-os"))
        for p in self.patches:
            p.start()
        config.save({"check_updates": True})
        self.calls = 0

    def tearDown(self):
        for p in self.patches:
            p.stop()

    def fake(self, tag="v9.0.0", fail=False):
        def fetch():
            self.calls += 1
            if fail:
                raise OSError("沒網")
            return {"latest": tag.lstrip("v"), "url": "https://example/r", "notes": "- 新功能", "published": "2026-10-02T00:00:00Z"}
        return mock.patch.object(updates, "_fetch", fetch)

    def test_compare(self):
        self.assertTrue(updates.newer("1.2.10", "1.2.9"))
        self.assertTrue(updates.newer("v1.3.0", "1.2.5"))
        self.assertFalse(updates.newer("1.2.5", "1.2.5"))
        self.assertFalse(updates.newer("1.2.4", "1.2.5"))
        self.assertFalse(updates.newer("", "1.2.5"))

    def test_asks_once_a_day(self):
        with self.fake():
            u = updates.check()
            updates.check()
        self.assertTrue(u["newer"])
        self.assertEqual(u["latest"], "9.0.0")
        self.assertEqual(self.calls, 1)
        with self.fake():
            updates.check(force=True)
        self.assertEqual(self.calls, 2)

    def test_offline_is_quiet(self):
        with self.fake(fail=True):
            u = updates.check()
        self.assertFalse(u["newer"])
        self.assertEqual(self.calls, 1)

    def test_disabled_does_not_ask(self):
        config.save({"check_updates": False})
        with self.fake():
            u = updates.check()
            self.assertEqual(self.calls, 0)
            self.assertFalse(u["enabled"])
            updates.check(force=True)  # 手動檢查照樣問
        self.assertEqual(self.calls, 1)

    def test_unconfigured_fork_never_checks_upstream_even_when_forced(self):
        with mock.patch.object(updates, "REPO", ""), self.fake():
            u = updates.check(force=True)
        self.assertFalse(u["enabled"])
        self.assertFalse(u["newer"])
        self.assertEqual(self.calls, 0)

    def test_release_page_fallback_when_api_fails(self):
        class FakeResp:
            def __init__(self, url):
                self._url = url
            def __enter__(self):
                return self
            def __exit__(self, *a):
                return False
            def geturl(self):
                return self._url

        reqs = []
        def fake_urlopen(req, timeout=8):
            reqs.append((req.full_url, req.get_method()))
            if "api.github.com" in req.full_url:
                raise OSError("rate limited")
            return FakeResp("https://github.com/example/research-os/releases/tag/v2.1.0")

        with mock.patch.object(updates, "API", "https://api.github.com/repos/example/research-os/releases/latest"), \
             mock.patch.object(updates, "RELEASES", "https://github.com/example/research-os/releases"), \
             mock.patch.object(updates.http, "urlopen", side_effect=fake_urlopen):
            res = updates._fetch()
        self.assertEqual(res["latest"], "2.1.0")
        self.assertEqual(res["url"], "https://github.com/example/research-os/releases/tag/v2.1.0")
        self.assertEqual(reqs[1], ("https://github.com/example/research-os/releases/latest", "HEAD"))

    def test_release_page_fallback_rejects_unexpected_url(self):
        class FakeResp:
            def __enter__(self): return self
            def __exit__(self, *a): return False
            def geturl(self): return "https://evil.example/tag/v9.9.9"

        def fake_urlopen(req, timeout=8):
            if "api.github.com" in req.full_url:
                raise ValueError("bad json")
            return FakeResp()

        with mock.patch.object(updates, "API", "https://api.github.com/repos/example/research-os/releases/latest"), \
             mock.patch.object(updates, "RELEASES", "https://github.com/example/research-os/releases"), \
             mock.patch.object(updates.http, "urlopen", side_effect=fake_urlopen):
            with self.assertRaises(ValueError):
                updates._fetch()


if __name__ == "__main__":
    unittest.main()
