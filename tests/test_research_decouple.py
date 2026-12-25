from __future__ import annotations

import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import shutil
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

from easyread import config, engines, launch, library_search, planning_store, prefs, server
from easyread.library import Library
from easyread.research import index, store as research_store


class ResearchDecoupleTest(unittest.TestCase):
    def setUp(self):
        self.temp = Path(tempfile.mkdtemp(prefix="er-decouple-"))
        self.addCleanup(shutil.rmtree, self.temp, ignore_errors=True)
        self.home = self.temp / "home"
        self.home.mkdir(parents=True, exist_ok=True)
        self.lib_dir = self.temp / "lib1"
        self.lib_dir.mkdir(parents=True, exist_ok=True)
        self.state_dir = self.home / ".research-os"
        self.state_dir.mkdir(parents=True, exist_ok=True)

        self.patchers = [
            mock.patch.object(config, "HOME", self.home),
            mock.patch.object(config, "CONFIG_PATH", self.home / "config.json"),
            mock.patch.dict(os.environ, {"EASYREAD_LIBRARY": str(self.lib_dir)}),
            mock.patch.object(index, "state_dir", return_value=self.state_dir),
            mock.patch.object(research_store, "state_dir", return_value=self.state_dir),
            mock.patch.object(index, "_MODEL", None),
        ]
        for p in self.patchers:
            p.start()
            self.addCleanup(p.stop)
        index._invalidate_vec_cache()
        self.lib = Library(self.lib_dir)

    def _add_paper(
        self,
        lib: Library,
        pid: str,
        title_en: str,
        blocks: list[dict],
        *,
        title_zh: str = "",
        tags: list[str] | None = None,
        reader: dict | None = None,
    ):
        ws_dir = lib.root / pid
        ws_dir.mkdir(parents=True, exist_ok=True)
        (ws_dir / "paper.json").write_text(
            json.dumps(
                {
                    "meta": {
                        "title_en": title_en,
                        "title_zh": title_zh,
                        "source_sha256": (pid * 64)[:64].ljust(64, "0"),
                    },
                    "blocks": blocks,
                    "translation": {"done_pages": [1]},
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        (ws_dir / "item.json").write_text(
            json.dumps({"tags": tags or [], "status": "unread"}, ensure_ascii=False),
            encoding="utf-8",
        )
        (ws_dir / "reader.json").write_text(
            json.dumps(
                reader or {"schema": 2, "rev": 1, "notes": {}, "paper_note": {}},
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )

    def test_index_library_without_vault_and_purges_stale_vault_when_cleared(self):
        self._add_paper(
            self.lib,
            "paper-a",
            "Decoupled Paper",
            [{"id": "b1", "type": "para", "page": 1, "en": "Local library works without Obsidian."}],
        )
        with mock.patch.object(index, "vault_path", return_value=None):
            res = index.index_library(self.lib, semantic=False)
            self.assertEqual(res["papers"], 1)
            self.assertEqual(res["paper_updates"], 1)
            self.assertEqual(res["errors"], [])

            # Backward-compatible alias succeeds when library is provided even with no vault
            alias_res = index.index_vault(library=self.lib, semantic=False)
            self.assertEqual(alias_res["papers"], 1)

            # Without library and without vault, index_vault still reports error
            with self.assertRaises(ValueError):
                index.index_vault(library=None, semantic=False)

        # Now configure a temporary vault with a note, index both, then clear vault
        vault = self.temp / "vault"
        note_dir = vault / "Research" / "Topics"
        note_dir.mkdir(parents=True)
        (note_dir / "vault-note.md").write_text(
            "---\nresearch_id: v1\ntype: topic\n---\n\n# Vault Topic\n\nObsidian note content.\n",
            encoding="utf-8",
        )
        with mock.patch.object(index, "vault_path", return_value=vault):
            with_vault = index.index_library(self.lib, semantic=False)
            self.assertEqual(with_vault["files"], 1)
            self.assertEqual(len(index.search("Obsidian note content", library=self.lib)["results"]), 1)

        with mock.patch.object(index, "vault_path", return_value=None):
            cleared = index.index_library(self.lib, semantic=False)
            self.assertGreaterEqual(cleared["removed"], 1)
            self.assertEqual(index.search("Obsidian note content", library=self.lib)["results"], [])
            self.assertEqual(len(index.search("without Obsidian", library=self.lib)["results"]), 1)

    def test_library_index_path_normalization_and_multi_library_isolation(self):
        upper = Path("C:/Users/Researcher/PapersLib") if os.name == "nt" else self.temp / "LibA"
        lower = Path("c:/users/researcher/paperslib") if os.name == "nt" else self.temp / "LibA"
        self.assertEqual(research_store.library_index_path(upper), research_store.library_index_path(lower))

        lib2_dir = self.temp / "lib2"
        lib2_dir.mkdir(parents=True, exist_ok=True)
        lib2 = Library(lib2_dir)

        self._add_paper(self.lib, "p-one", "Alpha Retrieval", [{"id": "b1", "type": "para", "page": 1, "en": "alphaTokenOnly"}])
        self._add_paper(lib2, "p-two", "Beta Retrieval", [{"id": "b2", "type": "para", "page": 1, "en": "betaTokenOnly"}])

        with mock.patch.object(index, "vault_path", return_value=None):
            index.index_library(self.lib, semantic=False)
            index.index_library(lib2, semantic=False)

            p1 = research_store.library_index_path(self.lib.root)
            p2 = research_store.library_index_path(lib2.root)
            self.assertNotEqual(p1, p2)
            self.assertTrue(p1.is_file())
            self.assertTrue(p2.is_file())

            self.assertEqual([r["source_id"] for r in index.search("alphaTokenOnly", library=self.lib)["results"]], ["p-one"])
            self.assertEqual(index.search("alphaTokenOnly", library=lib2)["results"], [])
            self.assertEqual([r["source_id"] for r in index.search("betaTokenOnly", library=lib2)["results"]], ["p-two"])
            self.assertEqual(index.search("betaTokenOnly", library=self.lib)["results"], [])


class ServerSearchAndChatsApiTest(unittest.TestCase):
    def setUp(self):
        self.temp = Path(tempfile.mkdtemp(prefix="er-srv-search-"))
        self.addCleanup(shutil.rmtree, self.temp, ignore_errors=True)
        self.home = self.temp / "home"
        self.home.mkdir(parents=True, exist_ok=True)
        self.lib_dir = self.temp / "library"
        self.lib_dir.mkdir(parents=True, exist_ok=True)
        self.state_dir = self.home / ".research-os"
        self.state_dir.mkdir(parents=True, exist_ok=True)

        self.previous_app = getattr(server.Handler, "app", None)
        self.previous_allowed_hosts = server.Handler.allowed_hosts

        self.patchers = [
            mock.patch.object(config, "HOME", self.home),
            mock.patch.object(config, "CONFIG_PATH", self.home / "config.json"),
            mock.patch.dict(os.environ, {"EASYREAD_LIBRARY": str(self.lib_dir)}),
            mock.patch.object(index, "state_dir", return_value=self.state_dir),
            mock.patch.object(research_store, "state_dir", return_value=self.state_dir),
            mock.patch.object(index, "vault_path", return_value=None),
            mock.patch.object(index, "_MODEL", None),
        ]
        for p in self.patchers:
            p.start()
            self.addCleanup(p.stop)
        index._invalidate_vec_cache()

        # Populate two papers before starting App
        self._write_paper(
            "p-nlp",
            "Transformer Scaling Laws",
            "Transformer 縮放定律",
            ["nlp"],
            [{"id": "b1", "type": "para", "page": 2, "en": "Sparse mixture of experts reduces FLOPs."}],
            reader={
                "schema": 2,
                "rev": 1,
                "notes": {
                    "hl1": {"id": "hl1", "kind": "highlight", "anchor": "b1", "quote": "FLOPs budget"},
                    "n1": {"id": "n1", "kind": "note", "anchor": "b1", "body": "實驗消融筆記"},
                },
                "paper_note": {},
            },
        )
        self._write_paper(
            "p-cv",
            "Diffusion Models for Images",
            "圖像擴散模型",
            ["vision"],
            [{"id": "c1", "type": "para", "page": 1, "en": "Denoising score matching objective."}],
        )

        with mock.patch.object(index, "schedule_sync") as startup_sync:
            self.app = server.App(config.load())
            self.startup_sync_called = startup_sync.call_count

        index.index_library(self.app.lib, semantic=False)
        server.Handler.app = self.app
        server.Handler.allowed_hosts = server.LOOPBACK_HOSTS
        self.httpd = launch._Server(("127.0.0.1", 0), server.Handler)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        server.Handler.app = self.previous_app
        server.Handler.allowed_hosts = self.previous_allowed_hosts

    def _write_paper(self, pid: str, title_en: str, title_zh: str, tags: list[str], blocks: list[dict], reader: dict | None = None):
        ws_dir = self.lib_dir / pid
        ws_dir.mkdir(parents=True, exist_ok=True)
        (ws_dir / "paper.json").write_text(
            json.dumps(
                {
                    "meta": {"title_en": title_en, "title_zh": title_zh, "source_sha256": (pid * 64)[:64].ljust(64, "0")},
                    "blocks": blocks,
                    "translation": {"done_pages": [1]},
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        (ws_dir / "item.json").write_text(json.dumps({"tags": tags, "status": "unread"}, ensure_ascii=False), encoding="utf-8")
        (ws_dir / "reader.json").write_text(
            json.dumps(reader or {"schema": 2, "rev": 1, "notes": {}, "paper_note": {}}, ensure_ascii=False),
            encoding="utf-8",
        )

    def _request(self, method: str, path: str, body=None, headers: dict | None = None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            hdrs = {"Host": f"127.0.0.1:{self.port}", **(headers or {})}
            raw = json.dumps(body).encode("utf-8") if isinstance(body, (dict, list)) else body
            if raw is not None and "Content-Type" not in hdrs:
                hdrs["Content-Type"] = "application/json"
            conn.request(method, path, body=raw, headers=hdrs)
            resp = conn.getresponse()
            return resp.status, resp.getheader("Content-Type", ""), resp.read()
        finally:
            conn.close()

    def test_startup_schedules_nonblocking_sync_and_search_api_filters(self):
        self.assertEqual(self.startup_sync_called, 1)

        status, _, raw = self._request("GET", "/api/search/status")
        self.assertEqual(status, 200)
        st = json.loads(raw)
        self.assertFalse(st["semantic_enabled"])
        self.assertEqual(st["papers"], 2)

        # Metadata + passage search
        status, _, raw = self._request("GET", "/api/search?q=Transformer&kind=all")
        self.assertEqual(status, 200)
        data = json.loads(raw)
        self.assertEqual(data["mode"], "lexical")
        self.assertFalse(data["semantic_enabled"])
        self.assertEqual([p["id"] for p in data["papers"]], ["p-nlp"])

        # Highlight filter
        status, _, raw = self._request("GET", "/api/search?q=FLOPs&kind=highlight")
        self.assertEqual(status, 200)
        hl_data = json.loads(raw)
        self.assertEqual(hl_data["papers"], [])
        self.assertEqual([h["kind"] for h in hl_data["hits"]], ["highlight"])

        # Note filter with 2-char Chinese word
        status, _, raw = self._request("GET", "/api/search?q=%E6%B6%88%E8%9E%8D&kind=note")
        self.assertEqual(status, 200)
        note_data = json.loads(raw)
        self.assertEqual([h["kind"] for h in note_data["hits"]], ["note"])

        # Category filter excludes p-nlp when searching vision
        status, _, raw = self._request("GET", "/api/search?q=Transformer&category=vision")
        self.assertEqual(status, 200)
        cat_data = json.loads(raw)
        self.assertEqual(cat_data["papers"], [])
        self.assertEqual(cat_data["hits"], [])

    def test_search_admin_endpoints_enforce_csrf_and_toggle_semantic(self):
        status, _, _ = self._request("POST", "/api/search/semantic/enable", {"hf_endpoint": "https://hf-mirror.com"})
        self.assertEqual(status, 403)

        with mock.patch("easyread.research.index._embedder", return_value=None), \
             mock.patch("easyread.research.tasks.submit", return_value={"id": "idx-task", "kind": "index", "state": "queued"}):
            status, _, raw = self._request(
                "POST",
                "/api/search/semantic/enable",
                {"hf_endpoint": "https://hf-mirror.com"},
                headers={"X-Token": self.app.token},
            )
        self.assertEqual(status, 200)
        enabled = json.loads(raw)
        self.assertTrue(enabled["semantic_enabled"])
        self.assertEqual(enabled["task"]["id"], "idx-task")

        status, _, raw = self._request("POST", "/api/search/semantic/disable", {}, headers={"X-Token": self.app.token})
        self.assertEqual(status, 200)
        self.assertFalse(json.loads(raw)["semantic_enabled"])

        with mock.patch("easyread.research.tasks.submit", return_value={"id": "rebuild-task", "kind": "index", "state": "queued"}):
            status, _, raw = self._request("POST", "/api/search/rebuild", {}, headers={"X-Token": self.app.token})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw)["task"]["id"], "rebuild-task")

    def test_library_chats_crud_and_ask_json_and_ndjson_persistence(self):
        tok = {"X-Token": self.app.token}

        # Create chat
        status, _, raw = self._request("POST", "/api/library/chats", {"title": "研究問題", "scope": {"category": "nlp"}}, headers=tok)
        self.assertEqual(status, 200)
        chat_id = json.loads(raw)["id"]

        # List chats
        status, _, raw = self._request("GET", "/api/library/chats")
        self.assertEqual(status, 200)
        self.assertEqual(len(json.loads(raw)["chats"]), 1)

        # Rename chat
        status, _, raw = self._request("POST", "/api/library/chats", {"id": chat_id, "title": "新標題"}, headers=tok)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw)["title"], "新標題")

        # Ask (JSON mode)
        with mock.patch.object(engines, "run", return_value="根據 [1]，MOE 減少 FLOPs。"):
            status, ctype, raw = self._request(
                "POST",
                "/api/library/ask",
                {"chat_id": chat_id, "query": "FLOPs 如何降低？", "scope": {"category": "nlp"}},
                headers=tok,
            )
        self.assertEqual(status, 200)
        self.assertIn("application/json", ctype)
        ans = json.loads(raw)
        self.assertEqual(ans["chat_id"], chat_id)
        self.assertIn("MOE 減少 FLOPs", ans["answer"])
        self.assertGreaterEqual(len(ans["sources"]), 1)

        # Ask follow-up (NDJSON streaming mode)
        with mock.patch.object(engines, "run", return_value="第二輪回答：見消融筆記 [1]。"):
            status, ctype, raw = self._request(
                "POST",
                "/api/library/ask",
                {"chat_id": chat_id, "query": "消融筆記", "stream": True},
                headers=tok,
            )
        self.assertEqual(status, 200)
        self.assertIn("application/x-ndjson", ctype)
        events = [json.loads(line) for line in raw.decode("utf-8").splitlines() if line.strip()]
        self.assertTrue(any("t" in ev for ev in events))
        self.assertTrue(events[-1].get("done"))

        # Verify persistence across both turns
        status, _, raw = self._request("GET", f"/api/library/chats/{chat_id}")
        self.assertEqual(status, 200)
        stored = json.loads(raw)
        self.assertEqual(len(stored["messages"]), 4)
        self.assertEqual(stored["messages"][0]["content"], "FLOPs 如何降低？")
        self.assertEqual(stored["messages"][3]["content"], "第二輪回答：見消融筆記 [1]。")

        # Delete requires X-Token
        status, _, _ = self._request("DELETE", f"/api/library/chats/{chat_id}")
        self.assertEqual(status, 403)

        status, _, raw = self._request("DELETE", f"/api/library/chats/{chat_id}", headers=tok)
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(raw)["deleted"])

        status, _, _ = self._request("GET", f"/api/library/chats/{chat_id}")
        self.assertEqual(status, 404)

    def test_ops_and_import_trigger_safe_schedule_sync(self):
        tok = {"X-Token": self.app.token}
        with mock.patch.object(index, "schedule_sync", side_effect=RuntimeError("boom")) as sched:
            status, _, raw = self._request(
                "POST",
                "/api/p/p-nlp/ops",
                {"ops": [{"op": "paper_note", "body": "New note via ops"}]},
                headers=tok,
            )
        self.assertEqual(status, 200)
        self.assertIn("paper_note", json.loads(raw)["applied"])
        sched.assert_called_once_with(self.app.lib, paper_id="p-nlp")

        with mock.patch.object(index, "schedule_sync") as sched_imp, \
             mock.patch.object(self.app.jobs, "enqueue"):
            status, _, raw = self._request(
                "POST",
                "/api/import?name=sample.pdf&translate=0",
                body=b"%PDF-1.4\n%test\n",
                headers={**tok, "Content-Type": "application/pdf"},
            )
        self.assertEqual(status, 200)
        imported_id = json.loads(raw)["id"]
        sched_imp.assert_called_once_with(self.app.lib, paper_id=imported_id)

    def test_search_edge_cases_and_sse_ask_and_bulk_job_sync(self):
        tok = {"X-Token": self.app.token}
        # Empty query returns empty papers/hits cleanly
        status, _, raw = self._request("GET", "/api/search?q=")
        self.assertEqual(status, 200)
        empty = json.loads(raw)
        self.assertEqual(empty["papers"], [])
        self.assertEqual(empty["hits"], [])

        # Invalid kind / limit rejected
        status, _, _ = self._request("GET", "/api/search?q=test&kind=invalid")
        self.assertEqual(status, 409)
        status, _, _ = self._request("GET", "/api/search?q=test&limit=abc")
        self.assertEqual(status, 409)

        # Empty ask query returns 400
        status, _, _ = self._request("POST", "/api/library/ask", {"query": "   "}, headers=tok)
        self.assertEqual(status, 400)

        # SSE stream mode
        with mock.patch.object(engines, "run", return_value="SSE answer [1]."):
            status, ctype, raw = self._request(
                "POST",
                "/api/library/ask",
                {"query": "Transformer", "stream": "sse"},
                headers=tok,
            )
        self.assertEqual(status, 200)
        self.assertIn("text/event-stream", ctype)
        sse_lines = [line for line in raw.decode("utf-8").splitlines() if line.startswith("data: ")]
        self.assertGreaterEqual(len(sse_lines), 2)
        self.assertTrue(json.loads(sse_lines[-1][6:])["done"])

        # Translation bulk job completion triggers schedule_sync
        with mock.patch.object(index, "schedule_sync") as sched_job:
            self.app.jobs._process_bulk("nonexistent-pid")
        sched_job.assert_called_once_with(self.app.lib, paper_id="nonexistent-pid")

        # Non-dict JSON bodies are rejected with 400
        for bad_path in ("/api/library/chats", "/api/library/ask", "/api/search/semantic/enable", "/api/search/rebuild"):
            status, _, _ = self._request("POST", bad_path, body=b"[]", headers={**tok, "Content-Type": "application/json"})
            self.assertEqual(status, 400)

    def test_answer_stream_openai_sse_and_midstream_cancel(self):
        class FakeOpenAIServer(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                _ = self.rfile.read(int(self.headers.get("Content-Length") or 0))
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                chunks = [
                    {"choices": [{"delta": {"content": "<think>hidden</think>"}}]},
                    {"choices": [{"delta": {"content": "MoE "}}]},
                    {"choices": [{"delta": {"content": "reduces FLOPs [1]."}, "finish_reason": "stop"}],
                     "usage": {"prompt_tokens": 12, "completion_tokens": 5}},
                ]
                for item in chunks:
                    self.wfile.write(b"data: " + json.dumps(item).encode("utf-8") + b"\n\n")
                    self.wfile.flush()
                self.wfile.write(b"data: [DONE]\n\n")
                self.wfile.flush()

        srv = ThreadingHTTPServer(("127.0.0.1", 0), FakeOpenAIServer)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)

        cfg = {
            "engine": "openai",
            "openai": {
                "preset": "custom",
                "base_url": f"http://127.0.0.1:{srv.server_address[1]}/v1",
                "model": "fake-gpt",
                "api_key": "k",
            },
            "chat": {
                "default": "oai",
                "models": [{"id": "oai", "name": "FakeGPT", "engine": "openai", "base_url": f"http://127.0.0.1:{srv.server_address[1]}/v1", "model": "fake-gpt"}],
            },
        }
        with mock.patch("easyread.config.load", return_value=cfg):
            events = list(library_search.answer_stream(
                self.app.lib,
                self.app.lib.passage_index,
                {"query": "FLOPs", "scope": {"category": "nlp"}},
            ))
            deltas = "".join(ev["text"] for ev in events if ev.get("type") == "delta")
            done_ev = [ev for ev in events if ev.get("type") == "done"][-1]
            self.assertEqual(deltas, "MoE reduces FLOPs [1].")
            self.assertEqual(done_ev["answer"], "MoE reduces FLOPs [1].")
            self.assertGreaterEqual(len(done_ev["sources"]), 1)
            self.assertEqual(done_ev["usage"]["input"], 12)
            self.assertEqual(done_ev["usage"]["output"], 5)

            # Mid-stream cancel yields a clean cancelled event without raising
            cancel = threading.Event()
            stream_events = []
            for ev in library_search.answer_stream(
                self.app.lib,
                self.app.lib.passage_index,
                {"query": "FLOPs", "scope": {"category": "nlp"}},
                cancel=cancel,
            ):
                stream_events.append(ev)
                if ev.get("type") == "delta":
                    cancel.set()
            self.assertEqual(stream_events[-1]["type"], "cancelled")


if __name__ == "__main__":
    unittest.main()
