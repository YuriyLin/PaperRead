from __future__ import annotations

import builtins
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

from easyread import config, engines, library_search, prefs, usage
from easyread.library import Library
from easyread.research import index, tasks
from easyread.research.markdown import snippet, split_text


def _unit_vec(seed: int) -> np.ndarray:
    vec = np.zeros(384, dtype=np.float32)
    vec[seed % 384] = 1.0
    return vec


class _FakeEncoder:
    def __init__(self, query_seed: int = 0):
        self.query_seed = query_seed

    def embed(self, passages, batch_size: int = 16):
        out = []
        for p in passages:
            if "semantic target" in p.lower() or "語意目標" in p:
                out.append(_unit_vec(7))
            else:
                out.append(_unit_vec(1))
        return iter(out)

    def query_embed(self, query: str):
        return iter([_unit_vec(self.query_seed)])


class HybridSearchTest(unittest.TestCase):
    def setUp(self):
        self.temp = Path(tempfile.mkdtemp(prefix="er-hybrid-"))
        self.addCleanup(shutil.rmtree, self.temp, ignore_errors=True)
        self.home = self.temp / "home"
        self.home.mkdir(parents=True, exist_ok=True)
        self.lib_dir = self.temp / "lib"
        self.lib_dir.mkdir(parents=True, exist_ok=True)
        self.state_dir = self.home / ".research-os"
        self.state_dir.mkdir(parents=True, exist_ok=True)

        self.patchers = [
            mock.patch.object(config, "HOME", self.home),
            mock.patch.object(config, "CONFIG_PATH", self.home / "config.json"),
            mock.patch.dict(os.environ, {"EASYREAD_LIBRARY": str(self.lib_dir)}),
            mock.patch.object(index, "state_dir", return_value=self.state_dir),
            mock.patch.object(index, "vault_path", return_value=None),
            mock.patch.object(index, "_MODEL", None),
        ]
        for p in self.patchers:
            p.start()
            self.addCleanup(p.stop)
        index._invalidate_vec_cache()
        self.lib = Library(self.lib_dir)

    def _add_paper(
        self,
        pid: str,
        title_en: str,
        blocks: list[dict],
        *,
        title_zh: str = "",
        tags: list[str] | None = None,
        reader: dict | None = None,
        lib: Library | None = None,
    ):
        target_lib = lib or self.lib
        ws_dir = target_lib.root / pid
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
                reader
                or {
                    "schema": 2,
                    "rev": 1,
                    "notes": {},
                    "paper_note": {},
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        return target_lib.ws(pid)

    def test_short_chinese_two_chars_and_single_char_recall(self):
        self._add_paper(
            "p-ablation",
            "Model Analysis",
            [{"id": "b1", "type": "para", "page": 3, "zh": "我們進行了詳細的消融對比以驗證各模組貢獻。"}],
        )
        self._add_paper(
            "p-layer",
            "Architecture Details",
            [{"id": "b2", "type": "para", "page": 2, "zh": "每一層輸出皆經過標準化。"}],
        )
        index.index_library(self.lib, semantic=False)

        res2 = index.search("消融", library=self.lib)
        self.assertEqual([r["source_id"] for r in res2["results"]], ["p-ablation"])

        res1 = index.search("層", library=self.lib)
        self.assertEqual([r["source_id"] for r in res1["results"]], ["p-layer"])

    def test_chinese_phrase_without_spaces_and_phrase_bonus(self):
        self._add_paper(
            "p-exact",
            "Positional Study",
            [{"id": "b1", "type": "para", "page": 1, "zh": "這項研究探討位置編碼在長序列中的影響。"}],
        )
        self._add_paper(
            "p-split",
            "Other Study",
            [{"id": "b2", "type": "para", "page": 1, "zh": "先討論編碼細節，再分析空間位置特性。"}],
        )
        index.index_library(self.lib, semantic=False)

        res = index.search("位置編碼", library=self.lib)
        self.assertEqual(len(res["results"]), 1)
        self.assertEqual(res["results"][0]["source_id"], "p-exact")

    def test_mixed_cjk_ascii_noncontiguous_and_unspaced_queries(self):
        self._add_paper(
            "p-both",
            "Sequence Modeling",
            [
                {
                    "id": "b1",
                    "type": "para",
                    "page": 4,
                    "zh": "標準 Transformer 架構通常需要額外引入相對位置編碼來捕捉順序。",
                }
            ],
        )
        self._add_paper(
            "p-only-tf",
            "Attention Only",
            [{"id": "b2", "type": "para", "page": 2, "zh": "本文僅使用基礎 Transformer 進行圖像分類。"}],
        )
        self._add_paper(
            "p-mixed-short",
            "Short CJK Mix",
            [{"id": "b3", "type": "para", "page": 5, "zh": "針對 Transformer 的消融結果如下。"}],
        )
        index.index_library(self.lib, semantic=False)

        res_spaced = index.search("Transformer 位置編碼", library=self.lib)
        self.assertEqual([r["source_id"] for r in res_spaced["results"]], ["p-both"])

        res_unspaced = index.search("Transformer位置編碼", library=self.lib)
        self.assertEqual([r["source_id"] for r in res_unspaced["results"]], ["p-both"])

        res_mixed_short = index.search("Transformer 消融", library=self.lib)
        self.assertEqual([r["source_id"] for r in res_mixed_short["results"]], ["p-mixed-short"])

    def test_reader_json_highlights_notes_and_paper_note_indexed(self):
        self._add_paper(
            "p-notes",
            "Annotated Paper",
            [
                {"id": "h1", "type": "heading", "page": 1, "en": "Method"},
                {"id": "b1", "type": "para", "page": 2, "en": "We apply gradient clipping during optimization."},
                {"id": "b2", "type": "para", "page": 3, "en": "Multi-head attention scales quadratically."},
            ],
            reader={
                "schema": 2,
                "rev": 3,
                "notes": {
                    "hl1": {
                        "id": "hl1",
                        "kind": "highlight",
                        "anchor": "b1",
                        "quote": "gradient clipping stabilizes training",
                    },
                    "hl_del": {
                        "id": "hl_del",
                        "kind": "highlight",
                        "anchor": "b1",
                        "quote": "deleted secret phrase",
                        "deleted": True,
                    },
                    "n1": {
                        "id": "n1",
                        "kind": "note",
                        "anchor": "b2",
                        "quote": "scales quadratically",
                        "body": "我的推論瓶頸批註",
                    },
                    "q1": {
                        "id": "q1",
                        "kind": "question",
                        "anchor": "b2",
                        "body": "能否改用線性注意力？",
                    },
                },
                "paper_note": {"body": "整篇論文總結：提出高效縮放策略"},
            },
        )
        index.index_library(self.lib, semantic=False)

        hl_res = index.search("stabilizes training", kinds=("highlight",), library=self.lib)
        self.assertEqual(len(hl_res["results"]), 1)
        self.assertEqual(hl_res["results"][0]["kind"], "highlight")
        self.assertEqual(hl_res["results"][0]["block"], "b1")
        self.assertEqual(hl_res["results"][0]["page"], 2)
        self.assertEqual(hl_res["results"][0]["source_id"], "p-notes")

        del_res = index.search("deleted secret phrase", library=self.lib)
        self.assertEqual(del_res["results"], [])

        note_res = index.search("瓶頸批註", kinds=("note",), library=self.lib)
        self.assertEqual(len(note_res["results"]), 1)
        self.assertEqual(note_res["results"][0]["kind"], "note")
        self.assertEqual(note_res["results"][0]["block"], "b2")
        self.assertEqual(note_res["results"][0]["page"], 3)

        q_res = index.search("線性注意力", kinds=("note",), library=self.lib)
        self.assertEqual(len(q_res["results"]), 1)
        self.assertEqual(q_res["results"][0]["kind"], "note")

        pn_res = index.search("高效縮放策略", kinds=("paper_note",), library=self.lib)
        self.assertEqual(len(pn_res["results"]), 1)
        self.assertEqual(pn_res["results"][0]["kind"], "paper_note")
        self.assertEqual(pn_res["results"][0]["block"], "")

    def test_versions_short_circuit_skips_ws_load(self):
        ws = self._add_paper(
            "p-short",
            "Short Circuit Paper",
            [{"id": "b1", "type": "para", "page": 1, "en": "Initial content"}],
        )
        first = index.index_library(self.lib, semantic=False)
        self.assertEqual(first["paper_updates"], 1)

        load_calls: list[str] = []
        orig_load = ws.load

        def spy_load(name: str):
            load_calls.append(name)
            return orig_load(name)

        with mock.patch.object(self.lib, "all", return_value=[ws]), \
             mock.patch.object(ws, "load", side_effect=spy_load):
            second = index.index_library(self.lib, semantic=False)

        self.assertEqual(second["paper_updates"], 0)
        self.assertEqual(load_calls, [])

        # an index written before passages were cut around formulas is read again once
        db = index._db(self.lib.root)
        db.execute("UPDATE files SET file_hash = substr(file_hash, 1, length(file_hash) - 2)")
        db.commit()
        db.close()
        self.assertEqual(index.index_library(self.lib, semantic=False)["paper_updates"], 1)
        self.assertEqual(index.index_library(self.lib, semantic=False)["paper_updates"], 0)

        # Updating reader.json changes versions()["reader"], triggering reload and indexing
        ws.apply_reader_ops([{"op": "paper_note", "body": "Fresh reader insight"}])
        third = index.index_library(self.lib, semantic=False)
        self.assertEqual(third["paper_updates"], 1)
        self.assertEqual(len(index.search("Fresh reader insight", library=self.lib)["results"]), 1)

    def test_vec_cache_isolation_matrix_multiply_and_invalidation(self):
        lib_b_dir = self.temp / "lib_b"
        lib_b_dir.mkdir(parents=True, exist_ok=True)
        lib_b = Library(lib_b_dir)

        self._add_paper(
            "pa11",
            "Library A Paper",
            [{"id": "b1", "type": "para", "page": 1, "en": "semantic target inside alpha"}],
            lib=self.lib,
        )
        self._add_paper(
            "pb11",
            "Library B Paper",
            [{"id": "b2", "type": "para", "page": 1, "en": "ordinary text inside beta"}],
            lib=lib_b,
        )

        # Create stub cached model files so _model_cached() is True without downloading
        model_dir = index._model_dir()
        for rel in index.MODEL_FILES:
            p = model_dir / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(b"stub")

        prefs.save({"research": {"semantic_enabled": True}})
        encoder = _FakeEncoder(query_seed=7)

        with mock.patch.object(index, "_embedder", return_value=encoder):
            index.index_library(self.lib, semantic=True)
            index.index_library(lib_b, semantic=True)

            res_a = index.search("unrelated wording", library=self.lib)
            res_b = index.search("unrelated wording", library=lib_b)

        self.assertEqual([r["source_id"] for r in res_a["results"]], ["pa11"])
        self.assertEqual([r["source_id"] for r in res_b["results"]], ["pb11"])

        key_a = index._cache_key(index._db_path(self.lib.root))
        key_b = index._cache_key(index._db_path(lib_b.root))
        self.assertNotEqual(key_a, key_b)
        self.assertIn(key_a, index._VEC_CACHE)
        self.assertIn(key_b, index._VEC_CACHE)
        mat_a = index._VEC_CACHE[key_a]["matrix"]
        self.assertEqual(mat_a.dtype, np.float32)
        self.assertTrue(mat_a.flags["C_CONTIGUOUS"])
        self.assertEqual(mat_a.shape, (1, 384))

        # Updating lib_a invalidates key_a while keeping key_b intact
        ws_a = self.lib.ws("pa11")
        ws_a.apply_reader_ops([{"op": "paper_note", "body": "extra note"}])
        with mock.patch.object(index, "_embedder", return_value=encoder):
            index.index_library(self.lib, semantic=True)
        self.assertNotIn(key_a, index._VEC_CACHE)
        self.assertIn(key_b, index._VEC_CACHE)

        # Concurrent matrix reads + invalidation must not raise
        errors: list[Exception] = []

        def reader_worker():
            try:
                for _ in range(10):
                    index.search("unrelated", library=self.lib)
            except Exception as exc:  # noqa: BLE001
                errors.append(exc)

        with mock.patch.object(index, "_embedder", return_value=encoder):
            threads = [threading.Thread(target=reader_worker) for _ in range(4)]
            for t in threads:
                t.start()
            index._invalidate_vec_cache(index._db_path(self.lib.root))
            for t in threads:
                t.join(timeout=5)
        self.assertEqual(errors, [])

    def test_annotation_change_reembeds_only_the_new_chunk(self):
        self._add_paper("paper-a", "Alpha", [
            {"id": "b1", "type": "paragraph", "page": 1, "en": "First body paragraph."},
            {"id": "b2", "type": "paragraph", "page": 1, "en": "Second body paragraph."},
        ])
        embedded = []

        class Recorder(_FakeEncoder):
            def embed(self, passages, batch_size: int = 16):
                embedded.append(list(passages))
                return super().embed(passages, batch_size)

        with mock.patch.object(index, "_embedder", return_value=Recorder()), \
             mock.patch.object(index, "semantic_enabled", return_value=True):
            index.index_paper(self.lib, "paper-a", semantic=True)
            reader = {"schema": 2, "rev": 2, "paper_note": {}, "notes": {
                "n1": {"id": "n1", "anchor": "b1", "kind": "note", "body": "A fresh note."}}}
            (self.lib_dir / "paper-a" / "reader.json").write_text(json.dumps(reader), encoding="utf-8")
            index.index_paper(self.lib, "paper-a", semantic=False)  # lexical-only pass must keep vectors
            index.index_paper(self.lib, "paper-a", semantic=True)
        self.assertEqual([len(batch) for batch in embedded], [2, 1])
        self.assertIn("A fresh note.", embedded[1][0])

    def test_semantic_disabled_never_imports_fastembed_or_onnxruntime(self):
        self._add_paper(
            "p-no-onnx",
            "Lexical Only",
            [{"id": "b1", "type": "para", "page": 1, "en": "Pure FTS5 lexical test"}],
        )
        prefs.save({"research": {"semantic_enabled": False}})

        removed = {}
        for mod in ("fastembed", "onnxruntime", "huggingface_hub"):
            if mod in sys.modules:
                removed[mod] = sys.modules.pop(mod)
        real_import = builtins.__import__

        def guarded_import(name, globals=None, locals=None, fromlist=(), level=0):
            top = name.split(".")[0]
            if top in ("fastembed", "onnxruntime", "huggingface_hub"):
                raise AssertionError(f"Unexpected import of {name} when semantic_enabled=False")
            return real_import(name, globals, locals, fromlist, level)

        try:
            with mock.patch.object(builtins, "__import__", side_effect=guarded_import):
                index.index_library(self.lib, semantic=False)
                res = index.search("lexical", library=self.lib)
                st = index.status(self.lib)
                index.schedule_sync(self.lib, paper_id="p-no-onnx", delay=0.01)
                time.sleep(0.1)
            self.assertEqual(len(res["results"]), 1)
            self.assertFalse(st["semantic_enabled"])
        finally:
            sys.modules.update(removed)

    def test_enable_semantic_passes_hf_endpoint_and_disable_semantic(self):
        self._add_paper(
            "p-hf",
            "Mirror Paper",
            [{"id": "b1", "type": "para", "page": 1, "en": "semantic target mirror test"}],
        )
        downloads = []
        fake_te = mock.MagicMock(return_value=_FakeEncoder(query_seed=7))

        def fake_download(**kwargs):
            downloads.append(kwargs)
            dest = Path(kwargs["local_dir"]) / kwargs["filename"]
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(b"stub")
            return str(dest)

        def run_sync(kind, runner, retry_failed=False, scope=""):
            return {"id": "t1", "kind": kind, "state": "completed", "result": runner(threading.Event(), lambda *a, **kw: None)}

        with mock.patch("fastembed.TextEmbedding", fake_te), \
             mock.patch("huggingface_hub.hf_hub_download", side_effect=fake_download), \
             mock.patch.object(tasks, "submit", side_effect=run_sync):
            out = index.enable_semantic(self.lib, hf_endpoint="https://hf-mirror.com/")

        self.assertTrue(out["semantic_enabled"])
        self.assertEqual(out["hf_endpoint"], "https://hf-mirror.com")
        self.assertEqual(len(downloads), len(index.MODEL_FILES))
        self.assertTrue(all(call["endpoint"] == "https://hf-mirror.com" for call in downloads))
        self.assertTrue(index.semantic_enabled())

        disabled = index.disable_semantic()
        self.assertFalse(disabled["semantic_enabled"])
        self.assertFalse(index.semantic_enabled())

    def test_library_search_retrieve_hybrid_fallback_and_compact_history(self):
        self._add_paper(
            "p1",
            "Sparse Attention Paper",
            [{"id": "b1", "type": "para", "page": 2, "en": "FlashAttention reduces HBM reads significantly."}],
            tags=["nlp"],
            reader={
                "schema": 2,
                "rev": 1,
                "notes": {
                    "n1": {"id": "n1", "kind": "note", "anchor": "b1", "body": "HBM 記憶體瓶頸分析"},
                },
                "paper_note": {},
            },
        )
        self._add_paper(
            "p2",
            "Vision Paper",
            [{"id": "b9", "type": "para", "page": 1, "en": "ViT splits images into patches."}],
            tags=["vision"],
        )
        index.index_library(self.lib, semantic=False)

        meter = usage.Meter("claude")
        found = library_search.retrieve(self.lib, self.lib.passage_index, {"category": "nlp"}, "HBM", {"engine": "claude"}, self.temp, meter)
        self.assertGreaterEqual(len(found["sources"]), 1)
        self.assertTrue(all(s["paper"] == "p1" for s in found["sources"]))
        self.assertIn("block", found["sources"][0])
        self.assertIn("page", found["sources"][0])
        self.assertIn("kind", found["sources"][0])

        # Build 8 rounds of history with fake stale source excerpts that must NOT leak into the prompt
        history = []
        for idx in range(8):
            history.append({"role": "user", "content": f"old-question-{idx}", "sources": [{"excerpt": f"STALE_EXCERPT_{idx}"}]})
            history.append({"role": "assistant", "content": f"old-answer-{idx}", "sources": [{"excerpt": f"STALE_EXCERPT_{idx}"}]})

        captured_prompts: list[str] = []

        def fake_run(cfg, prompt_text, cwd, **kwargs):
            captured_prompts.append(prompt_text)
            return "HBM 瓶頸來自記憶體頻寬 [1]。"

        with mock.patch.object(engines, "run", side_effect=fake_run):
            ans = library_search.answer(
                self.lib,
                self.lib.passage_index,
                {"query": "HBM 瓶頸是什麼？", "scope": {"category": "nlp"}, "history": history},
            )

        self.assertIn("HBM 瓶頸來自記憶體頻寬", ans["answer"])
        self.assertGreaterEqual(len(ans["sources"]), 1)
        src = ans["sources"][0]
        for key in ("paper_id", "title", "block_id", "page", "kind", "excerpt"):
            self.assertIn(key, src)

        prompt_sent = captured_prompts[-1]
        self.assertNotIn("STALE_EXCERPT_", prompt_sent)
        self.assertNotIn("old-question-0", prompt_sent)
        self.assertNotIn("old-question-1", prompt_sent)
        self.assertIn("old-question-2", prompt_sent)
        self.assertIn("old-answer-7", prompt_sent)

    def test_search_is_nonblocking_and_schedule_sync_debounces(self):
        self._add_paper(
            "p-sync-1",
            "Sync One",
            [{"id": "b1", "type": "para", "page": 1, "en": "First debounce target"}],
        )
        self._add_paper(
            "p-sync-2",
            "Sync Two",
            [{"id": "b2", "type": "para", "page": 1, "en": "Second debounce target"}],
        )
        with mock.patch.object(index, "index_library", side_effect=AssertionError("search must not call index_library")), \
             mock.patch.object(index, "index_vault", side_effect=AssertionError("search must not call index_vault")):
            res = index.search("First", library=self.lib)
            self.assertEqual(res["results"], [])

        calls: list[str] = []
        orig_index_paper = index.index_paper

        def spy_index_paper(library, paper_id, semantic=False):
            calls.append(paper_id)
            return orig_index_paper(library, paper_id, semantic=semantic)

        with mock.patch.object(index, "index_paper", side_effect=spy_index_paper):
            index.schedule_sync(self.lib, paper_id="p-sync-1", delay=0.15)
            index.schedule_sync(self.lib, paper_id="p-sync-2", delay=0.15)
            time.sleep(0.05)
            self.assertEqual(calls, [])
            deadline = time.monotonic() + 5  # a busy machine needs longer than the debounce delay
            while time.monotonic() < deadline and not index.search("Second debounce", library=self.lib)["results"]:
                time.sleep(0.05)
            while time.monotonic() < deadline and not index.search("First debounce", library=self.lib)["results"]:
                time.sleep(0.05)

        self.assertEqual(set(calls), {"p-sync-1", "p-sync-2"})
        self.assertEqual(len(index.search("First debounce", library=self.lib)["results"]), 1)
        self.assertEqual(len(index.search("Second debounce", library=self.lib)["results"]), 1)

    def test_short_token_title_priority_beyond_120_chunks(self):
        # 130 papers with body-only occurrences of "模型", then 1 paper with "模型" in its title
        for i in range(130):
            self._add_paper(
                f"p-body-{i:03d}",
                f"Background Study {i}",
                [{"id": f"b{i}", "type": "para", "page": 1, "zh": "本文討論一般模型訓練流程。"}],
            )
        self._add_paper(
            "p-title-hit",
            "模型壓縮綜述",
            [{"id": "bt", "type": "para", "page": 1, "zh": "模型大小可大幅降低。"}],
        )
        index.index_library(self.lib, semantic=False)

        res = index.search("模型", limit=5, library=self.lib)
        self.assertGreaterEqual(len(res["results"]), 1)
        self.assertEqual(res["results"][0]["source_id"], "p-title-hit")

    def test_allowed_papers_over_500_still_filters_in_sql(self):
        self._add_paper("p-allowed", "Allowed", [{"id": "b1", "type": "para", "page": 1, "en": "uniqueNeedleTerm here"}])
        self._add_paper("p-denied", "Denied", [{"id": "b2", "type": "para", "page": 1, "en": "uniqueNeedleTerm elsewhere"}])
        index.index_library(self.lib, semantic=False)

        allowed = {"p-allowed"} | {f"dummy-{i:04d}" for i in range(550)}
        res = index.search("uniqueNeedleTerm", library=self.lib, allowed_papers=allowed)
        self.assertEqual([r["source_id"] for r in res["results"]], ["p-allowed"])

    def test_unicode_and_underscore_token_recall(self):
        self._add_paper(
            "p-unicode",
            "Special Tokens",
            [
                {"id": "b1", "type": "para", "page": 1, "en": "We train β-VAE and Schrödinger bridges with batch_size=64."},
            ],
        )
        index.index_library(self.lib, semantic=False)

        self.assertEqual([r["source_id"] for r in index.search("β-VAE", library=self.lib)["results"]], ["p-unicode"])
        self.assertEqual([r["source_id"] for r in index.search("Schrödinger", library=self.lib)["results"]], ["p-unicode"])
        self.assertEqual([r["source_id"] for r in index.search("batch_size", library=self.lib)["results"]], ["p-unicode"])

    def test_snippets_keep_formulas_whole(self):
        formula = r"$\mathcal{L}_{total} = \sum_{i} x_{i}^{*}$"
        self._add_paper("p_math", "Math Paper", [
            {"id": "b1", "type": "para", "page": 1, "en": f"The **quokka** loss {formula} uses [Table 3](#tab:3)."},
            {"id": "b2", "type": "math", "page": 1, "tex": "\\mathrm{WombatScore}=\n\\frac{a_{1}}{b}"},
        ])
        index.index_library(self.lib, semantic=False)
        found = index.search("quokka", library=self.lib)["results"][0]["snippet"]
        self.assertEqual(found, f"The quokka loss {formula} uses Table 3.")
        found = index.search("WombatScore", library=self.lib)["results"][0]["snippet"]
        self.assertEqual(found, r"$$\mathrm{WombatScore}= \frac{a_{1}}{b}$$")

        for text in ("word " * 60 + formula + " mid" * 57 + " needle" + " tail" * 200,
                     "needle " + "word " * 124 + formula + " tail" * 200):
            cut = snippet(text, ["needle"])
            self.assertIn("needle", cut)
            self.assertIn(formula, cut)
            self.assertLess(len(cut), 760)
        tex = r"$P(y_{\text{true}} \mid \mathcal{C}_{\text{syc}})$"
        text = "".join(f"第{n}句說明機率{tex}的變化。" for n in range(40))
        self._add_paper("p_split", "Split Paper", [{"id": "b1", "type": "para", "page": 1, "zh": text}])
        index.index_library(self.lib, semantic=False)
        hits = index.search("說明機率", library=self.lib)["results"]
        self.assertGreater(len(hits), 5)
        for hit in hits:
            self.assertNotIn("$", hit["snippet"].replace(tex, ""))
            self.assertNotIn("\\", hit["snippet"].replace(tex, ""))
        # text without formulas is cut exactly as before, so its vectors can be reused
        plain = "一二三四五六七八九十" * 70
        self.assertEqual(split_text(plain, 320), [plain[at:at + 320] for at in range(0, len(plain), 240)])
        prices = "It costs $5 today and $10 tomorrow. " * 20
        self.assertEqual(split_text(prices, 100)[0], prices[:100].strip())

        self.assertEqual(snippet(r"caption {lang}\nWe include the simple objective", ["simple"]),
                         r"caption {lang}\nWe include the simple objective")

    def test_multiple_notes_on_same_block_preserved_in_retrieve(self):
        self._add_paper(
            "p-multi-note",
            "Multi Note Paper",
            [{"id": "b1", "type": "para", "page": 1, "en": "Attention mechanism baseline."}],
            reader={
                "schema": 2,
                "rev": 1,
                "notes": {
                    "n1": {"id": "n1", "kind": "note", "anchor": "b1", "body": "第一條關於 bottleneck 的筆記"},
                    "n2": {"id": "n2", "kind": "note", "anchor": "b1", "body": "第二條關於 bottleneck 的提問"},
                },
                "paper_note": {},
            },
        )
        index.index_library(self.lib, semantic=False)
        meter = usage.Meter("claude")
        found = library_search.retrieve(self.lib, self.lib.passage_index, {"papers": ["p-multi-note"]}, "bottleneck", {"engine": "claude"}, self.temp, meter)
        note_texts = [s["text"] for s in found["sources"] if s["kind"] == "note"]
        self.assertEqual(len(note_texts), 2)


if __name__ == "__main__":
    unittest.main()
