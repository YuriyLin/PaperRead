"""Quotes given as evidence are compared with the paper itself.  python -m unittest tests.test_quotes"""
import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from easyread import planning_store, research_v2
from easyread.library import Library
from easyread.research import matrix, quotes
from easyread.store import Workspace

BLOCKS = [
    {"id": "b1", "type": "para", "page": 1, "en": "We propose a **sparse** routing method [12, 13] that does not im- prove BLEU by more than 28.4 points (p < 0.05). ‖ It costs 1,000 steps."},
    {"id": "b2", "type": "table", "page": 2, "head": [["Model", "BLEU"]], "rows": [["Transformer", "-5.3"], ["Base", "41.8"]]},
    {"id": "b3", "type": "para", "page": 3, "en": "The gradient is computed for every layer and then the"},
    {"id": "b4", "type": "para", "page": 4, "en": "weights are updated in one step with Adam. Range 0.25–0.30.", "zh": "權重以 Adam 一步更新完成，範圍很小。"},
    {"id": "b5", "type": "para", "page": 5, "zh": "我們的方法在三個資料集上都優於基準。"},
    {"id": "b6", "type": "references", "page": 6, "en": "Vaswani et al. Attention is all you need."},
]


def seed(lib, pid, blocks=BLOCKS):
    root = lib.root / pid
    root.mkdir()
    ws = Workspace(root)
    (root / "paper.json").write_text(json.dumps({"meta": {"title_en": "Paper " + pid}, "blocks": blocks}, ensure_ascii=False), encoding="utf-8")
    (root / "item.json").write_text("{}", encoding="utf-8")
    return ws


class QuoteTests(unittest.TestCase):
    def setUp(self):
        self.passages = quotes.Passages(BLOCKS)

    def expect(self, cited, quote, block, state):
        with self.subTest(quote=quote):
            self.assertEqual(self.passages.resolve(cited, quote), (block, state))

    def test_layout_differences_do_not_matter(self):
        for cited, quote in (
            ("b1", "We propose a sparse routing method that does not improve BLEU by more than 28.4 points (p < 0.05)."),
            ("b1", "sparse routing method [12, 13]"), ("b1", "28.4"), ("b1", "costs 1000 steps"),
            ("b2", "Transformer | -5.3"), ("b2", "−5.3"), ("b4", "0.30"), ("b4", "0.25-0.30"), ("b5", "三個資料集"),
        ):
            self.expect(cited, quote, cited, quotes.FOUND)

    def test_changed_words_numbers_and_signs_are_missing(self):
        for cited, quote in (
            ("b1", "does improve BLEU by more than 28.4 points"), ("b1", "does not improve BLEU by more than 2.84 points"),
            ("b1", "does not improve BLEU by more than 28"), ("b1", "8.4"), ("b1", "(p > 0.05)"), ("b1", "sparse routing method [12, 14]"),
            ("b1", "art"), ("b2", "5.3"), ("b4", "-0.30"), ("b4", "權重以 Adam 一步更新完成"),
            ("b6", "Attention is all you need"),
        ):
            self.expect(cited, quote, cited, quotes.MISSING)

    def test_shortened_quote_needs_every_piece_in_order(self):
        self.expect("b1", "We propose a sparse routing … costs 1,000 steps", "b1", quotes.FOUND)
        self.expect("b1", "costs 1,000 steps ... We propose a sparse routing", "b1", quotes.MISSING)

    def test_quote_from_another_block_moves_there(self):
        self.expect("b4", "We propose a sparse routing method", "b1", quotes.FOUND)
        self.expect("b4", "41.8", "b4", quotes.MISSING)  # too short to look for elsewhere

    def test_sentence_running_over_a_page_break(self):
        for cited in ("b3", "b4"):
            self.expect(cited, "for every layer and then the weights are updated in one step", cited, quotes.FOUND)
        self.expect("b5", "for every layer and then the weights are updated in one step", "b5", quotes.MISSING)

    def test_author_year_citations_may_be_left_out_but_not_invented(self):
        passages = quotes.Passages([{"id": "x", "page": 1, "en": "Masks come from SAM2 [Ravi et al., 2024]. Our update (Lee, 2023b; Kim et al., 2022) runs in one pass [7] (2024 edition)."}])
        for quote, state in (
            ("Masks come from SAM2. Our update runs in one pass", quotes.FOUND),
            ("Masks come from SAM2 [Ravi et al., 2024]. Our update runs in one pass", quotes.FOUND),
            ("Masks come from SAM2 [Kirillov et al., 2023]. Our update runs in one pass", quotes.MISSING),
            ("Our update runs in one pass [8]", quotes.MISSING), ("runs in one pass (2024 edition)", quotes.FOUND),
            ("runs in two pass", quotes.MISSING),
        ):
            with self.subTest(quote=quote):
                self.assertEqual(passages.resolve("x", quote)[1], state)

    def test_no_quote_is_not_a_confirmation(self):
        self.expect("b1", "", "b1", quotes.NO_QUOTE)
        self.expect("b1", "…", "b1", quotes.NO_QUOTE)

    def test_long_quote_cut_by_the_length_limit(self):
        text = " ".join(f"word{chr(97 + n % 26)}{chr(97 + n // 26)}" for n in range(80))
        passages = quotes.Passages([{"id": "x", "page": 1, "en": text}])
        self.assertEqual(passages.resolve("x", text[:quotes.MAX_QUOTE]), ("x", quotes.FOUND))

    def test_check_uses_the_page_of_the_block(self):
        item, = self.passages.check([{"block_id": "b4", "page": 99, "quote": "We propose a sparse routing method"}, "junk"])
        self.assertEqual((item["block_id"], item["page"], item["check"]), ("b1", 1, quotes.FOUND))

    def test_edited_paper_is_read_again(self):
        with tempfile.TemporaryDirectory() as tmp:
            ws = seed(Library(Path(tmp)), "paper001")
            self.assertEqual(quotes.passages(ws).resolve("b1", "sparse routing method")[1], quotes.FOUND)
            path = ws.root / "paper.json"
            path.write_text(path.read_text(encoding="utf-8").replace("routing", "attention"), encoding="utf-8")
            os.utime(path, ns=(1, 1))
            self.assertEqual(quotes.passages(ws).resolve("b1", "sparse routing method")[1], quotes.MISSING)


class MatrixQuoteTests(unittest.TestCase):
    def fill(self, lib, app, evidence):
        mid = research_v2.post(app, "/matrices", {"title": "M", "paper_ids": ["paper001", "paper002"], "columns": ["核心方法"], "auto_fill": False})["matrix"]["id"]
        self.prompts = []

        def answer(cfg, prompt, *args):
            self.prompts.append(prompt)
            cid = planning_store.get_matrix(lib.root, mid)["columns"][0]["id"]
            return json.dumps({"columns": [{"column_id": cid, "reported": True, "summary": "稀疏路由",
                                            "points": [{"label": "方法", "text": "使用稀疏路由", "evidence": evidence}]}]})
        with patch("easyread.engines.run", side_effect=answer), \
                patch("easyread.chat_models.engine_cfg", return_value=({"engine": "mock"}, {"id": "m", "name": "Mock"})):
            research_v2.post(app, f"/matrices/{mid}/fill", {})
            deadline = time.time() + 5
            while (matrix.current_fill_task(lib.root, mid) or {}).get("state") not in ("completed", "failed"):
                self.assertLess(time.time(), deadline)
                time.sleep(0.02)
        return mid

    def test_made_up_quote_is_kept_but_marked(self):
        with tempfile.TemporaryDirectory() as tmp:
            lib = Library(Path(tmp))
            seed(lib, "paper001"), seed(lib, "paper002")
            app = SimpleNamespace(lib=lib)
            mid = self.fill(lib, app, [{"block_id": "b1", "page": 9, "quote": "We propose a dense routing method"},
                                       {"block_id": "b5", "page": 5, "quote": "weights are updated in one step"}])
            self.assertIn("逐字照抄", self.prompts[0])
            cell = next(iter(research_v2.get(app, f"/api/research/v2/matrices/{mid}")["matrix"]["cells"]["paper001"].values()))
            self.assertEqual([(e["block_id"], e["page"], e["check"]) for e in cell["evidence"]], [("b1", 1, "missing"), ("b4", 4, "found")])
            self.assertEqual([e["check"] for e in cell["structured"]["points"][0]["evidence_refs"]], ["missing", "found"])
            exported = matrix.export_matrix(lib, mid, "markdown")["content"]
            self.assertIn("`b1` (p.1)（引句待核對）", exported)
            self.assertNotIn("`b4` (p.4)（引句待核對）", exported)
            stored = next(iter(planning_store.get_matrix(lib.root, mid)["cells"]["paper001"].values()))
            self.assertNotIn("check", stored["evidence"][0])  # always worked out from the current text

    def test_reader_can_confirm_a_quote_until_the_next_extraction(self):
        with tempfile.TemporaryDirectory() as tmp:
            lib = Library(Path(tmp))
            seed(lib, "paper001"), seed(lib, "paper002")
            app = SimpleNamespace(lib=lib)
            mid = self.fill(lib, app, [{"block_id": "b1", "quote": "We propose a dense routing method"}, {"block_id": "b4", "quote": "weights are updated in one step"}])
            cid = planning_store.get_matrix(lib.root, mid)["columns"][0]["id"]

            def confirm(on):
                body = {"paper_id": "paper001", "column_id": cid, "confirm_quotes": on}
                return research_v2.post(app, f"/matrices/{mid}/cells", body)["matrix"]["cells"]["paper001"][cid]
            cell = confirm(True)
            self.assertEqual([e["check"] for e in cell["evidence"]], ["confirmed", "found"])
            self.assertEqual([e["check"] for e in cell["structured"]["points"][0]["evidence_refs"]], ["confirmed", "found"])
            self.assertFalse(cell["edited_by_user"])
            self.assertEqual(cell["value"], planning_store.get_matrix(lib.root, mid)["cells"]["paper002"][cid]["value"])
            self.assertNotIn("（引句待核對）", matrix.export_matrix(lib, mid, "markdown")["content"].split("Paper paper002")[-2])
            self.assertEqual(confirm(False)["evidence"][0]["check"], "missing")
            confirm(True)
            planning_store.update_matrix_cell(lib.root, mid, "paper001", cid, evidence=[{"block_id": "b1", "quote": "another made up line"}])
            self.assertEqual(matrix.load(lib, mid)["cells"]["paper001"][cid]["evidence"][0]["check"], "missing")

    def test_evidence_without_a_quote_is_not_confirmed(self):
        with tempfile.TemporaryDirectory() as tmp:
            lib = Library(Path(tmp))
            seed(lib, "paper001"), seed(lib, "paper002")
            mid = self.fill(lib, SimpleNamespace(lib=lib), [{"block_id": "b1"}])
            cell = next(iter(matrix.load(lib, mid)["cells"]["paper001"].values()))
            self.assertEqual((cell["evidence"][0]["quote"], cell["evidence"][0]["check"]), ("", "none"))


if __name__ == "__main__":
    unittest.main()
