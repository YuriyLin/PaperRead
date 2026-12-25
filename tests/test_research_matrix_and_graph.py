import json
import shutil
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from easyread import citations, cli_models, planning_store, research_v2
from easyread.library import Library
from easyread.research import matrix, obsidian_export, tasks


def _seed_paper(lib: Library, pid: str, *, title: str, year: str = "2024", doi: str = "", arxiv: str = "", blocks=None, references=None):
    pdir = lib.root / pid
    pdir.mkdir(parents=True, exist_ok=True)
    paper = {
        "meta": {
            "title_en": title,
            "title_zh": title,
            "year": year,
            "doi": doi,
            "arxiv": arxiv,
            "authors": "Alice Smith, Bob Lee",
            "venue": "NeurIPS",
            "pages": 6,
        },
        "blocks": blocks if blocks is not None else [
            {"id": "b1", "type": "heading", "page": 1, "en": "1 Introduction"},
            {"id": "b2", "type": "paragraph", "page": 2, "en": f"{title} uses sparse routing and achieves 91.2% F1 on SQuAD."},
        ],
        "references": references if references is not None else [],
    }
    item = {"id": pid, "status": "reading", "tags": ["NLP"]}
    (pdir / "paper.json").write_text(json.dumps(paper, ensure_ascii=False), encoding="utf-8")
    (pdir / "item.json").write_text(json.dumps(item, ensure_ascii=False), encoding="utf-8")
    (pdir / "reader.json").write_text(json.dumps({"notes": {}}, ensure_ascii=False), encoding="utf-8")
    return lib.ws(pid)


class AntigravityModelsTests(unittest.TestCase):
    def test_cli_models_parses_live_agy_models_output(self):
        sample_stdout = (
            "gemini-4-neon-low\tGemini 4 Neon (Low)\n"
            "gemini-4-neon-medium\tGemini 4 Neon (Medium)\n"
            "gemini-4-carbon-high\tGemini 4 Carbon (High)\n"
            "claude-opus-5-5-high\tClaude Opus 5.5 (High)\n"
            "claude-sonnet-5-5\tClaude Sonnet 5.5\n"
        )
        fake_res = SimpleNamespace(returncode=0, stdout=sample_stdout, stderr="Fetching available models...")
        with patch("easyread.engines.antigravity_path", return_value="agy"), \
             patch("easyread.cli_models.subprocess.run", return_value=fake_res):
            res = cli_models.antigravity()
        ids = [m["id"] for m in res["models"]]
        self.assertIn("gemini-4-neon", ids)
        self.assertIn("gemini-4-carbon", ids)
        self.assertIn("claude-opus-5-5", ids)
        self.assertIn("claude-sonnet-5-5", ids)
        self.assertNotIn("gemini-4-argon", ids)
        self.assertEqual(res["default"], "gemini-4-neon")


class LivingMatrixTests(unittest.TestCase):
    def _wait_task(self, lib: Library, mid: str, timeout: float = 5.0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            t = matrix.current_fill_task(lib.root, mid)
            if t and t.get("state") in ("completed", "failed", "cancelled"):
                return t
            time.sleep(0.05)
        self.fail("Matrix fill task did not complete in time")

    def test_matrix_breaks_five_paper_limit_and_validates_evidence_and_user_lock(self):
        with tempfile.TemporaryDirectory() as tmp:
            lib = Library(Path(tmp))
            app = SimpleNamespace(lib=lib, jobs=SimpleNamespace(enqueue=lambda *a, **kw: None))
            pids = [f"paper{i:03d}" for i in range(1, 8)]  # 7 papers (> 5 limit)
            for pid in pids:
                _seed_paper(lib, pid, title=f"Paper {pid}")

            created = research_v2.post(app, "/matrices", {
                "title": "Seven Paper Matrix",
                "paper_ids": pids,
                "columns": ["核心方法", "未提及維度"],
                "auto_fill": False,
            })
            mat = created["matrix"]
            mid = mat["id"]
            self.assertEqual(len(mat["paper_ids"]), 7)
            col_method = mat["columns"][0]["id"]
            col_missing = mat["columns"][1]["id"]

            # Lock paper001/col_method as manually edited before running fill
            research_v2.post(app, f"/matrices/{mid}/cells", {
                "paper_id": "paper001",
                "column_id": col_method,
                "value": "User Locked Value",
                "edited_by_user": True,
            })

            def fake_run(cfg, prompt, cwd, attachments, cancel, meter):
                # Return valid block_id b2 for col_method, and FAKE block_id b999 for col_missing
                return json.dumps({
                    "columns": [
                        {
                            "column_id": col_method,
                            "reported": True,
                            "value": "Sparse routing",
                            "evidence": [{"block_id": "b2", "page": 2, "quote": "uses sparse routing"}],
                        },
                        {
                            "column_id": col_missing,
                            "reported": True,
                            "value": "Hallucinated claim",
                            "evidence": [{"block_id": "b999_fake", "page": 9, "quote": "fake quote"}],
                        },
                    ]
                })

            with patch("easyread.engines.run", side_effect=fake_run), \
                 patch("easyread.chat_models.engine_cfg", return_value=({"engine": "mock"}, {"id": "m1", "name": "Mock"})):
                fill_res = research_v2.post(app, f"/matrices/{mid}/fill", {})
                self.assertIsNotNone(fill_res["task"])
                done_task = self._wait_task(lib, mid)
                self.assertEqual(done_task["state"], "completed")

            fetched = research_v2.get(app, f"/api/research/v2/matrices/{mid}")["matrix"]
            # paper001 user lock preserved
            self.assertEqual(fetched["cells"]["paper001"][col_method]["value"], "User Locked Value")
            self.assertTrue(fetched["cells"]["paper001"][col_method]["edited_by_user"])
            # paper002 valid block_id b2 accepted
            self.assertEqual(fetched["cells"]["paper002"][col_method]["status"], "filled")
            self.assertEqual(fetched["cells"]["paper002"][col_method]["evidence"][0]["block_id"], "b2")
            # Invalid block_id b999_fake forced to "論文未報告" / not_reported
            self.assertEqual(fetched["cells"]["paper002"][col_missing]["status"], "not_reported")
            self.assertEqual(fetched["cells"]["paper002"][col_missing]["value"], "論文未報告")
            self.assertEqual(fetched["cells"]["paper002"][col_missing]["evidence"], [])

            # Incremental fill after adding a new paper paper008 skips already filled cells!
            _seed_paper(lib, "paper008", title="Paper paper008")
            research_v2.post(app, f"/matrices/{mid}/update", {"add_paper_ids": ["paper008"], "auto_fill": False})
            calls_for_p8 = []

            def fake_run_inc(cfg, prompt, cwd, attachments, cancel, meter):
                calls_for_p8.append(prompt)
                return json.dumps({
                    "columns": [
                        {"column_id": col_method, "reported": True, "value": "New p8 method", "evidence": [{"block_id": "b2", "page": 2, "quote": "p8"}]},
                    ]
                })

            with patch("easyread.engines.run", side_effect=fake_run_inc), \
                 patch("easyread.chat_models.engine_cfg", return_value=({"engine": "mock"}, {"id": "m1", "name": "Mock"})):
                inc = research_v2.post(app, f"/matrices/{mid}/fill", {})
                self.assertEqual(inc["queued_cells"], 2)
                self._wait_task(lib, mid)
            self.assertEqual(len(calls_for_p8), 1)
            self.assertIn("Paper paper008", calls_for_p8[0])

    def test_matrix_exports_and_report_generation(self):
        with tempfile.TemporaryDirectory() as tmp:
            lib = Library(Path(tmp))
            app = SimpleNamespace(lib=lib, jobs=SimpleNamespace(enqueue=lambda *a, **kw: None))
            _seed_paper(lib, "paperA", title="Alpha & Beta 100%")
            _seed_paper(lib, "paperB", title="Gamma_Model")
            mat = research_v2.post(app, "/matrices", {
                "title": "Test Matrix & Export",
                "paper_ids": ["paperA", "paperB"],
                "columns": ["方法"],
                "auto_fill": False,
            })["matrix"]
            mid = mat["id"]
            cid = mat["columns"][0]["id"]
            research_v2.post(app, f"/matrices/{mid}/cells", {
                "paper_id": "paperA", "column_id": cid, "value": "50% accuracy & $O(n)$", "edited_by_user": True,
            })

            with self.assertRaises(ValueError):
                research_v2.get(app, f"/api/research/v2/matrices/{mid}/export?format=latex")

            csv_out = research_v2.get(app, f"/api/research/v2/matrices/{mid}/export?format=csv")
            self.assertTrue(csv_out["content"].startswith("\ufeff"))
            self.assertIn("Alpha & Beta 100%", csv_out["content"])

            md_out = research_v2.get(app, f"/api/research/v2/matrices/{mid}/export?format=markdown")
            self.assertIn("| Alpha & Beta 100% |", md_out["content"])

            # Report synthesis from matrix creates comparison record linked via matrix_id
            with patch("easyread.engines.run", return_value="## 比較範圍\nTest report [P1 | 頁 2 | b2 | quote]\n## 參考論文\n- Alpha"), \
                 patch("easyread.chat_models.engine_cfg", return_value=({"engine": "mock"}, {"id": "m1", "name": "Mock"})):
                rep = research_v2.post(app, f"/matrices/{mid}/report", {})
                self.assertIsNotNone(rep["task"])
                deadline = time.time() + 5.0
                while time.time() < deadline:
                    st = research_v2.get(app, f"/api/research/v2/comparison/tasks/{rep['task']['id']}") if False else None
                    comps = planning_store.list_comparisons(lib.root)
                    if comps:
                        break
                    time.sleep(0.05)
                comps = planning_store.list_comparisons(lib.root)
                self.assertEqual(len(comps), 1)
                self.assertEqual(comps[0].get("matrix_id"), mid)
                full_comp = planning_store.get_comparison(lib.root, comps[0]["id"])
                self.assertIn("## 參考論文", full_comp["content"])

            # Obsidian vault export must succeed using kind="comparison"
            vault = Path(tmp) / "vault"
            vault.mkdir()
            with patch.object(obsidian_export, "vault_path", return_value=vault):
                exp_res = research_v2.post(app, f"/matrices/{mid}/export-obsidian", {})
            self.assertTrue(exp_res["written"])
            self.assertTrue((vault / exp_res["written"][0]).is_file())

    def test_matrix_partial_paper_error_does_not_leave_cells_running_and_list_counts_stay_accurate(self):
        with tempfile.TemporaryDirectory() as tmp:
            lib = Library(Path(tmp))
            app = SimpleNamespace(lib=lib, jobs=SimpleNamespace(enqueue=lambda *a, **kw: None))
            _seed_paper(lib, "paper001", title="Good Paper")
            _seed_paper(lib, "paper002", title="Broken Paper")
            mat = research_v2.post(app, "/matrices", {
                "title": "Partial Fail Test",
                "paper_ids": ["paper001", "paper002"],
                "columns": ["方法"],
                "auto_fill": False,
            })["matrix"]
            mid = mat["id"]
            cid = mat["columns"][0]["id"]

            def fake_run(cfg, prompt, cwd, attachments, cancel, meter):
                if "Broken Paper" in prompt:
                    raise RuntimeError("model timeout")
                return json.dumps({
                    "columns": [{"column_id": cid, "reported": True, "value": "Good method", "evidence": [{"block_id": "b2", "page": 2, "quote": "q"}]}]
                })

            with patch("easyread.engines.run", side_effect=fake_run), \
                 patch("easyread.chat_models.engine_cfg", return_value=({"engine": "mock"}, {"id": "m1", "name": "Mock"})):
                research_v2.post(app, f"/matrices/{mid}/fill", {})
                done = self._wait_task(lib, mid)
                self.assertEqual(done["state"], "completed")

            fetched = research_v2.get(app, f"/api/research/v2/matrices/{mid}")["matrix"]
            self.assertEqual(fetched["cells"]["paper001"][cid]["status"], "filled")
            self.assertEqual(fetched["cells"]["paper002"][cid]["status"], "error")
            self.assertIn("model timeout", fetched["cells"]["paper002"][cid]["error"])

            # Removing paper002 must keep filled_count <= total_cells
            research_v2.post(app, f"/matrices/{mid}/update", {"paper_ids": ["paper001"]})
            listed = research_v2.get(app, "/api/research/v2/matrices")["matrices"]
            self.assertEqual(listed[0]["total_cells"], 1)
            self.assertLessEqual(listed[0]["filled_count"], listed[0]["total_cells"])

    def test_matrix_fill_and_report_ignore_tempdir_cleanup_permission_error(self):
        held_handles = []
        created_dirs = []

        def cleanup_locks():
            for fh in held_handles:
                try:
                    fh.close()
                except OSError:
                    pass
            for d in created_dirs:
                shutil.rmtree(d, ignore_errors=True)

        self.addCleanup(cleanup_locks)

        with tempfile.TemporaryDirectory() as tmp:
            lib = Library(Path(tmp))
            app = SimpleNamespace(lib=lib, jobs=SimpleNamespace(enqueue=lambda *a, **kw: None))
            _seed_paper(lib, "paperA", title="Paper Alpha")
            _seed_paper(lib, "paperB", title="Paper Beta")
            mat = research_v2.post(app, "/matrices", {
                "title": "Locked Tempdir Matrix",
                "paper_ids": ["paperA", "paperB"],
                "columns": ["方法"],
                "auto_fill": False,
            })["matrix"]
            mid = mat["id"]
            cid = mat["columns"][0]["id"]

            def fake_fill_run(cfg, prompt, cwd, attachments, cancel, meter):
                cwd_path = Path(cwd)
                if cwd_path not in created_dirs:
                    created_dirs.append(cwd_path)
                    held_handles.append(open(cwd_path / "cli-lock.tmp", "w", encoding="utf-8"))
                return json.dumps({
                    "columns": [{"column_id": cid, "reported": True, "value": "Sparse routing", "evidence": [{"block_id": "b2", "page": 2, "quote": "uses sparse routing"}]}]
                })

            with patch("easyread.engines.run", side_effect=fake_fill_run), \
                 patch("easyread.chat_models.engine_cfg", return_value=({"engine": "mock"}, {"id": "m1", "name": "Mock"})):
                research_v2.post(app, f"/matrices/{mid}/fill", {})
                done_fill = self._wait_task(lib, mid)
                self.assertEqual(done_fill["state"], "completed")

            fetched = research_v2.get(app, f"/api/research/v2/matrices/{mid}")["matrix"]
            self.assertEqual(fetched["cells"]["paperA"][cid]["status"], "filled")
            self.assertEqual(fetched["cells"]["paperB"][cid]["status"], "filled")

            def fake_report_run(cfg, prompt, cwd, attachments, cancel, meter):
                cwd_path = Path(cwd)
                if cwd_path not in created_dirs:
                    created_dirs.append(cwd_path)
                    held_handles.append(open(cwd_path / "cli-lock-report.tmp", "w", encoding="utf-8"))
                return "## 比較範圍\nTest report [P1 | 頁 2 | b2 | quote]\n## 參考論文\n- Paper Alpha"

            with patch("easyread.engines.run", side_effect=fake_report_run), \
                 patch("easyread.chat_models.engine_cfg", return_value=({"engine": "mock"}, {"id": "m1", "name": "Mock"})):
                rep = research_v2.post(app, f"/matrices/{mid}/report", {})
                task_id = rep["task"]["id"]
                scope = tasks.scope_id(lib.root)
                deadline = time.time() + 5.0
                done_rep = None
                while time.time() < deadline:
                    t = tasks.get(task_id, scope=scope)
                    if t and t.get("state") in ("completed", "failed", "cancelled"):
                        done_rep = t
                        break
                    time.sleep(0.05)
                self.assertIsNotNone(done_rep)
                self.assertEqual(done_rep["state"], "completed")

            comps = planning_store.list_comparisons(lib.root)
            self.assertEqual(len(comps), 1)
            self.assertEqual(comps[0].get("matrix_id"), mid)

    def test_matrix_structured_extraction_reorder_and_dynamic_report_title(self):
        with tempfile.TemporaryDirectory() as tmp:
            lib = Library(Path(tmp))
            app = SimpleNamespace(lib=lib, jobs=SimpleNamespace(enqueue=lambda *a, **kw: None))
            _seed_paper(lib, "paperA", title="SparseVLM Pruning")
            _seed_paper(lib, "paperB", title="FastV Token Eviction")

            # Deliberately use generic matrix title to verify report never uses "活文獻綜述矩陣"
            mat = research_v2.post(app, "/matrices", {
                "title": "活文獻綜述矩陣",
                "paper_ids": ["paperA", "paperB"],
                "columns": ["核心方法", "現有侷限"],
                "auto_fill": False,
            })["matrix"]
            mid = mat["id"]
            col1, col2 = mat["columns"][0]["id"], mat["columns"][1]["id"]

            # Reorder columns
            reordered = research_v2.post(app, f"/matrices/{mid}/columns/reorder", {"column_ids": [col2, col1]})
            self.assertEqual([c["id"] for c in reordered["matrix"]["columns"]], [col2, col1])

            def fake_struct_run(cfg, prompt, cwd, attachments, cancel, meter):
                return json.dumps({
                    "columns": [
                        {
                            "column_id": col1,
                            "reported": True,
                            "summary": "動態稀疏剪枝降低推論成本",
                            "points": [
                                {
                                    "label": "核心機制",
                                    "text": "依注意力分數逐層丟棄冗餘 token。",
                                    "evidence": [{"block_id": "b2", "page": 2, "quote": "uses sparse routing"}],
                                },
                                {
                                    "label": "幻覺條目",
                                    "text": "不應保留的無效引用。",
                                    "evidence": [{"block_id": "b999_fake", "page": 9, "quote": "bad"}],
                                },
                            ],
                        },
                        {
                            "column_id": col2,
                            "reported": False,
                            "summary": "",
                            "points": [],
                        },
                    ]
                })

            with patch("easyread.engines.run", side_effect=fake_struct_run), \
                 patch("easyread.chat_models.engine_cfg", return_value=({"engine": "mock"}, {"id": "m1", "name": "Mock"})):
                research_v2.post(app, f"/matrices/{mid}/fill", {})
                done = self._wait_task(lib, mid)
                self.assertEqual(done["state"], "completed")

            fetched = research_v2.get(app, f"/api/research/v2/matrices/{mid}")["matrix"]
            c1 = fetched["cells"]["paperA"][col1]
            self.assertEqual(c1["status"], "filled")
            self.assertIsNotNone(c1["structured"])
            self.assertEqual(c1["structured"]["summary"], "動態稀疏剪枝降低推論成本")
            self.assertEqual(len(c1["structured"]["points"]), 1)
            self.assertEqual(c1["structured"]["points"][0]["label"], "核心機制")
            self.assertEqual(c1["structured"]["points"][0]["evidence_refs"][0]["block_id"], "b2")
            self.assertIn("**動態稀疏剪枝降低推論成本**", c1["value"])
            self.assertIn("- **核心機制**：", c1["value"])
            self.assertEqual(fetched["cells"]["paperA"][col2]["status"], "not_reported")

            # Editing a cell manually clears structured payload and preserves edited_by_user lock
            edited = research_v2.post(app, f"/matrices/{mid}/cells", {
                "paper_id": "paperA",
                "column_id": col1,
                "value": "手動改寫結論",
                "edited_by_user": True,
            })
            self.assertIsNone(edited["cell"]["structured"])
            self.assertTrue(edited["cell"]["edited_by_user"])

            # Report synthesis uses LLM H1 title and never falls back to "活文獻綜述矩陣"
            with patch("easyread.engines.run", return_value="# VLM 視覺 Token 剪枝與壓縮策略比較\n\n## 比較範圍\n本報告只比較兩篇論文。\n\n## 主要異同與評估條件\nTest cross-paper finding [P1 | 頁 2 | b2 | quote]"), \
                 patch("easyread.chat_models.engine_cfg", return_value=({"engine": "mock"}, {"id": "m1", "name": "Mock"})):
                rep = research_v2.post(app, f"/matrices/{mid}/report", {})
                deadline = time.time() + 5.0
                comps = []
                while time.time() < deadline:
                    comps = planning_store.list_comparisons(lib.root)
                    if comps:
                        break
                    time.sleep(0.05)
                self.assertEqual(len(comps), 1)
                self.assertEqual(comps[0]["title"], "VLM 視覺 Token 剪枝與壓縮策略比較")
                self.assertIn("Test", comps[0]["preview"])
                self.assertNotIn("## 比較範圍", comps[0]["preview"])
                full_rep = planning_store.get_comparison(lib.root, comps[0]["id"])
                self.assertNotIn("# VLM 視覺 Token 剪枝與壓縮策略比較", full_rep["content"])
                self.assertIn("## 比較範圍", full_rep["content"])

    def test_matrix_punctuation_cleanup_cjk_latin_spacing_and_duplicate_reports(self):
        self.assertEqual(matrix._space_cjk_latin("VLM諂媚現象與PaliGemma遷移方法比較"), "VLM 諂媚現象與 PaliGemma 遷移方法比較")
        self.assertEqual(matrix._clean_report_title("# VLM諂媚現象與PaliGemma遷移方法比較"), "VLM 諂媚現象與 PaliGemma 遷移方法比較")
        self.assertEqual(matrix._clean_cell_text("採用動態稀疏路由。；"), "採用動態稀疏路由。")
        self.assertEqual(matrix._clean_cell_text("支援多模態對齊；。\n僅於消融實驗提及；"), "支援多模態對齊。\n僅於消融實驗提及")

        with tempfile.TemporaryDirectory() as tmp:
            lib = Library(Path(tmp))
            app = SimpleNamespace(lib=lib, jobs=SimpleNamespace(enqueue=lambda *a, **kw: None))
            _seed_paper(lib, "paper101", title="VLM Sycophancy Study")
            _seed_paper(lib, "paper102", title="PaliGemma Transfer")
            mat = research_v2.post(app, "/matrices", {
                "title": "VLM比較",
                "paper_ids": ["paper101", "paper102"],
                "columns": ["方法"],
                "auto_fill": False,
            })["matrix"]
            mid = mat["id"]
            cid = mat["columns"][0]["id"]

            # Residual punctuation from chunk extraction is normalized, while user-edited cells remain untouched
            resolved = matrix._merge_chunk_results(
                mat["columns"],
                [{
                    "columns": [{
                        "column_id": cid,
                        "reported": True,
                        "summary": "採用稀疏路由降低延遲。；",
                        "points": [{
                            "label": "機制",
                            "text": "逐層剪枝冗餘視覺標記；。",
                            "evidence": [{"block_id": "b2", "page": 2, "quote": "q"}],
                        }],
                    }]
                }],
                {"b2": {"id": "b2", "page": 2, "snippet": "q"}},
            )
            self.assertEqual(resolved[cid]["structured"]["summary"], "採用稀疏路由降低延遲。")
            self.assertEqual(resolved[cid]["structured"]["points"][0]["text"], "逐層剪枝冗餘視覺標記。")

            research_v2.post(app, f"/matrices/{mid}/cells", {"paper_id": "paper101", "column_id": cid, "value": "Seeded cell"})

            def wait_report_task(task_id: str):
                scope = tasks.scope_id(lib.root)
                deadline = time.time() + 5.0
                while time.time() < deadline:
                    t = tasks.get(task_id, scope=scope)
                    if t and t.get("state") in ("completed", "failed", "cancelled"):
                        self.assertEqual(t["state"], "completed")
                        return
                    time.sleep(0.05)
                self.fail("Report task did not complete in time")

            with patch("easyread.engines.run", return_value="# VLM諂媚現象與PaliGemma遷移方法比較\n\n## 比較範圍\nBody summary."), \
                 patch("easyread.chat_models.engine_cfg", return_value=({"engine": "mock"}, {"id": "m1", "name": "Mock"})):
                r1 = research_v2.post(app, f"/matrices/{mid}/report", {})
                wait_report_task(r1["task"]["id"])
                comps = planning_store.list_comparisons(lib.root)
                self.assertEqual(comps[0]["title"], "VLM 諂媚現象與 PaliGemma 遷移方法比較")
                first_id = comps[0]["id"]

                # Second save WITHOUT replace_report_id disambiguates duplicate title with timestamp
                r2 = research_v2.post(app, f"/matrices/{mid}/report", {})
                wait_report_task(r2["task"]["id"])
                comps = planning_store.list_comparisons(lib.root)
                self.assertEqual(len(comps), 2)
                titles = {c["title"] for c in comps}
                self.assertEqual(len(titles), 2)
                self.assertTrue(any("（" in t and ":" in t for t in titles))

                # Save WITH replace_report_id updates existing report in place without increasing count
                r3 = research_v2.post(app, f"/matrices/{mid}/report", {"replace_report_id": first_id})
                wait_report_task(r3["task"]["id"])
                updated = planning_store.get_comparison(lib.root, first_id)
                self.assertEqual(updated["title"], "VLM 諂媚現象與 PaliGemma 遷移方法比較")
                self.assertEqual(len(planning_store.list_comparisons(lib.root)), 2)

    def test_report_preview_skips_scope_cleans_markdown_and_keeps_valid_easyread_links(self):
        md = (
            "## 比較範圍\n"
            "本報告只比較資料卡提供的兩篇論文：[P1] HAVE THE VISION-LANGUAGE MODELS LOST CONFIDENCE?\n\n"
            "## 主要異同與評估條件\n"
            "- **P1**：VLM-3R 採用 CUT3R 模型 [P1 | 頁 3 | p3-1 | we leverage CUT3R [70], a multi-view geometry model]\n"
            "- **結論**：HAVE THE VISION-LANGUAGE MODELS LOST CONFIDENCE? A STUDY OF SYCOPHANCY IN VLMS 顯示多輪問答下降\n"
        )
        preview = planning_store._strip_markdown_preview(md, dimensions=["研究問題", "核心方法"])
        self.assertNotIn("本報告只比較", preview)
        self.assertNotIn("[P1", preview)
        self.assertNotIn("multi-view geometry", preview)
        self.assertNotIn("**", preview)
        self.assertIn("VLM-3R 採用 CUT3R 模型", preview)
        self.assertIn("Have the Vision-Language Models Lost Confidence? A Study of Sycophancy in VLMs", preview)

        # Boilerplate-only report falls back cleanly to dimension labels
        dim_only = "## 比較範圍\n本報告只比較兩篇論文。\n## 參考論文\n- Alpha"
        self.assertEqual(
            planning_store._strip_markdown_preview(dim_only, dimensions=["研究問題", "核心方法", "限制"]),
            "研究問題 · 核心方法 · 限制",
        )

        # Prompt bans資料卡/此片段 phrasing and keeps single-line easyread:// links in saved reports
        with tempfile.TemporaryDirectory() as tmp:
            lib = Library(Path(tmp))
            app = SimpleNamespace(lib=lib, jobs=SimpleNamespace(enqueue=lambda *a, **kw: None))
            ws1 = _seed_paper(lib, "paper201", title="VLM-3R")
            ws2 = _seed_paper(lib, "paper202", title="VLM-R1")
            p1 = ws1.load("paper")
            p1["meta"]["source_sha256"] = "a" * 64
            (ws1.root / "paper.json").write_text(json.dumps(p1), encoding="utf-8")
            p2 = ws2.load("paper")
            p2["meta"]["source_sha256"] = "b" * 64
            (ws2.root / "paper.json").write_text(json.dumps(p2), encoding="utf-8")
            mat = research_v2.post(app, "/matrices", {
                "title": "VLM 對照",
                "paper_ids": ["paper201", "paper202"],
                "columns": ["方法"],
                "auto_fill": False,
            })["matrix"]
            research_v2.post(app, f"/matrices/{mat['id']}/cells", {"paper_id": "paper201", "column_id": mat["columns"][0]["id"], "value": "Seeded cell"})

            with patch("easyread.engines.run", return_value="# VLM 機制比較\n\n## 主要異同與評估條件\n[在 PaperRead 開啟]\n(easyread://open?sha256=" + ("a" * 64) + ")\n"), \
                 patch("easyread.chat_models.engine_cfg", return_value=({"engine": "mock"}, {"id": "m1", "name": "Mock"})):
                rep = research_v2.post(app, f"/matrices/{mat['id']}/report", {})
                scope = tasks.scope_id(lib.root)
                deadline = time.time() + 5.0
                while time.time() < deadline:
                    t = tasks.get(rep["task"]["id"], scope=scope)
                    if t and t.get("state") == "completed":
                        break
                    time.sleep(0.05)
            saved = planning_store.get_comparison(lib.root, planning_store.list_comparisons(lib.root)[0]["id"])
            self.assertNotIn("] (", saved["content"])
            self.assertIn(f"[在 PaperRead 開啟](easyread://open?sha256={'a' * 64})", saved["content"])
            self.assertIn(f"[在 PaperRead 開啟](easyread://open?sha256={'b' * 64})", saved["content"])


class MatrixRobustnessTests(unittest.TestCase):
    """Edge cases around interrupted, cancelled, forced and partial extraction."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(tmp.cleanup)
        self.lib = Library(Path(tmp.name))
        self.app = SimpleNamespace(lib=self.lib, jobs=SimpleNamespace(enqueue=lambda *a, **kw: None))
        self.pids = ["paperA01", "paperB02"]
        for pid in self.pids:
            _seed_paper(self.lib, pid, title=f"Paper {pid}")
        engine = patch("easyread.chat_models.engine_cfg", return_value=({"engine": "mock"}, {"id": "m1", "name": "Mock"}))
        engine.start()
        self.addCleanup(engine.stop)

    def _matrix(self, columns=("方法",)):
        mat = research_v2.post(self.app, "/matrices", {
            "title": "M", "paper_ids": self.pids, "columns": list(columns), "auto_fill": False})["matrix"]
        self.mid = mat["id"]
        return [c["id"] for c in mat["columns"]]

    def _post(self, sub, body=None):
        return research_v2.post(self.app, f"/matrices/{self.mid}/{sub}", body or {})

    def _cell(self, pid, cid):
        return planning_store.get_matrix(self.lib.root, self.mid)["cells"][pid][cid]

    def _export(self, fmt):
        return research_v2.get(self.app, f"/api/research/v2/matrices/{self.mid}/export?format={fmt}")["content"]

    def _wait(self, *states, timeout=6.0):
        states = states or ("completed", "failed", "cancelled")
        deadline = time.time() + timeout
        while time.time() < deadline:
            task = matrix.current_fill_task(self.lib.root, self.mid)
            if task and task["state"] in states:
                return task
            time.sleep(0.02)
        self.fail(f"fill task never reached {states}")

    @staticmethod
    def _reply(prompt, value):
        specs = json.loads(prompt.split("目標維度：")[1].split("\n")[0])
        return json.dumps({"columns": [{"column_id": c["column_id"], "reported": True, "value": f"{value} {c['name']}",
                                        "evidence": [{"block_id": "b2", "page": 2, "quote": "q"}]} for c in specs]})

    def test_restart_releases_cells_left_running(self):
        cid, other = self._matrix(["方法", "限制"])
        root = self.lib.root
        for pid, col, value in (("paperA01", cid, "Kept"), ("paperA01", other, "論文未報告"), ("paperB02", cid, "")):
            planning_store.update_matrix_cell(root, self.mid, pid, col, value=value, status="running")
        planning_store.recover_interrupted(root)
        self.assertEqual(self._cell("paperA01", cid)["status"], "filled")
        self.assertEqual(self._cell("paperA01", other)["status"], "not_reported")
        self.assertEqual(self._cell("paperB02", cid)["status"], "empty")

    def test_cancelled_or_failed_re_extraction_keeps_previous_content(self):
        cid, = self._matrix()
        with patch("easyread.engines.run", side_effect=lambda cfg, prompt, *a: self._reply(prompt, "Old")):
            self._post("fill")
            self._wait("completed")
        entered = threading.Event()

        def slow(cfg, prompt, cwd, attachments, cancel, meter):
            entered.set()
            cancel.wait(5)
            raise matrix.engines.Cancelled()

        with patch("easyread.engines.run", side_effect=slow):
            task = self._post("fill", {"paper_ids": ["paperA01"], "force": True})["task"]
            self.assertTrue(entered.wait(5))
            self.assertEqual(self._cell("paperA01", cid)["status"], "running")
            tasks.cancel(task["id"])
            self._wait("cancelled")
        cell = self._cell("paperA01", cid)
        self.assertEqual((cell["status"], cell["value"]), ("filled", "Old 方法"))

        with patch("easyread.engines.run", side_effect=RuntimeError("quota exceeded")):
            self._post("fill", {"paper_ids": ["paperA01"], "force": True})
            self._wait("failed")
        cell = self._cell("paperA01", cid)
        self.assertEqual((cell["status"], cell["value"]), ("filled", "Old 方法"))
        self.assertIn("quota exceeded", cell["error"])

    def test_requests_made_while_filling_are_not_lost(self):
        cid, = self._matrix()
        gate, entered, calls = threading.Event(), threading.Event(), []

        def run(cfg, prompt, *args):
            calls.append(prompt)
            entered.set()
            gate.wait(5)
            return self._reply(prompt, f"v{len(calls)}")

        with patch("easyread.engines.run", side_effect=run):
            first = self._post("fill")["task"]
            self.assertTrue(entered.wait(5))
            added = self._post("columns", {"name": "資料集", "auto_fill": True})
            forced = self._post("fill", {"paper_ids": ["paperA01"], "column_ids": [cid], "force": True})["task"]
            self.assertEqual({added["fill_task"]["id"], forced["id"]}, {first["id"]})
            gate.set()
            self._wait("completed")
        self.assertEqual(self._cell("paperB02", added["column"]["id"])["status"], "filled")
        # Extracted once by the original request and once more by the forced one.
        self.assertEqual(sum("Paper paperA01" in p and cid in p for p in calls), 2)

    def test_exports_and_report_separate_missing_from_not_reported(self):
        cid, other = self._matrix(["方法", "限制"])
        root = self.lib.root
        with self.assertRaisesRegex(ValueError, "還沒有任何內容"):
            self._post("report")
        planning_store.update_matrix_cell(root, self.mid, "paperA01", cid, value="論文未報告", status="not_reported")
        planning_store.update_matrix_cell(root, self.mid, "paperA01", other, status="error", error="x")
        row_a, row_b = [line for line in self._export("csv").splitlines() if "Paper paper" in line]
        self.assertIn("論文未報告,抽取失敗", row_a)
        self.assertIn("尚未抽取,尚未抽取", row_b)
        prompts = []
        with patch("easyread.engines.run", side_effect=lambda cfg, prompt, *a: prompts.append(prompt) or "# T\n\nbody"):
            task = self._post("report")["task"]
            deadline = time.time() + 5
            while tasks.get(task["id"])["state"] not in ("completed", "failed") and time.time() < deadline:
                time.sleep(0.02)
        self.assertIn("**限制**：尚未抽取", prompts[0])

    def test_csv_export_neutralises_formulas_but_keeps_numbers(self):
        cid, other = self._matrix(["方法", "指標"])
        self._post("cells", {"paper_id": "paperA01", "column_id": cid, "value": '=HYPERLINK("http://x")'})
        self._post("cells", {"paper_id": "paperA01", "column_id": other, "value": "-3.5%"})
        content = self._export("csv")
        self.assertIn("'=HYPERLINK", content)
        self.assertIn(",-3.5%", content)

    def test_clearing_a_cell_unlocks_it_and_bad_edits_are_rejected(self):
        cid, = self._matrix()
        self._post("cells", {"paper_id": "paperA01", "column_id": cid, "value": "Mine"})
        self.assertTrue(self._cell("paperA01", cid)["edited_by_user"])
        self._post("cells", {"paper_id": "paperA01", "column_id": cid, "value": "  "})
        cell = self._cell("paperA01", cid)
        self.assertEqual((cell["edited_by_user"], cell["status"], cell["value"]), (False, "empty", ""))
        for body in ({"paper_id": "nope", "column_id": cid, "value": "x"},
                     {"paper_id": "paperA01", "column_id": "nope", "value": "x"},
                     {"paper_id": "paperA01", "column_id": cid, "value": "x" * (matrix.MAX_CELL_CHARS + 1)}):
            with self.assertRaises(ValueError):
                self._post("cells", body)

    def test_duplicate_column_names_are_rejected(self):
        first, second = self._matrix(["Method", "資料集"])
        with self.assertRaisesRegex(ValueError, "已有名為"):
            self._post("columns", {"name": "method"})
        with self.assertRaisesRegex(ValueError, "已有名為"):
            self._post(f"columns/{second}/update", {"name": "METHOD"})
        self._post(f"columns/{first}/update", {"name": "Method", "prompt_hint": "same name is fine"})

    def test_papers_outside_the_library_stay_listed_but_are_not_extracted(self):
        cid, = self._matrix()
        _seed_paper(self.lib, "paperC03", title="Paper paperC03")
        self._post("update", {"add_paper_ids": ["paperC03"]})
        shutil.move(str(self.lib.root / "paperB02"), str(self.lib.root / ".gone"))
        updated = self._post("update", {"paper_ids": ["paperB02", "paperC03"]})["matrix"]
        self.assertEqual(updated["paper_ids"], ["paperB02", "paperC03"])
        with patch("easyread.engines.run", side_effect=lambda cfg, prompt, *a: self._reply(prompt, "New")):
            self.assertEqual(self._post("fill")["queued_cells"], 1)
            self._wait("completed")
        self.assertEqual(self._cell("paperB02", cid)["status"], "empty")
        self.assertIn("已不在文獻庫", self._export("markdown"))
        with self.assertRaisesRegex(ValueError, "不足 2 篇"):
            self._post("report")

    def test_matrix_is_kept_when_filling_cannot_start(self):
        with patch("easyread.chat_models.engine_cfg", side_effect=ValueError("no model")):
            res = research_v2.post(self.app, "/matrices", {"title": "M", "paper_ids": self.pids, "columns": ["方法"]})
        self.assertIsNone(res["fill_task"])
        self.assertEqual(res["fill_error"], "no model")
        self.assertIsNotNone(planning_store.get_matrix(self.lib.root, res["matrix"]["id"]))


class MustReadRadarTests(unittest.TestCase):
    def _library(self, tmp):
        lib = Library(Path(tmp))
        _seed_paper(
            lib, "paper001", title="Foundational Paper One", year="2021", doi="10.1000/p1",
            blocks=[
                {"id": "h1", "type": "heading", "page": 1, "num": "2", "en": "Related Work"},
                {"id": "b5", "type": "paragraph", "page": 3, "en": "Transformers [1] replaced recurrence entirely."},
            ],
            references=[
                {"id": "1", "text": "Vaswani et al. (2017). Attention Is All You Need. doi:10.5555/attn"},
                {"id": "2", "text": "Isolated Uncited Ref (2019). Single Paper Only. doi:10.5555/single"},
            ],
        )
        _seed_paper(
            lib, "paper002", title="Followup Paper Two", year="2023", doi="10.1000/p2",
            references=[
                {"id": "r1", "text": "Smith et al. (2021). Foundational Paper One. https://doi.org/10.1000/p1"},
                {"id": "r2", "text": "A. Vaswani, N. Shazeer (2017). Attention Is All You Need. 10.5555/attn"},
            ],
        )
        _seed_paper(
            lib, "paper003", title="Vision Paper Three", year="2024",
            references=[{"id": "r1", "text": "He et al. (2016). Deep Residual Learning for Image Recognition. CVPR."}],
        )
        item = json.loads((lib.root / "paper003" / "item.json").read_text(encoding="utf-8"))
        item["tags"] = ["CV/Backbones"]
        (lib.root / "paper003" / "item.json").write_text(json.dumps(item), encoding="utf-8")
        return lib, SimpleNamespace(lib=lib)

    def test_radar_ranks_co_cited_gaps_with_citing_context(self):
        with tempfile.TemporaryDirectory() as tmp:
            lib, app = self._library(tmp)
            res = research_v2.get(app, "/api/research/v2/radar")
            self.assertEqual(res["total"], 1)
            hub = res["hubs"][0]
            self.assertEqual(hub["doi"], "10.5555/attn")
            self.assertEqual(hub["co_citation_count"], 2)
            self.assertEqual(hub["title"], "Attention Is All You Need")
            self.assertEqual({c["id"] for c in hub["cited_by"]}, {"paper001", "paper002"})
            first = next(c for c in hub["cited_by"] if c["id"] == "paper001")
            self.assertEqual(first["ref_id"], "1")
            self.assertTrue(first["fingerprint"])
            self.assertEqual(first["passages"][0]["block"], "b5")
            self.assertEqual(first["passages"][0]["section"], "2 Related Work")
            self.assertIn("Transformers [1]", first["passages"][0]["excerpt"])

            # Threshold 1 surfaces single-citation entries; library papers never appear.
            loose = research_v2.get(app, "/api/research/v2/radar?min=1")
            titles = {h["title"] for h in loose["hubs"]}
            self.assertIn("Single Paper Only", titles)
            self.assertNotIn("Foundational Paper One", titles)
            self.assertEqual(research_v2.get(app, "/api/research/v2/radar?min=1&year_from=2018")["total"], 1)
            self.assertEqual(research_v2.get(app, "/api/research/v2/radar?min=1&q=residual")["total"], 1)

            # Category scope includes sub-categories; seeds scope only counts the picked papers.
            cv = research_v2.get(app, "/api/research/v2/radar?scope=category&category=CV&min=1")
            self.assertEqual([h["title"] for h in cv["hubs"]], ["Deep Residual Learning for Image Recognition"])
            seeds = research_v2.get(app, "/api/research/v2/radar?scope=seeds&seeds=paper001,paper002,paper003&min=2")
            self.assertEqual((seeds["total"], seeds["scope_count"]), (1, 3))
            self.assertEqual(research_v2.get(app, "/api/research/v2/radar?scope=seeds&seeds=paper001,paper003,paper002&min=3")["total"], 0)
            with self.assertRaises(ValueError):
                research_v2.get(app, "/api/research/v2/radar?scope=seeds&seeds=paper001,paper002")
            self.assertEqual(research_v2.get(app, "/api/research/v2/radar/summary?category=NLP")["count"], 1)

    def test_radar_ignore_survives_alias_changes_and_can_be_restored(self):
        with tempfile.TemporaryDirectory() as tmp:
            lib, app = self._library(tmp)
            hub = research_v2.get(app, "/api/research/v2/radar")["hubs"][0]
            research_v2.post(app, "/radar/ignore", {"hub": {"id": hub["id"], "aliases": hub["aliases"]}})
            hidden = research_v2.get(app, "/api/research/v2/radar")
            self.assertEqual((hidden["total"], hidden["ignored_count"]), (0, 1))
            shown = research_v2.get(app, "/api/research/v2/radar?show_ignored=1")
            self.assertTrue(shown["hubs"][0]["ignored"])
            research_v2.post(app, "/radar/ignore", {"hub": {"id": hub["id"], "aliases": hub["aliases"]}, "ignored": False})
            self.assertEqual(research_v2.get(app, "/api/research/v2/radar")["total"], 1)

    def test_radar_preview_is_lazy_and_cached(self):
        with tempfile.TemporaryDirectory() as tmp:
            lib, app = self._library(tmp)
            hub = research_v2.get(app, "/api/research/v2/radar")["hubs"][0]
            found = {"title": "Attention Is All You Need", "authors": "Ashish Vaswani", "year": "2017",
                     "venue": "NeurIPS", "doi": "10.5555/attn", "arxiv": "1706.03762", "pdf_url": "", "page_url": ""}
            with patch("easyread.citation_resolve._lookup_openalex_doi", return_value=found) as lookup, \
                 patch.object(research_v2, "_openalex", return_value={"abstract_inverted_index": {"Attention": [0], "works": [1]}}):
                first = research_v2.post(app, "/radar/preview", {"hub": hub})["preview"]
                second = research_v2.post(app, "/radar/preview", {"hub": hub})["preview"]
            self.assertEqual(lookup.call_count, 1)
            self.assertEqual(first, second)
            self.assertEqual(first["pdf_kind"], "arxiv")
            self.assertEqual(first["abstract"], "Attention works")
            self.assertIn("scholar.google.com", first["scholar_url"])

    def test_radar_preview_retries_after_an_empty_lookup(self):
        with tempfile.TemporaryDirectory() as tmp:
            lib, app = self._library(tmp)
            hub = research_v2.get(app, "/api/research/v2/radar")["hubs"][0]
            found = {"title": "Attention Is All You Need", "doi": "10.5555/attn", "arxiv": "1706.03762"}
            with patch("easyread.citation_resolve._lookup_openalex_doi", side_effect=[None, found]), \
                 patch("easyread.citation_resolve.search_candidates", return_value=[]), \
                 patch.object(research_v2, "_openalex", return_value={}):
                self.assertFalse(research_v2.post(app, "/radar/preview", {"hub": hub})["preview"]["found"])
                self.assertTrue(research_v2.post(app, "/radar/preview", {"hub": hub})["preview"]["found"])

    def test_radar_reuses_parsed_bibliographies_until_a_paper_changes(self):
        with tempfile.TemporaryDirectory() as tmp:
            lib, app = self._library(tmp)
            with patch("easyread.research.radar.citations.co_citation_hubs", wraps=citations.co_citation_hubs) as parse:
                research_v2.get(app, "/api/research/v2/radar?min=1")
                research_v2.get(app, "/api/research/v2/radar?min=1&q=residual")
                self.assertEqual(parse.call_count, 1)
                _seed_paper(lib, "paper004", title="Fourth Paper", references=[
                    {"id": "1", "text": "Lee et al. (2020). A Brand New Reference Title. doi:10.5555/new"}])
                titles = {h["title"] for h in research_v2.get(app, "/api/research/v2/radar?min=1")["hubs"]}
                self.assertEqual(parse.call_count, 2)
            self.assertIn("A Brand New Reference Title", titles)

    def test_radar_accepts_a_reversed_year_range(self):
        with tempfile.TemporaryDirectory() as tmp:
            _, app = self._library(tmp)
            self.assertEqual(research_v2.get(app, "/api/research/v2/radar?min=1&year_from=2018&year_to=2015")["total"], 2)

    def test_radar_titles_are_cleaned_from_numbered_bibliography_entries(self):
        cases = {
            "[1] A. Vaswani, N. Shazeer, N. Parmar et al. Attention is all you need. In Advances in Neural Information Processing Systems, 2017. arXiv:1706.03762":
                ("Attention is all you need", "A. Vaswani, N. Shazeer, N. Parmar et al", "Advances in Neural Information Processing Systems"),
            "[3] D. P. Kingma, J. Ba. Adam: A method for stochastic optimization. In ICLR, 2015. arXiv:1412.6980":
                ("Adam: A method for stochastic optimization", "D. P. Kingma, J. Ba", "ICLR"),
        }
        for raw, (title, authors, venue) in cases.items():
            with self.subTest(raw=raw[:30]):
                guessed = citations._guess_title(raw)
                self.assertEqual(guessed, title)
                self.assertEqual(citations._venue_and_authors(raw, guessed), (authors, venue))

    def test_radar_clusters_mixed_doi_and_title_only_cocitations(self):
        with tempfile.TemporaryDirectory() as tmp:
            lib = Library(Path(tmp))
            _seed_paper(
                lib, "paper001", title="First Citing Study", year="2023",
                references=[{"id": "r1", "text": "Vaswani et al. (2017). Attention Is All You Need. arXiv:1706.03762"}],
            )
            _seed_paper(
                lib, "paper002", title="Second Citing Study", year="2024",
                references=[{"id": "r1", "text": 'A. Vaswani, N. Shazeer (2017). "Attention Is All You Need." NeurIPS.'}],
            )
            hubs = [h for h in citations.co_citation_hubs(lib)["hubs"] if h["co_citation_count"] >= 2]
            self.assertEqual(len(hubs), 1)
            self.assertEqual(hubs[0]["arxiv"], "1706.03762")

    def test_report_prompt_forbids_leaking_untrusted_input_notice(self):
        prompt = matrix._report_prompt(
            [{"title": "Paper A"}],
            ["Summary card"],
            ["方法"],
            "方法比較",
        )
        self.assertIn("切勿將", prompt)
        self.assertIn("寫入報告正文", prompt)

    def test_format_pdf_errors_deduplicates_and_cleans_punctuation(self):
        raw = [
            "找到《BLEU》，但沒有可公開下載的 PDF。請自行下載。",
            "這個網頁裡沒找到能下載的 PDF。",
        ]
        formatted = research_v2._format_pdf_errors(raw)
        self.assertNotIn("。；", formatted)
        self.assertNotIn("這個網頁裡沒找到能下載的 PDF", formatted)
        self.assertFalse(formatted.endswith(("。", "；")))

    def test_radar_cleans_swapped_authors_stars_pages_backrefs_year_and_acronyms(self):
        with tempfile.TemporaryDirectory() as tmp:
            lib = Library(Path(tmp))
            refs = [
                # Case 1: long author list + OCR decimal split "2. 5-vl" + arXiv preprint + backref "6, 7"
                {"id": "r1", "text": "Shuai Bai, Keqin Chen, Xuejing Liu, Jialin Wang, Wenbin Ge, Sibo Song, Kai Dang, Peng Wang, Shijie Wang, Jun Tang, et al. Qwen2. 5-vl technical report. *arXiv preprint arXiv:2502.13923*, 2025. 6, 7"},
                # Case 2: trailing ", 2024" in title + "*NeurIPS*, . 2" + acronym preservation
                {"id": "r2", "text": "Gemini Team, Rohan Anil, Sebastian Borgeaud, Jean-Baptiste Alayrac, et al. Gemini: a family of highly capable multimodal models, 2024. *NeurIPS*, 2023. 2"},
                # Case 3: ICML, pages ..., . 2 + Blip-2 acronym + Proceedings not stripped to roceedings
                {"id": "r3", "text": "Junnan Li, Dongxu Li, Silvio Savarese, and Steven Hoi. Blip-2: Bootstrapping language-image pre-training. In Proceedings of ICML, pages 19730–19742, 2023. 2"},
                # Case 4: *Science China Information Sciences*, 67(12):220101, 2024. 3 + gpt-4v
                {"id": "r4", "text": "Zhe Chen, Weiyun Wang, Hao Tian, et al. How far are we to gpt-4v? closing the gap. *Science China Information Sciences*, 67(12):220101, 2024. 3"},
            ]
            _seed_paper(lib, "paper001", title="Citing Study 1", year="2025", references=refs)
            _seed_paper(lib, "paper002", title="Citing Study 2", year="2026", references=refs)
            hubs = [h for h in citations.co_citation_hubs(lib)["hubs"] if h["co_citation_count"] >= 2]
            by_id_or_title = {h["title"]: h for h in hubs}

            qwen = next(h for h in hubs if h.get("arxiv") == "2502.13923")
            self.assertEqual(qwen["title"], "Qwen2.5-VL technical report")
            self.assertIn("Shuai Bai", qwen["authors"])
            self.assertEqual(qwen["venue"], "")

            gem = next(h for h in hubs if "Gemini:" in h["title"])
            self.assertFalse(gem["title"].endswith("2024"))
            self.assertEqual(gem["venue"], "NeurIPS")

            blip = next(h for h in hubs if h["title"].startswith("BLIP-2:"))
            self.assertEqual(blip["venue"], "Proceedings of ICML")
            self.assertNotIn("pages", blip["venue"])

            scis = next(h for h in hubs if "GPT-4V" in h["title"])
            self.assertEqual(scis["venue"], "Science China Information Sciences, 67(12):220101")
            for hub in hubs:
                self.assertNotIn("*", hub["title"])
                self.assertNotIn("*", hub["venue"])


if __name__ == "__main__":
    unittest.main()
