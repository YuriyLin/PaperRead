import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch
from easyread.research import deep_analysis, tasks
from easyread import store


def fake_app(tmp_path):
    class FakeLib:
        def __init__(self, root):
            self.root = root

        def ws(self, pid):
            paper_dir = self.root / pid
            if not paper_dir.exists():
                return None
            return store.Workspace(paper_dir)

        def all(self):
            res = []
            for d in self.root.iterdir():
                if d.is_dir() and (d / "paper.json").is_file():
                    res.append(store.Workspace(d))
            return res

    class FakeApp:
        def __init__(self, root):
            self.lib = FakeLib(root)

    return FakeApp(tmp_path)


class DeepAnalysisTest(unittest.TestCase):
    def test_deep_analysis_flow(self):
        with tempfile.TemporaryDirectory() as directory:
            tmp_path = Path(directory)
            app = fake_app(tmp_path)
            pid = "test_paper_1"
            paper_dir = tmp_path / pid
            paper_dir.mkdir(parents=True)

            paper_data = {
                "meta": {
                    "title_zh": "注意力機制全面解析",
                    "title_en": "Attention Is All You Need",
                    "authors": "Vaswani et al.",
                    "year": 2017,
                    "venue": "NeurIPS",
                    "abstract": "We propose the Transformer...",
                },
                "blocks": [
                    {"id": "b1", "type": "heading", "zh": "1. 緒論", "en": "1. Introduction", "page": 1},
                    {"id": "b2", "type": "paragraph", "en": "Recurrent models typically factor computation...", "page": 1},
                    {"id": "b3", "type": "table", "head": [["Model", "BLEU"]], "rows": [["Transformer", "28.4"]], "page": 5},
                ]
            }
            (paper_dir / "paper.json").write_text(json.dumps(paper_data, ensure_ascii=False), encoding="utf-8")
            (paper_dir / "reader.json").write_text(json.dumps(store.empty_reader(), ensure_ascii=False), encoding="utf-8")

            ws = app.lib.ws(pid)
            assert ws is not None

            meta, text = deep_analysis.extract_paper_text(ws)
            assert "注意力機制全面解析" in text
            assert "Vaswani et al." in text
            assert "Recurrent models" in text
            assert "Transformer" in text
            assert "28.4" in text

            assert deep_analysis.get_report(ws) is None
            reports = deep_analysis.list_reports(app.lib)
            assert len(reports) == 0

            mock_report = {
                "paper_id": pid,
                "title": "注意力機制全面解析",
                "model": "gpt-4o",
                "created_at": "2026-10-31T00:00:00",
                "updated_at": "2026-10-31T00:00:00",
                "focus": "測試消融實驗",
                "markdown": "## 1. 核心假說與實證對齊\n充分支援。\n## 2. 消融實驗審計\n對照組完整。",
            }
            store.write_json_atomic(ws.root / "report.json", mock_report)
            loaded = deep_analysis.get_report(ws)
            assert loaded["model"] == "gpt-4o"
            assert "消融實驗" in loaded["markdown"]

            reports = deep_analysis.list_reports(app.lib)
            assert len(reports) == 1
            assert reports[0]["paper_id"] == pid

            res = deep_analysis.apply_to_paper_note(ws, loaded["markdown"])
            assert res["ok"] is True
            note_body = (ws.load("reader").get("paper_note") or {}).get("body", "")
            assert "論文深度剖析報告" in note_body

    def test_extract_paper_text_anti_truncation_keeps_later_sections(self):
        with tempfile.TemporaryDirectory() as directory:
            tmp_path = Path(directory)
            app = fake_app(tmp_path)
            pid = "long_paper"
            paper_dir = tmp_path / pid
            paper_dir.mkdir(parents=True)

            blocks = [
                {"id": "b1", "type": "heading", "en": "1. Introduction", "page": 1},
                {"id": "b2", "type": "paragraph", "en": "Intro content " * 400, "page": 1},
                {"id": "b3", "type": "heading", "en": "2. Method", "page": 3},
                {"id": "b4", "type": "paragraph", "en": "Method formula details " * 400, "page": 3},
                {"id": "b5", "type": "heading", "en": "3. Experiments and Ablation", "page": 7},
                {"id": "b6", "type": "paragraph", "en": "CRITICAL_ABLATION_RESULT_99_2", "page": 7},
                {"id": "b7", "type": "heading", "en": "4. Limitations and Conclusion", "page": 10},
                {"id": "b8", "type": "paragraph", "en": "KEY_LIMITATION_QUADRATIC_COST", "page": 10},
            ]
            (paper_dir / "paper.json").write_text(
                json.dumps({"meta": {"title_en": "Long Paper"}, "blocks": blocks}, ensure_ascii=False),
                encoding="utf-8",
            )
            ws = app.lib.ws(pid)
            _, text = deep_analysis.extract_paper_text(ws, max_chars=4000)
            self.assertIn("CRITICAL_ABLATION_RESULT_99_2", text)
            self.assertIn("KEY_LIMITATION_QUADRATIC_COST", text)

    def test_build_audit_prompt_follows_translation_language(self):
        # Korean target
        prompt_ko = deep_analysis.build_audit_prompt({"target": "ko"}, "Paper text")
        self.assertIn("韓語（한국어）", prompt_ko)
        self.assertNotIn("繁體中文（臺灣習慣用語）", prompt_ko)

        # Japanese target
        prompt_ja = deep_analysis.build_audit_prompt({"target": "ja"}, "Paper text")
        self.assertIn("日本語", prompt_ja)
        self.assertNotIn("繁體中文（臺灣習慣用語）", prompt_ja)

        # English target
        prompt_en = deep_analysis.build_audit_prompt({"target": "en"}, "Paper text")
        self.assertIn("Please output the entire report in English", prompt_en)
        self.assertNotIn("繁體中文（臺灣習慣用語）", prompt_en)

        # Traditional Chinese target
        prompt_zh_tw = deep_analysis.build_audit_prompt({"target": "zh-TW"}, "Paper text")
        self.assertIn("繁體中文（臺灣習慣用語）", prompt_zh_tw)

    def test_claims_are_taken_off_the_report_and_checked(self):
        blocks = [{"id": "p1-1", "type": "para", "page": 1, "en": "Our method reaches 28.4 BLEU on the task."},
                  {"id": "p2-1", "type": "para", "page": 2, "en": "Removing attention lowers the score by 3.1 points."}]
        answer = """## 1. 核心假說
正文

```json
{"example": 1}
```

---
## 主張與證據
```json
{"claims":[
 {"claim":"達到 28.4 BLEU","verdict":"supported","reason":"有結果","evidence":[{"block_id":"p2-1","quote":"Our method reaches 28.4 BLEU"}]},
 {"claim":"注意力最重要","verdict":"leap","reason":"","evidence":[{"block_id":"p2-1","quote":"Attention is the only thing that matters."}]},
 {"claim":"沒有依據","verdict":"partial","evidence":[]},
 {"claim":"判定無效","verdict":"great"}, "junk"]}
```"""
        with tempfile.TemporaryDirectory() as directory:
            app = fake_app(Path(directory))
            paper_dir = Path(directory) / "paper"
            paper_dir.mkdir()
            (paper_dir / "paper.json").write_text(json.dumps({"meta": {"title_en": "P"}, "blocks": blocks}), encoding="utf-8")
            with patch("easyread.engines.run", return_value=answer), \
                    patch("easyread.chat_models.engine_cfg", return_value=({"engine": "mock"}, {"id": "m", "name": "Mock"})):
                task = deep_analysis.start_deep_analysis_task(app, "paper")
                deadline = time.time() + 5
                while tasks.get(task["id"], scope=tasks.scope_id(app.lib.root))["state"] not in ("completed", "failed"):
                    self.assertLess(time.time(), deadline)
                    time.sleep(0.02)
            report = deep_analysis.get_report(app.lib.ws("paper"))
        self.assertIn('{"example": 1}', report["markdown"])
        self.assertNotIn("claims", report["markdown"])
        self.assertTrue(report["markdown"].endswith("```"))  # the heading and rule in front of the list went with it
        self.assertEqual([c["verdict"] for c in report["claims"]], ["supported", "leap", "partial"])
        first, second = report["claims"][0]["evidence"][0], report["claims"][1]["evidence"][0]
        self.assertEqual((first["block_id"], first["page"], first["check"]), ("p1-1", 1, "found"))
        self.assertEqual(second["check"], "missing")
        self.assertIn("引句待核對", report["full_markdown"])
        self.assertIn("沒有附上原文依據", report["full_markdown"])
        self.assertTrue(report["full_markdown"].endswith(report["markdown"]))

    def test_claims_go_below_the_title_of_the_report(self):
        with tempfile.TemporaryDirectory() as directory:
            app = fake_app(Path(directory))
            paper_dir = Path(directory) / "paper"
            paper_dir.mkdir()
            (paper_dir / "report.json").write_text(json.dumps({"markdown": "# Report\n\n## 1\ntext", "claims": [{"claim": "c", "verdict": "leap", "reason": "", "evidence": []}]}), encoding="utf-8")
            full = deep_analysis.get_report(app.lib.ws("paper"))["full_markdown"]
        self.assertTrue(full.startswith("# Report\n\n## "))
        self.assertTrue(full.endswith("## 1\ntext"))
        self.assertEqual(full.count("# Report"), 1)

    def test_report_survives_a_missing_or_broken_claim_list(self):
        self.assertEqual(deep_analysis.split_claims("## 1\n正文"), ("## 1\n正文", []))
        self.assertEqual(deep_analysis.split_claims('## 1\n正文\n\n```json\n{"claims":[{"claim":"cut o'), ("## 1\n正文", []))
        self.assertEqual(len(deep_analysis.split_claims('正文\n{"claims":[{"claim":"a","verdict":"leap"}]}')[1]), 1)
