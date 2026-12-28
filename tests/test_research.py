from __future__ import annotations

import hashlib
import json
import shutil
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from easyread import planning_store, prefs
from easyread.research import api, index, matrix, markdown, obsidian_export, proposals, tasks
from easyread.research.store import normalize_folders


class ResearchIndexTest(unittest.TestCase):
    def test_cjk_chunks_stay_below_embedding_safe_character_bound(self):
        body = "研究方法與視覺表徵。" * 120
        text = "---\nresearch_id: test-note\ntype: topic\n---\n\n# 主題\n\n" + body
        note = markdown.parse_note(Path("topic.md"), "topic.md", text)
        pieces = markdown.chunks(note, text)
        self.assertGreater(len(pieces), 1)
        self.assertTrue(all(len(piece) <= 320 for _, piece in pieces))

    def test_search_keeps_cjk_substring_fallback_and_kind_filter(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            folder = root / "Research" / "Topics"
            folder.mkdir(parents=True)
            (folder / "vision.md").write_text(
                "---\nresearch_id: topic-1\ntype: topic\n---\n\n# 視覺表徵\n\n跨模態視覺表徵的研究問題。\n", encoding="utf-8")
            state = root / ".research-os"
            state.mkdir()
            with mock.patch.object(index, "vault_path", lambda: root), \
                 mock.patch.object(index, "state_dir", lambda: state), \
                 mock.patch.object(index, "_embedder", lambda: None), \
                 mock.patch.object(tasks, "submit", lambda kind, runner: {"id": "test-task", "kind": kind, "state": "queued"}):
                result = index.search("模態視覺", kind="topic")
                wrong_kind = index.search("模態視覺", kind="question")
            self.assertEqual(len(result["results"]), 1)
            self.assertEqual(result["results"][0]["title"], "視覺表徵")
            self.assertEqual(wrong_kind["results"], [])

    def test_index_folders_reject_paths_outside_vault_and_hidden_folders(self):
        for invalid in ("/outside", "../outside", "Research/../outside", ".private", "Research/.private", "C:\\outside"):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                normalize_folders([invalid])


class MatrixPaperTextTest(unittest.TestCase):
    class Workspace:
        def __init__(self, identity: str, title: str):
            self.id = identity
            self.data = {"paper": {"meta": {"title_en": title, "source_sha256": hashlib.sha256(identity.encode()).hexdigest()},
                                   "blocks": [{"id": "b1", "type": "heading", "en": "Method", "page": 1},
                                              {"id": "b2", "type": "paragraph", "en": "A method using attention.", "page": 2},
                                              {"id": "b3", "type": "paragraph", "en": "Evaluated on Dataset A.", "page": 3}]},
                         "reader": {"notes": {"n1": {"anchor": "b2", "quote": "attention", "body": "Check cost."}},
                                    "paper_note": {"body": "My method summary"}}}

        def load(self, name):
            return self.data.get(name)

    class Library:
        def __init__(self):
            self.items = {"paper-1": MatrixPaperTextTest.Workspace("paper-1", "Paper One"),
                          "paper-2": MatrixPaperTextTest.Workspace("paper-2", "Paper Two")}

        def ws(self, identity):
            return self.items.get(identity)

    def test_full_paper_context_includes_blocks_and_my_notes(self):
        paper, chunks = matrix._paper_text(self.Library().ws("paper-1"))
        joined = "\n".join(chunks)
        self.assertEqual(paper["title"], "Paper One")
        for expected in ("b1 p.1", "b2 p.2", "b3 p.3", "個人批註", "My method summary"):
            self.assertIn(expected, joined)

    def test_paper_text_rejects_pdf_changed_since_parsing(self):
        with tempfile.TemporaryDirectory() as temp:
            ws = self.Library().ws("paper-1")
            ws.root = Path(temp)
            (ws.root / "source.pdf").write_bytes(b"changed PDF")
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                matrix._paper_text(ws)


class ReportApiTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.lib_root = self.root / "library"
        self.state_dir = self.root / ".research-os"
        self.lib_root.mkdir()
        planning_store.init(self.lib_root)
        self.app = SimpleNamespace(lib=SimpleNamespace(root=self.lib_root, all=lambda: [], ws=lambda _id: None))

    def tearDown(self):
        self.temp.cleanup()

    def _save_sample(self, title="測試跨論文比較", content="## 比較範圍\n\n摘要內容"):
        return planning_store.save_comparison(self.lib_root, {
            "title": title,
            "paper_ids": ["p1", "p2"],
            "papers": [{"id": "p1", "title": "Paper One"}, {"id": "p2", "title": "Paper Two"}],
            "dimensions": ["核心方法"],
            "focus": "資料效率",
            "content": content,
            "model": "test-model",
            "usage": {},
            "status": "saved",
        })

    def test_status_and_reports_crud_without_vault(self):
        with mock.patch("easyread.research.api.vault_path", lambda: None), \
             mock.patch("easyread.research.store.vault_path", lambda: None), \
             mock.patch.object(proposals, "state_dir", lambda: self.state_dir), \
             mock.patch("easyread.research.api.config.load", lambda: {"chat": {"default": ""}}), \
             mock.patch("easyread.research.api.chat_models.models", lambda _cfg: []):
            empty_status = api.get(self.app, "/api/research/v1/status")
            self.assertFalse(empty_status["configured"])
            self.assertEqual(empty_status["vault"], "")
            self.assertNotIn("latest_comparison", empty_status)

            saved = self._save_sample()

            listed = api.get(self.app, "/api/research/v1/reports")
            self.assertEqual([item["id"] for item in listed["reports"]], [saved["id"]])

            detail = api.get(self.app, f"/api/research/v1/reports/{saved['id']}")
            self.assertEqual(detail["id"], saved["id"])
            self.assertIn("摘要內容", detail["content"])

            renamed = api.post(self.app, f"/reports/{saved['id']}/title", {"title": "更新後比較名稱"})
            self.assertEqual(renamed["title"], "更新後比較名稱")
            self.assertEqual(api.get(self.app, f"/api/research/v1/reports/{saved['id']}")["title"], "更新後比較名稱")

            deleted = api.post(self.app, f"/reports/{saved['id']}/delete", {})
            self.assertTrue(deleted["deleted"])
            self.assertEqual(api.get(self.app, "/api/research/v1/reports")["reports"], [])
            with self.assertRaises(ValueError):
                api.get(self.app, f"/api/research/v1/reports/{saved['id']}")

    def test_api_export_obsidian_and_vault_clear(self):
        vault_root = self.root / "obsidian-vault"
        vault_root.mkdir()
        saved = self._save_sample(title="Vault Export Test")
        prefs_file = self.root / "prefs.json"

        def load_prefs():
            if not prefs_file.is_file():
                return {}
            return json.loads(prefs_file.read_text(encoding="utf-8"))

        def save_prefs(patch):
            cur = load_prefs()
            for key, val in patch.items():
                if isinstance(val, dict) and isinstance(cur.get(key), dict):
                    cur[key] = {**cur[key], **val}
                else:
                    cur[key] = val
            prefs_file.write_text(json.dumps(cur, ensure_ascii=False), encoding="utf-8")

        with mock.patch.object(prefs, "load", load_prefs), \
             mock.patch.object(prefs, "save", save_prefs), \
             mock.patch("easyread.config.HOME", self.root), \
             mock.patch("easyread.config.library_dir", lambda: self.lib_root), \
             mock.patch.object(proposals, "state_dir", lambda: self.state_dir), \
             mock.patch("easyread.research.api.config.load", lambda: {"chat": {"default": ""}}), \
             mock.patch("easyread.research.api.chat_models.models", lambda _cfg: []):
            with self.assertRaises(ValueError):
                api.post(self.app, f"/reports/{saved['id']}/export-obsidian", {})

            setup_res = api.post(self.app, "/setup", {"vault": str(vault_root)})
            self.assertTrue(setup_res["configured"])
            self.assertEqual(api.get(self.app, "/api/research/v1/status")["configured"], True)

            export_res = api.post(self.app, f"/reports/{saved['id']}/export-obsidian", {})
            self.assertEqual(len(export_res["written"]), 1)
            rel_path = export_res["written"][0]
            self.assertTrue((vault_root / rel_path).is_file())
            self.assertEqual(export_res["report"]["obsidian_path"], rel_path)
            index_data = json.loads((vault_root / "Research" / ".paperread-index.json").read_text(encoding="utf-8"))
            self.assertEqual(index_data["documents"][f"comparison:{saved['id']}"]["path"], rel_path)

            cleared = api.post(self.app, "/vault/clear", {})
            self.assertEqual(cleared, {"vault": "", "configured": False})
            status_after = api.get(self.app, "/api/research/v1/status")
            self.assertFalse(status_after["configured"])
            self.assertEqual(status_after["vault"], "")

    def test_api_vault_clear_and_edge_cases(self):
        vault_root = self.root / "obsidian-vault"
        vault_root.mkdir()
        prefs_file = self.root / "prefs.json"

        def load_prefs():
            return json.loads(prefs_file.read_text(encoding="utf-8")) if prefs_file.is_file() else {}

        def save_prefs(patch):
            cur = load_prefs()
            for key, val in patch.items():
                cur[key] = {**cur[key], **val} if isinstance(val, dict) and isinstance(cur.get(key), dict) else val
            prefs_file.write_text(json.dumps(cur, ensure_ascii=False), encoding="utf-8")

        with mock.patch.object(prefs, "load", load_prefs), \
             mock.patch.object(prefs, "save", save_prefs), \
             mock.patch("easyread.config.HOME", self.root), \
             mock.patch("easyread.config.library_dir", lambda: self.lib_root), \
             mock.patch.object(proposals, "state_dir", lambda: self.state_dir), \
             mock.patch("easyread.research.api.config.load", lambda: {"chat": {"default": ""}}), \
             mock.patch("easyread.research.api.chat_models.models", lambda _cfg: []):
            setup_res = api.post(self.app, "/setup", {"vault": str(vault_root)})
            self.assertTrue(setup_res["configured"])
            self.assertTrue(api.get(self.app, "/api/research/v1/status")["configured"])

            cleared = api.post(self.app, "/vault/clear", {})
            self.assertEqual(cleared, {"vault": "", "configured": False})
            status_after = api.get(self.app, "/api/research/v1/status")
            self.assertFalse(status_after["configured"])
            self.assertEqual(status_after["vault"], "")

            saved = self._save_sample()
            with self.assertRaises(ValueError):
                api.post(self.app, f"/reports/{saved['id']}/title", {"title": "   "})
            with self.assertRaises(ValueError):
                api.get(self.app, "/api/research/v1/reports/")
            for bad_post in ("/reports//title", "/reports//delete", "/reports//export-obsidian"):
                with self.subTest(bad_post=bad_post), self.assertRaisesRegex(ValueError, "Research API"):
                    api.post(self.app, bad_post, {"title": "Valid"})
            with self.assertRaises(ValueError):
                api.post(self.app, "/reports/nonexistent-id/delete", {})


class ProposalConflictTest(unittest.TestCase):
    def test_accept_refuses_to_overwrite_note_changed_after_review(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            note = root / "Research" / "Questions" / "Existing.md"
            note.parent.mkdir(parents=True)
            original = '---\nresearch_id: "id-1"\ntype: "question"\nplugin_field: "keep"\n---\n\n# Existing\n\nOld body\n'
            note.write_text(original, encoding="utf-8")
            state = root / ".research-os"
            changed = original.replace("Old body", "A concurrent Obsidian edit")
            def concurrent_edit(*args, **kwargs):
                note.write_text(changed, encoding="utf-8")
                return "## Current Evidence\n\nDraft body"
            with mock.patch.object(proposals, "vault_path", lambda: root), \
                 mock.patch("easyread.research.store.vault_path", lambda: root), \
                 mock.patch.object(proposals, "state_dir", lambda: state), \
                 mock.patch.object(proposals.workflows, "gather", lambda *args, **kwargs: {"sources": []}), \
                 mock.patch("easyread.chat_models.engine_cfg", lambda *args, **kwargs: ({"engine": "test"}, {"id": "test", "name": "Test"})), \
                 mock.patch("easyread.engines.for_translation", lambda cfg: cfg), \
                 mock.patch("easyread.engines.run", concurrent_edit):
                proposal = proposals.create("Existing", "question", "Update current evidence", object(), target="Research/Questions/Existing.md")
                result = proposals.decide(proposal["id"], accept=True)
            self.assertEqual(result["status"], "conflict")
            self.assertEqual(note.read_text(encoding="utf-8"), changed)


class PtBrResearchLocalizationTest(unittest.TestCase):
    def test_pt_br_workflows_and_citations(self):
        from easyread.research import workflows
        with mock.patch("easyread.i18n.lang", return_value="pt-BR"):
            prompt = workflows._prompt("Qual é a contribuição?", "question", [])
            self.assertIn("Brazilian Portuguese", prompt)
            self.assertIn("Não informado", prompt)
            cited = workflows._cite_body("Afirmação [S1].", [{"title": "A", "page": 2, "href": "easyread://open?sha256=" + "a" * 64}])
            self.assertIn("## Fontes de evidência", cited)
            self.assertIn("Voltar ao PaperRead", cited)
            self.assertIn("parágrafo", cited)

    def test_pt_br_create_topic_template(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            state = root / ".research-os"
            with mock.patch("easyread.i18n.lang", return_value="pt-BR"), \
                 mock.patch.object(proposals, "vault_path", lambda: root), \
                 mock.patch.object(proposals, "state_dir", lambda: state):
                proposal = proposals.create_topic("Visão Computacional")
            self.assertIn("## Escopo do tema", proposal["content"])
            self.assertIn("## Matriz de pesquisa do tema", proposal["content"])
            self.assertEqual(proposal["task"], "Criar modelo vazio de nota de tema")


if __name__ == "__main__":
    unittest.main()
