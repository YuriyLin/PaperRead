import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from easyread import engines, formula_symbols, headings
from easyread.jobs import Jobs
from easyread.library import Library
from easyread.store import Workspace, write_json_atomic

PAPER = {
    "meta": {"title_en": "Paper", "pages": [{"n": 1}]},
    "blocks": [
        {"id": "s1", "type": "heading", "num": "1", "en": "1. Method"},
        {"id": "p1", "type": "para", "page": 1, "en": "Here $d_k$ is the key dimension."},
        {"id": "eq1", "type": "math", "page": 1, "tex": r"A = Q / \sqrt{d_k}"},
        {"id": "p2", "type": "para", "page": 1, "en": "The scaling keeps gradients stable."},
    ],
}
DK = {"key": "d_{k}", "tex": "d_k", "anchors": ["p1", "eq1"]}
Q = {"key": "Q", "tex": "Q", "anchors": ["eq1"]}
ANSWER = {
    "symbols": [
        {"id": "s1", "meaning": "鍵的維度", "quote": "$d_k$ is the key dimension", "block": "eq1"},
        {"id": "s2", "meaning": "查詢矩陣", "quote": "Q is the query matrix", "block": "p1"},
        {"id": "s9", "meaning": "沒有問過"},
    ],
    "equations": [{"id": "eq1", "summary": "縮放", "steps": ["除以 $\\sqrt{d_k}$", 3]}, {"id": "p1", "summary": "不是公式"}],
}


class FormulaSymbolsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.lib = Library(Path(tmp.name))
        root = self.lib.root / "paper0001"
        root.mkdir()
        self.ws = Workspace(root)
        write_json_atomic(self.ws.paper_path, PAPER)
        for target, value in (("chat_models.engine_cfg", ({"engine": "openai"}, {"name": "Fake"})), ("engines.for_translation", {"engine": "openai"}),
                              ("chat_models.label", "Fake")):
            p = patch("easyread.formula_symbols." + target, return_value=value)
            p.start()
            self.addCleanup(p.stop)

    def request(self, **extra):
        return formula_symbols.clean_request(PAPER, {"symbols": [DK, Q], "equations": ["eq1"], **extra})

    def run_with(self, *answers, **kw):
        replies = [a if isinstance(a, Exception) else json.dumps(a) if not isinstance(a, str) else a for a in answers]
        with patch("easyread.formula_symbols.engines.run", side_effect=replies) as run:
            result = formula_symbols.generate(self.ws, kw.pop("request", None) or self.request(), **kw)
        return result, run

    def test_request_keeps_only_known_blocks_and_real_formulas(self):
        request = formula_symbols.clean_request(PAPER, {
            "symbols": [DK, DK, {**Q, "anchors": ["nowhere"]}, {"key": "x" * 500, "tex": "x", "anchors": ["p1"]}, "bad", {"key": "y"}],
            "equations": ["eq1", "p1", "nowhere", "eq1"]})
        self.assertEqual([s["key"] for s in request["symbols"]], ["d_{k}"])
        self.assertEqual(request["equations"], ["eq1"])
        for body in ({}, {"symbols": "x", "equations": 3}, {"symbols": [], "equations": ["p1"]}):
            with self.subTest(body=body), self.assertRaises(ValueError):
                formula_symbols.clean_request(PAPER, body)

    def test_quote_is_checked_against_the_paper(self):
        result, _ = self.run_with(ANSWER)
        saved = self.ws.load("symbols")
        rows = {s["key"]: s for s in saved["symbols"]}
        self.assertEqual((rows["d_{k}"]["anchor"], rows["d_{k}"]["inferred"]), ("p1", False))  # found, though the model named another block
        self.assertEqual((rows["Q"]["quote"], rows["Q"]["inferred"]), ("", True))
        self.assertEqual(set(rows), {"d_{k}", "Q"})
        self.assertEqual(saved["equations"], {"eq1": {"tex": PAPER["blocks"][2]["tex"], "summary": "縮放", "steps": ["除以 $\\sqrt{d_k}$"]}})
        self.assertEqual(saved["model"], "Fake")
        self.assertEqual(result["symbols"], 2)

    def test_unanswered_symbols_are_remembered_as_asked(self):
        self.run_with({"symbols": [], "equations": []})
        self.assertEqual(self.ws.load("symbols")["asked"], ["d_{k}", "Q"])

    def test_broken_json_is_retried_once_then_reported(self):
        _, run = self.run_with("not json", ANSWER)
        self.assertEqual(run.call_count, 2)
        before = self.ws.load("symbols")
        with self.assertRaises(engines.EngineError):
            self.run_with("no", "still no")
        self.assertEqual(self.ws.load("symbols"), before)

    def test_connection_errors_are_not_retried(self):
        with patch("easyread.formula_symbols.engines.run", side_effect=engines.EngineError("quota")) as run, self.assertRaises(engines.EngineError):
            formula_symbols.generate(self.ws, self.request())
        self.assertEqual(run.call_count, 1)

    def test_one_formula_adds_to_what_is_already_known(self):
        self.run_with(ANSWER)
        extra = formula_symbols.clean_request(PAPER, {"symbols": [{"key": "A", "tex": "A", "anchors": ["eq1"]}]})
        _, run = self.run_with({"symbols": [{"id": "s1", "meaning": "輸出"}]}, request=extra)
        self.assertEqual({s["key"] for s in self.ws.load("symbols")["symbols"]}, {"d_{k}", "Q", "A"})
        self.assertIn("鍵的維度", run.call_args.args[1])

    def test_stopping_keeps_finished_parts(self):
        stop = threading.Event()
        with patch("easyread.formula_symbols.CHUNK_SYMBOLS", 1), self.assertRaises(engines.Cancelled):
            self.run_with({"symbols": [{"id": "s1", "meaning": "鍵的維度"}]}, cancel=stop,
                          on_progress=lambda done, total: done and stop.set())
        self.assertEqual([s["key"] for s in self.ws.load("symbols")["symbols"]], ["d_{k}"])

    def test_every_symbol_and_formula_is_asked_exactly_once(self):
        many = {"meta": {}, "blocks": [{"id": f"p{n}", "type": "para", "en": f"Let $x_{n}$ be " + "word " * 300} for n in range(30)] + PAPER["blocks"]}
        symbols = [{"key": f"x{n}", "tex": f"x_{n}", "anchors": [f"p{n}", f"p{29 - n}"]} for n in range(30)]
        chunks = formula_symbols._chunks(many, symbols, ["eq1"])
        self.assertEqual(sorted(s["key"] for c in chunks for s in c["symbols"]), sorted(s["key"] for s in symbols))
        self.assertEqual([e for c in chunks for e in c["equations"]], ["eq1"])
        self.assertGreater(len(chunks), 1)

    def test_same_lookup_is_joined_and_status_leaves_the_symbol_list_out(self):
        with patch("easyread.jobs.threading.Thread.start"):
            jobs = Jobs(self.lib)
        submit = lambda scope, key="": jobs.submit_small("formula-symbols", self.ws.id, request=self.request(), scope=scope, key=key)
        first = submit("paper")
        self.assertEqual(submit("paper")["id"], first["id"])
        self.assertNotEqual(submit("equation", "eq1")["id"], first["id"])
        self.assertNotIn("request", first)
        self.assertTrue(all("request" not in j for j in jobs.small_status(self.ws.id)))
        self.assertTrue(jobs.cancel_small(first["id"]))
        self.assertTrue(next(j for j in jobs.small_status(self.ws.id) if j["id"] == first["id"])["cancelling"])

    def test_a_quote_has_to_mention_the_symbol(self):
        for tex, quote, want in (("Q", "packed into matrices K and V", False), ("K", "packed into matrices K and V", True), ("Q", "$QK^T$ is scaled", True),
                                 ("d_{k}", "dimension $d_{k}$", True), (r"\mathbf{x}", "the state $\\mathbf{x}$", True), ("a", "as a matrix", True), ("s", "is scaled", False),
                                 (r"\text{softmax}", "a softmax function", True), (r"\lambda", "λ is positive", True), (r"\hat{y}", "the output", False)):
            with self.subTest(tex=tex, quote=quote):
                self.assertEqual(formula_symbols._mentions(quote, tex), want)
        self.run_with({"symbols": [{"id": "s2", "meaning": "查詢矩陣", "quote": "The scaling keeps gradients stable", "block": "p2"}]},
                      request=self.request(symbols=[{**DK, "anchors": ["p1", "p2"]}, Q]))
        self.assertEqual([(r["quote"], r["inferred"]) for r in self.ws.load("symbols")["symbols"]], [("", True)])

    def test_garbled_formulas_are_left_out(self):
        self.run_with({"symbols": [], "equations": [{"id": "eq1", "summary": "縮放 $\\frac{1}{$", "steps": ["除以 $\\sqrt{d_k}$", "乘上 $V$V$", "得到 $\\frac{a}{\\frac{b}$"]}]})
        self.assertEqual(self.ws.load("symbols")["equations"]["eq1"]["steps"], ["除以 $\\sqrt{d_k}$"])
        self.assertEqual(self.ws.load("symbols")["equations"]["eq1"]["summary"], "")

    def test_a_letter_can_mean_different_things_when_the_paper_says_so(self):
        paper = {"meta": {}, "blocks": [
            {"id": "h1", "type": "heading", "en": "Model"}, {"id": "p1", "type": "para", "en": "Here $s$ is the Laplace variable."},
            {"id": "h2", "type": "heading", "en": "Controller"}, {"id": "p2", "type": "para", "en": "Let $s$ be the sliding surface."}]}
        write_json_atomic(self.ws.paper_path, paper)
        request = formula_symbols.clean_request(paper, {"symbols": [{"key": "s", "tex": "s", "anchors": ["p1", "p2"]}]})
        row = lambda meaning, quote="", block="": {"id": "s1", "meaning": meaning, "quote": quote, "block": block}
        self.run_with({"symbols": [
            row("拉普拉斯變數", "$s$ is the Laplace variable", "p1"), row("滑模面", "Let $s$ be the sliding surface", "p2"),
            row("換個說法", "$s$ is the Laplace variable", "p1"), row("沒有依據的意思")]}, request=request)
        self.assertEqual([(r["meaning"], r["anchor"]) for r in self.ws.load("symbols")["symbols"]], [("拉普拉斯變數", "p1"), ("滑模面", "p2")])
        extra = formula_symbols.clean_request(paper, {"symbols": [{"key": "q", "tex": "q", "anchors": ["p2"]}]})
        _, run = self.run_with({"symbols": []}, request=extra)
        self.assertIn("滑模面", run.call_args.args[1])
        # Looking it up again replaces every earlier meaning
        self.run_with({"symbols": [row("拉普拉斯變數", "$s$ is the Laplace variable", "p1")]}, request={**request, "replace": True})
        self.assertEqual(len(self.ws.load("symbols")["symbols"]), 1)

    def test_own_wording_is_a_reader_edit(self):
        op = {"op": "symbol_note", "key": "d_{k}", "text": " 鍵向量長度 ", "at": "2026-10-02T00:00:00Z"}
        self.ws.apply_reader_ops([op])
        self.ws.apply_reader_ops([{**op, "text": "較舊", "at": "2026-10-01T00:00:00Z"}, {"op": "symbol_note", "key": "", "text": "x"}])
        self.assertEqual(self.ws.load("reader")["symbol_notes"], {"d_{k}": {"text": "鍵向量長度", "at": op["at"]}})


class HeadingsTest(unittest.TestCase):
    def test_number_is_shown_once(self):
        for num, text, want in (("6", "6. 結論", "結論"), ("4.1", "4.1 幾何感知", "幾何感知"), ("B", "B. 任務", "任務"),
                                ("6", "**6. Conclusion**", "**Conclusion**"), ("3", "3D Reconstruction", "3D Reconstruction"),
                                ("3", "3.1 Data", "3.1 Data"), ("A", "A Study of Tokens", "A Study of Tokens"), ("", "Abstract", "Abstract")):
            with self.subTest(text=text):
                self.assertEqual(headings.title(num, text), want)
        self.assertEqual(headings.label({"num": "6", "en": "6. Conclusion", "zh": "6. 結論"}, "en", "zh"), "6 Conclusion 結論")


if __name__ == "__main__":
    unittest.main()
