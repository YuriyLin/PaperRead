import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from easyread import config


class LegacyHomeMigrationTest(unittest.TestCase):
    def run_migration(self, root: Path) -> tuple[Path, Path]:
        legacy = root / "EasyRead"
        current = root / "PaperRead"
        with mock.patch.object(config, "_SOURCE_MODE", False), \
                mock.patch.object(config, "HOME", current), \
                mock.patch.object(config, "LEGACY_HOME", legacy), \
                mock.patch.dict(os.environ, {"EASYREAD_HOME": ""}, clear=False):
            config._migrate_legacy_home()
        return legacy, current

    def test_merges_when_desktop_created_new_home_first(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            legacy = root / "EasyRead"
            current = root / "PaperRead"
            (legacy / "library" / "paper-old").mkdir(parents=True)
            (legacy / "library" / "paper-old" / "item.json").write_text("old", encoding="utf-8")
            (legacy / "config.json").write_text(json.dumps({"engine": "codex"}), encoding="utf-8")
            (current / "library" / "paper-new").mkdir(parents=True)
            (current / "library" / "paper-new" / "item.json").write_text("new", encoding="utf-8")

            self.run_migration(root)

            self.assertEqual((current / "library" / "paper-old" / "item.json").read_text(encoding="utf-8"), "old")
            self.assertEqual((current / "library" / "paper-new" / "item.json").read_text(encoding="utf-8"), "new")
            self.assertTrue((current / "config.json").exists())
            self.assertTrue(legacy.exists())

    def test_renames_when_new_home_does_not_exist(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            legacy = root / "EasyRead"
            (legacy / "library").mkdir(parents=True)
            (legacy / "library" / "paper-old").mkdir()

            self.run_migration(root)

            self.assertFalse(legacy.exists())
            self.assertTrue((root / "PaperRead" / "library" / "paper-old").exists())


class RetiredServiceTest(unittest.TestCase):
    def test_saved_cards_keep_their_own_address_model_and_key(self):
        """Cards of a removed service must not fall back to the address of another service."""
        from easyread import chat_models
        saved = {"engine": "openai",
                 "openai": {"preset": "deepseek", "base_url": "https://api.deepseek.com", "model": "deepseek-flash", "keys": {"zhipu": "zk", "deepseek": "dk"}},
                 "chat": {"default": "z", "models": [{"id": "z", "engine": "openai", "preset": "zhipu", "model": "glm-5.3"},
                                                     {"id": "k", "engine": "openai", "preset": "moonshot", "model": ""},
                                                     {"id": "q", "engine": "openai", "preset": "dashscope", "model": "m", "base_url": "https://own.example/v1"}]}}
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "config.json"
            path.write_text(json.dumps(saved), encoding="utf-8")
            with mock.patch.object(config, "CONFIG_PATH", path), mock.patch.object(config, "_migrate_legacy_home"):
                cfg = config.load()
        got = {}
        for card in ("z", "k", "q"):
            o = chat_models.engine_cfg(cfg, card)[0]["openai"]
            got[card] = (o["base_url"], o["model"], o["api_key"])
        self.assertEqual(got, {"z": ("https://open.bigmodel.cn/api/paas/v4", "glm-5.3", "zk"),
                               "k": ("https://api.moonshot.cn/v1", "kimi-k3", ""),
                               "q": ("https://own.example/v1", "m", "")})
        self.assertEqual(cfg["openai"]["base_url"], "https://api.deepseek.com")


if __name__ == "__main__":
    unittest.main()
