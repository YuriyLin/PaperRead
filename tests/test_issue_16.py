"""Tests for GitHub Issue #16 fixes: multi-page range retranslation & parse_pages."""
from __future__ import annotations

import shutil
import unittest
from unittest import mock

from easyread import paperdata, translate_api
from easyread.store import write_json_atomic
from tests.test_translate import make_ws


class Issue16MultiPageRetranslateTest(unittest.TestCase):
    def setUp(self):
        self.ws = make_ws(6)

    def tearDown(self):
        shutil.rmtree(self.ws.root, ignore_errors=True)

    def test_parse_pages_supports_unicode_delimiters_and_rejects_invalid_specs(self):
        self.assertEqual(paperdata.parse_pages("12–14，3、 5~7; 13"), [3, 5, 6, 7, 12, 13, 14])
        self.assertEqual(paperdata.parse_pages([4, 2, 4]), [2, 4])
        for bad in ("14-12", "0-3", "abc", "1-3-5", "-2"):
            with self.assertRaises(ValueError):
                paperdata.parse_pages(bad)

    def test_translate_api_validates_bounds_and_enqueues_explicit_range(self):
        calls = []
        fake_jobs = mock.Mock()
        fake_jobs.enqueue.side_effect = lambda ws, **kw: calls.append((ws.id, kw))

        res = translate_api.enqueue(fake_jobs, self.ws, {"pages": "2-4"})
        self.assertEqual(res, {"ok": True})
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][1]["pages"], [2, 3, 4])
        self.assertEqual(calls[0][1]["cap_check"], False)

        for bad_body in ({"pages": ""}, {"pages": "3-9"}, {"pages": "0-2"}, {"pages": "abc"}):
            with self.assertRaises(ValueError):
                translate_api.enqueue(fake_jobs, self.ws, bad_body)

    def test_merge_blocks_replaces_only_target_range_and_preserves_other_pages_and_notes(self):
        paperdata.merge_blocks(self.ws, {
            "blocks": [
                {"id": "p1-1", "type": "para", "page": 1, "en": "E1", "zh": "舊一"},
                {"id": "p2-1", "type": "para", "page": 2, "en": "E2", "zh": "舊二"},
                {"id": "p3-1", "type": "para", "page": 3, "en": "E3", "zh": "舊三"},
                {"id": "p4-1", "type": "para", "page": 4, "en": "E4", "zh": "舊四"},
            ]
        }, done=[1, 2, 3, 4])
        write_json_atomic(self.ws.root / "reader.json", {
            "edits": {"p1-1": "使用者修改"},
            "notes": {"p1-1": [{"id": "n1", "text": "保留筆記"}]},
        })

        paperdata.merge_blocks(self.ws, {
            "blocks": [
                {"id": "p2-1", "type": "para", "page": 2, "en": "E2", "zh": "新二"},
                {"id": "p3-1", "type": "para", "page": 3, "en": "E3", "zh": "新三"},
            ]
        }, done=[2, 3], replace_pages=[2, 3], check_boundaries=True)

        paper = self.ws.load("paper")
        zh_by_id = {b["id"]: b["zh"] for b in paper["blocks"]}
        self.assertEqual(zh_by_id, {"p1-1": "舊一", "p2-1": "新二", "p3-1": "新三", "p4-1": "舊四"})
        self.assertEqual(paper["translation"]["done_pages"], [1, 2, 3, 4])
        reader = self.ws.load("reader")
        self.assertEqual(reader["edits"]["p1-1"], "使用者修改")
        self.assertEqual(reader["notes"]["p1-1"][0]["text"], "保留筆記")


if __name__ == "__main__":
    unittest.main()
