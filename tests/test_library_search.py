import json
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from easyread import chat, chat_store, engines, library_search, passage_search, usage
from easyread.library import Library


class LibrarySearchTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="er-libsearch-"))
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        # Keep the search index out of the real data folder.
        state = Path(tempfile.mkdtemp(prefix="er-libsearch-state-"))
        self.addCleanup(shutil.rmtree, state, ignore_errors=True)
        state_dir = mock.patch("easyread.research.index.state_dir", return_value=state)
        state_dir.start()
        self.addCleanup(state_dir.stop)
        self.lib = Library(self.root)
        self._make_paper("paper-1", "Quantum Hardware Scaling", ["hw"], [
            {"id": "b1", "type": "para", "en": "Cryogenic CMOS controllers reduce wiring overhead.", "zh": "低溫 CMOS 控制器可減少佈線開銷。"},
            {"id": "b2", "type": "para", "en": "Thermal budget stays below two milliwatts.", "zh": "熱預算維持在兩毫瓦以下。"},
        ])
        self._make_paper("paper-2", "Compiler Passes for Entanglement", ["compiler"], [
            {"id": "c1", "type": "para", "en": "Qubit routing minimizes SWAP gate count across topologies.", "zh": "量子位元路由可減少跨拓撲 SWAP 閘數量。"},
        ])
        self._make_paper("paper-3", "Empty Index Entry", ["hw"], [])

    def _make_paper(self, pid, title, tags, blocks):
        d = self.root / pid
        d.mkdir(parents=True, exist_ok=True)
        (d / "paper.json").write_text(json.dumps({
            "meta": {"title_en": title},
            "blocks": blocks,
        }), encoding="utf-8")
        (d / "item.json").write_text(json.dumps({"tags": tags}), encoding="utf-8")

    def test_passage_index_ranks_and_tracks_unindexed(self):
        rows, empty = self.lib.passage_index.snapshot(self.lib)
        self.assertEqual(empty, 1)
        hits = passage_search.rank(rows, "wiring SWAP")
        self.assertEqual([h["paper"] for h in hits], ["paper-1", "paper-2"])

    def test_retrieve_manual_scope_reports_missing_and_formats_evidence(self):
        meter = usage.Meter("openai")
        found = library_search.retrieve(self.lib, self.lib.passage_index, {"papers": ["paper-1", "paper-3"]}, "wiring", {"engine": "openai"}, self.root, meter)
        self.assertEqual([s["paper"] for s in found["sources"]], ["paper-1"])
        self.assertEqual(found["missing"], ["Empty Index Entry"])
        prompt_text = library_search.evidence_prompt(found)
        self.assertIn("Quantum Hardware Scaling", prompt_text)
        self.assertIn("Empty Index Entry", prompt_text)

    def test_retrieve_expands_keywords_when_auto_scope_has_no_lexical_match(self):
        meter = usage.Meter("openai")
        cfg = {"engine": "openai"}
        with mock.patch.object(engines, "run", return_value="cryogenic CMOS wiring") as run:
            found = library_search.retrieve(self.lib, self.lib.passage_index, {"category": "hw"}, "cooling electronics", cfg, self.root, meter)
        run.assert_called_once()
        self.assertEqual(found["sources"][0]["paper"], "paper-1")

    def test_chat_prompt_evidence_and_chat_store_sources(self):
        ws = self.lib.ws("paper-1")
        out = chat.prompt(ws, [{"role": "user", "content": "比較結論"}], None, "", "openai", evidence="EVIDENCE")
        self.assertIn("EVIDENCE", out)
        self.assertIn("比較結論", out)
        saved = chat_store.append(ws, "t1", {"content": "Q", "library_scope": {"papers": ["paper-1"]}}, "Ans [1]", "m", "Model",
                                  sources=[{"paper": "paper-1", "title": "Quantum", "anchor": "b1", "text": "Cryo"}], missing=[])
        self.assertEqual(saved["sources"][0]["anchor"], "b1")


if __name__ == "__main__":
    unittest.main()
