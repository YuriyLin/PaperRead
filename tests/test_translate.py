"""翻譯排程：一批失敗會重試，重試還失敗就跳過，別的頁照常譯完。  python -m unittest tests.test_translate"""
import json
import re
import shutil
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

from easyread import engines, translate
from easyread.store import Workspace, write_json_atomic


def make_ws(n_pages: int) -> Workspace:
    root = Path(tempfile.mkdtemp(prefix="easyread-test-"))
    (root / "extract").mkdir()
    for n in range(1, n_pages + 1):
        (root / "extract" / f"page-{n:03d}.txt").write_text(f"Text of page {n}.", encoding="utf-8")
    pages = [{"n": n, "w": 600, "h": 800, "img": f"pages/page-{n:03d}.webp"} for n in range(1, n_pages + 1)]
    write_json_atomic(root / "paper.json", {"meta": {"pages": pages, "page_count": n_pages}, "translation": {"done_pages": []},
                                            "glossary": [], "references": [], "blocks": []})
    return Workspace(root)


def fake_engine(fail_pages: set, calls: list):
    def run(cfg, prompt, cwd, images=None, cancel=None, meter=None, json_mode=False):
        assert json_mode
        page = int(re.search(r"(?:這次只處理第|這次只處理第) ([\d, ]+) (?:頁|頁)", prompt)[1].split(",")[0])
        calls.append(page)
        if page in fail_pages:
            raise engines.EngineError(f"boom {page}")
        return json.dumps({"blocks": [{"id": f"p{page}-1", "type": "para", "page": page, "en": "x", "zh": "譯文"}]})
    return run


class TranslateTest(unittest.TestCase):
    def setUp(self):
        self.ws = make_ws(6)
        self.cfg = {"engine": "openai", "batch_pages": 1, "concurrency": 2, "openai": {"vision": False}}
        self.patches = [mock.patch.object(translate.pdfwork, "locate", lambda root: None),
                        mock.patch.object(translate, "tex_problems", lambda tex: [])]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        shutil.rmtree(self.ws.root, ignore_errors=True)

    def test_failed_batch_is_retried_then_skipped(self):
        calls = []
        with mock.patch.object(engines, "run", fake_engine({3}, calls)):
            failed = translate.translate_pages(self.ws, self.cfg, [1, 2, 3, 4, 5, 6], threading.Event(), lambda *a: None)
        self.assertEqual(list(failed), [3])
        self.assertEqual(calls.count(3), 2)  # 重試了一次
        paper = self.ws.load("paper")
        self.assertEqual(paper["translation"]["done_pages"], [1, 2, 4, 5, 6])
        self.assertEqual([b["page"] for b in paper["blocks"]], [1, 2, 4, 5, 6])  # 併發也按頁碼排好
        log_text = (self.ws.root / "job.log").read_text(encoding="utf-8")
        self.assertTrue("Page 3 failed (attempt 2)" in log_text or "第 3 頁 第 2 次失敗" in log_text or "第 3 頁 第 2 次失敗" in log_text)

    def test_quota_error_stops_remaining_batches(self):
        calls = []

        def run(cfg, prompt, cwd, images=None, cancel=None, meter=None, json_mode=False):
            assert json_mode
            page = int(re.search(r"(?:這次只處理第|這次只處理第) ([\d, ]+) (?:頁|頁)", prompt)[1].split(",")[0])
            calls.append(page)
            if page >= 3:
                raise engines.EngineError("Claude Code 出錯：You've hit your session limit")
            return json.dumps({"blocks": [{"id": f"p{page}-1", "type": "para", "page": page, "en": "x", "zh": "y"}]})
        cfg = dict(self.cfg, concurrency=1)
        with mock.patch.object(engines, "run", run):
            failed = translate.translate_pages(self.ws, cfg, [1, 2, 3, 4, 5, 6], threading.Event(), lambda *a: None)
        self.assertEqual(sorted(failed), [3, 4, 5, 6])
        self.assertEqual(calls, [1, 2, 3])  # 額度用完後不再呼叫模型

    def test_cancel_stops(self):
        ev = threading.Event()
        ev.set()
        with mock.patch.object(engines, "run", fake_engine(set(), [])):
            with self.assertRaises(engines.Cancelled):
                translate.translate_pages(self.ws, self.cfg, [1, 2], ev, lambda *a: None)

    def test_scope_body_stops_at_references(self):
        (self.ws.root / "extract" / "page-004.txt").write_text("Conclusion.\nReferences\n[1] A. B.", encoding="utf-8")
        self.assertEqual(translate.scope_pages(self.ws, "body"), [1, 2, 3, 4])
        self.assertEqual(translate.scope_pages(self.ws, "first:2"), [1, 2])
        self.assertIsNone(translate.scope_pages(self.ws, "all"))

    def test_checks_saved_and_replaced_on_retranslate(self):
        self.ws.update("paper", lambda p: p.__setitem__("blocks", [{"id": "tab1", "type": "table", "page": 2}]))
        chk = [{"anchor": "tab1", "title": "兩張表數字對不上", "body": "表 1 寫 87.7%，表 2 寫 86.7%。"}, {"anchor": "nope", "body": "錨點不存在的丟掉"}]
        translate._save_checks(self.ws, chk, [2])
        translate._save_checks(self.ws, chk[:1], [2])  # 重譯同一頁：不重複
        entries = self.ws.load("discussion").get("entries", [])
        self.assertEqual([(e["kind"], e["anchor"]) for e in entries], [("check", "tab1")])

    def test_json_with_code_fence_inside_string(self):
        # 附錄裡的程式碼塊原樣放進譯文：輸出裡有 ``` 圍欄套著 JSON，JSON 字串裡又有 ```python
        text = '```json\n{"blocks": [{"id": "c1", "type": "para", "zh": "程式碼如下：\\n```python\\nloss = -F.logsigmoid(x)\\n```"}]}\n```'
        self.assertEqual(engines.parse_json(text)["blocks"][0]["id"], "c1")



class ScopePagesTest(unittest.TestCase):
    def test_range(self):
        from easyread.translate import scope_pages

        class WS:
            def load(self, name):
                return {"meta": {"page_count": 20}}
        ws = WS()
        self.assertEqual(scope_pages(ws, "range:3-5"), [3, 4, 5])
        self.assertEqual(scope_pages(ws, "range:18-30"), [18, 19, 20])   # 超出總頁數就截到最後一頁
        self.assertEqual(scope_pages(ws, "range:5-3"), [3, 4, 5])        # 填反了也行
        self.assertEqual(scope_pages(ws, "range:30-18"), [18, 19, 20])
        with self.assertRaisesRegex(ValueError, r"(超出了論文範圍|超出了論文範圍)"):
            scope_pages(ws, "range:30-40")
        self.assertEqual(scope_pages(ws, "first:2"), [1, 2])              # 舊寫法還認


class RepairGuardTest(unittest.TestCase):
    def test_missing_block_field_or_table_cell_is_rejected(self):
        import copy
        from easyread.repair_guard import retains_content
        original = {'blocks': [{'id': 'p1', 'type': 'para', 'page': 1, 'zh': 'text'},
                               {'id': 't1', 'type': 'table', 'page': 1, 'rows': [['a', 'b']]}]}
        for mutation in ('block', 'field', 'cell', 'identity'):
            fixed = copy.deepcopy(original)
            if mutation == 'block': fixed['blocks'].pop()
            if mutation == 'field': fixed['blocks'][0]['zh'] = ''
            if mutation == 'cell': fixed['blocks'][1]['rows'][0].pop()
            if mutation == 'identity': fixed['blocks'][0]['id'] = 'other'
            with self.subTest(mutation=mutation):
                self.assertFalse(retains_content(original, fixed))
        fixed = copy.deepcopy(original)
        fixed['blocks'][0]['zh'] = 'fixed formula $x$'
        self.assertTrue(retains_content(original, fixed))


class TableRetranslateTest(unittest.TestCase):
    def setUp(self):
        self.ws = make_ws(1)
        self.cfg = {"engine": "codex", "codex": {"model": "gpt-5.4", "command": "codex"}}

    def tearDown(self):
        shutil.rmtree(self.ws.root, ignore_errors=True)

    def test_retranslate_table_updates_structure_with_hint_and_page_image(self):
        self.ws.update("paper", lambda p: p.update({
            "meta": {"target": "zh-TW", "pages": [{"n": 1}]},
            "blocks": [{
                "id": "tab2", "type": "table", "page": 1, "num": "2",
                "head": [["Method", "0"], ["", "Steps"]],
                "rows": [["SFT", "88.7"]],
                "align": "lr",
                "caption_en": "Table 2. Raw.",
                "caption_zh": "表 2。舊圖說。",
            }],
        }))
        fake_img = self.ws.root / "extract" / "page-001.jpg"
        fake_img.write_bytes(b"jpg")
        seen = {}

        def fake_run(cfg, prompt, cwd, images=None, *a, **kw):
            seen["prompt"] = prompt
            seen["images"] = images
            return json.dumps({
                "head": [["Method", "Training Steps"], ["Method", "0"]],
                "rows": [[r"$\mathrm{Refcoco}_{\mathrm{val}}$", "88.7"]],
                "align": "lr",
                "caption_zh": r"表 2。$\Delta_{\mathrm{RL-SFT}}$ 比較。",
            }, ensure_ascii=False)

        with mock.patch("easyread.translate.pdfwork.engine_image", return_value=fake_img), \
             mock.patch.object(engines, "run", side_effect=fake_run):
            translate.retranslate_table(self.ws, self.cfg, "tab2", "把 Training Steps 放在第一列", None)

        self.assertIn("把 Training Steps 放在第一列", seen["prompt"])
        self.assertEqual(seen["images"], [fake_img])
        tab = self.ws.load("paper")["blocks"][0]
        self.assertEqual(tab["head"], [["Method", "Training Steps"], ["Method", "0"]])
        self.assertEqual(tab["rows"], [[r"$\mathrm{Refcoco}_{\mathrm{val}}$", "88.7"]])
        self.assertIn(r"$\Delta_{\mathrm{RL-SFT}}$", tab["caption_zh"])

    def test_reconcile_float_numbers_handles_simplified_and_traditional_captions(self):
        extract_dir = self.ws.root / "extract"
        (extract_dir / "page-001.txt").write_text("Figure 2: Pipeline overview of our method.", encoding="utf-8")
        blocks = [
            {"id": "fig1", "type": "figure", "page": 1, "num": "1",
             "caption_en": "Figure 1: Pipeline overview of our method.",
             "caption_zh": "图 1：方法流程总览。"},
            {"id": "fig2", "type": "figure", "page": 1, "num": "",
             "caption_en": "Figure 2: Pipeline overview of our method.",
             "caption_zh": "图 9：方法流程总览。"},
        ]
        translate._reconcile_float_numbers(blocks[:1], extract_dir)
        translate._reconcile_float_numbers(blocks[1:], extract_dir)
        self.assertEqual(blocks[0]["num"], "2")
        self.assertTrue(blocks[0]["caption_zh"].startswith("图 2："))
        self.assertEqual(blocks[1]["num"], "2")
        self.assertTrue(blocks[1]["caption_zh"].startswith("图 2："))


if __name__ == "__main__":
    unittest.main()
