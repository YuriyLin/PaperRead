"""句子級對齊：模型插的 ‖ 去掉後記成 sents；舊資料沒有 sents 照常；補譯、重譯、修正都相容。  python -m unittest tests.test_sentences"""
import json
import re
import shutil
import threading
import unittest
from unittest import mock

from easyread import engines, paperdata, prompts, sentences, translate
from tests.test_translate import make_ws


class UnmarkTest(unittest.TestCase):
    def test_para_gets_sents_and_clean_text(self):
        b = {"id": "p1-1", "type": "para", "en": "We study X. ‖ It works (see Fig. 2).", "zh": "我們研究 X。‖它有效（見圖 2）。"}
        sentences.attach([b])
        self.assertEqual(b["en"], "We study X. It works (see Fig. 2).")
        self.assertEqual(b["zh"], "我們研究 X。它有效（見圖 2）。")
        self.assertEqual(b["sents"], [[11, 7], [34, 17]])
        self.assertTrue(sentences.valid(b))

    def test_mismatched_counts_fall_back_to_paragraph(self):
        b = {"id": "p1-1", "type": "para", "en": "A. ‖ B. ‖ C.", "zh": "甲。‖乙丙。", "sents": [[1, 1], [2, 2]]}
        sentences.attach([b])
        self.assertEqual((b["en"], b["zh"]), ("A. B. C.", "甲。乙丙。"))
        self.assertNotIn("sents", b)  # 對不上就不記，舊的也去掉

    def test_empty_sentence_is_not_alignment(self):
        self.assertEqual(sentences.unmark("A. ‖‖ B."), ("A. B.", None))
        self.assertEqual(sentences.unmark("A. ‖"), ("A.", None))

    def test_mark_inside_math_is_kept(self):
        b = {"id": "p", "type": "para", "en": "Let $\\|x‖$ be small. ‖ Done.", "zh": "設 $\\|x‖$ 很小。‖完成。"}
        sentences.attach([b])
        self.assertIn("‖$", b["en"])
        self.assertEqual(len(b["sents"]), 2)

    def test_norm_bars_in_text_are_not_boundaries(self):
        self.assertEqual(sentences.unmark("‖w‖ bound"), ("‖w‖ bound", None))
        self.assertEqual(sentences.unmark("norm ‖x‖. ‖ Next one."), ("norm ‖x‖. Next one.", [9]))
        b = {"id": "s1", "type": "heading", "en": "Bounds on ‖w‖", "zh": "‖w‖ 的界"}
        sentences.attach([b])
        self.assertEqual((b["en"], b["zh"]), ("Bounds on ‖w‖", "‖w‖ 的界"))

    def test_korean_keeps_space_between_sentences(self):
        self.assertEqual(sentences.unmark("첫 문장입니다. ‖ 다음"), ("첫 문장입니다. 다음", [8]))

    def test_latin_target_keeps_space(self):
        self.assertEqual(sentences.unmark("Phrase un. ‖ Phrase deux."), ("Phrase un. Phrase deux.", [10]))

    def test_utf16_offsets_for_astral_chars(self):
        b = {"id": "p", "type": "para", "en": "𝑥 is big. ‖ Yes.", "zh": "𝑥 很大。‖是的。"}
        sentences.attach([b])
        self.assertEqual(b["sents"][0], [10, 6])  # 𝑥 在 JS 裡佔 2
        self.assertTrue(sentences.valid(b))

    def test_list_items_and_stray_marks(self):
        blocks = [{"id": "l", "type": "list", "items": [{"en": "One. ‖ Two.", "zh": "一。‖二。"}, {"en": "Solo.", "zh": "單獨。"}]},
                  {"id": "s1", "type": "heading", "en": "Intro ‖", "zh": "引言"},
                  {"id": "f1", "type": "figure", "caption_en": "Figure 1: a. ‖ b.", "caption_zh": "圖 1：甲。‖乙。"}]
        sentences.attach(blocks)
        self.assertEqual(blocks[0]["items"][0]["sents"], [[4, 2], [9, 4]])
        self.assertNotIn("sents", blocks[0]["items"][1])
        self.assertEqual(blocks[1]["en"], "Intro")
        self.assertNotIn("‖", blocks[2]["caption_en"] + blocks[2]["caption_zh"])

    def test_valid_rejects_changed_text(self):
        b = {"en": "A. B.", "zh": "甲。乙。", "sents": [[2, 2], [5, 4]]}
        self.assertTrue(sentences.valid(b))
        self.assertFalse(sentences.valid(dict(b, zh="甲。乙乙。")))  # 譯文被改過
        self.assertFalse(sentences.valid(dict(b, sents=[[5, 4]])))
        self.assertFalse(sentences.valid({"en": "A.", "zh": "甲。"}))  # 舊資料


class SplitTest(unittest.TestCase):
    def test_split_en_skips_abbreviations_and_math(self):
        t = "Smith et al. showed this. Fig. 3 shows J. Doe results! Then 3.5 is fine. We use $x. Y$ here. Done."
        ends = sentences.split_en(t)
        self.assertEqual([t[:e].split()[-1] for e in ends], ["this.", "results!", "fine.", "here."])

    def test_mark_en_round_trip(self):
        en = "First one. Second one. Third."
        marked, cut = sentences.mark_en(en)
        self.assertEqual(marked, "First one. ‖ Second one. ‖ Third.")
        zh, sents = sentences.zh_sents(en, cut, "第一。‖第二。‖第三。")
        self.assertEqual(zh, "第一。第二。第三。")
        self.assertTrue(sentences.valid({"en": en, "zh": zh, "sents": sents}))
        self.assertIsNone(sentences.zh_sents(en, cut, "第一。‖第二第三。")[1])

    def test_mark_en_follows_stored_sents(self):
        b = {"en": "A b. C d.", "zh": "甲。乙。", "sents": [[4, 2], [9, 4]]}
        self.assertEqual(sentences.mark_en(b["en"], b["sents"])[0], "A b. ‖ C d.")


class MergeTest(unittest.TestCase):
    def setUp(self):
        self.ws = make_ws(2)

    def tearDown(self):
        shutil.rmtree(self.ws.root, ignore_errors=True)

    def test_merge_stores_sents_and_old_format_untouched(self):
        paperdata.merge_blocks(self.ws, {"blocks": [
            {"id": "p1-1", "type": "para", "page": 1, "en": "A. ‖ B.", "zh": "甲。‖乙。"},
            {"id": "p1-2", "type": "para", "page": 1, "en": "Old style.", "zh": "舊格式。"}]}, done=[1])
        b1, b2 = self.ws.load("paper")["blocks"]
        self.assertEqual(b1["sents"], [[2, 2], [5, 4]])
        self.assertEqual(b2, {"id": "p1-2", "type": "para", "page": 1, "en": "Old style.", "zh": "舊格式。"})

    def test_set_block_text_replaces_or_drops_sents(self):
        paperdata.merge_blocks(self.ws, {"blocks": [{"id": "p1-1", "type": "para", "page": 1, "en": "A. ‖ B.", "zh": "甲。‖乙。"}]})
        paperdata.set_block_text(self.ws, "p1-1", "新譯文")
        self.assertNotIn("sents", self.ws.load("paper")["blocks"][0])
        paperdata.set_block_text(self.ws, "p1-1", "新甲。新乙。", [[2, 3], [5, 6]])
        self.assertEqual(self.ws.load("paper")["blocks"][0]["sents"], [[2, 3], [5, 6]])

    def test_retranslate_prompt_marks_english(self):
        paperdata.merge_blocks(self.ws, {"blocks": [{"id": "p1-1", "type": "para", "page": 1, "en": "A b. ‖ C d.", "zh": "甲。‖乙。"}]})
        text, ends = prompts.retranslate(self.ws, "p1-1", "")
        self.assertIn("A b. ‖ C d.", text)
        self.assertEqual(ends, ("A b. C d.", [4]))

    def test_retranslate_keeps_alignment(self):
        paperdata.merge_blocks(self.ws, {"blocks": [{"id": "p1-1", "type": "para", "page": 1, "en": "A b. ‖ C d.", "zh": "甲。‖乙。"}]})
        with mock.patch.object(engines, "run", lambda *a, **k: json.dumps({"zh": "新甲。‖新乙。"})):
            translate.retranslate(self.ws, {}, "p1-1", "", None)
        b = self.ws.load("paper")["blocks"][0]
        self.assertEqual((b["zh"], b["sents"]), ("新甲。新乙。", [[4, 3], [9, 6]]))


class PipelineTest(unittest.TestCase):
    def setUp(self):
        self.ws = make_ws(2)
        self.cfg = {"engine": "openai", "batch_pages": 1, "concurrency": 1, "openai": {"vision": False}}
        self.patches = [mock.patch.object(translate.pdfwork, "locate", lambda root: None),
                        mock.patch.object(translate, "tex_problems", lambda tex: [])]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        shutil.rmtree(self.ws.root, ignore_errors=True)

    def test_translate_batch_and_check_quote(self):
        def run(cfg, prompt, cwd, images=None, cancel=None, meter=None, json_mode=False):
            self.assertTrue(any(mark in prompt for mark in ("句子對齊", "句子對齊")))
            page = int(re.search(r"(?:這次只處理第|這次只處理第) ([\d, ]+) (?:頁|頁)", prompt)[1].split(",")[0])
            return json.dumps({"blocks": [{"id": f"p{page}-1", "type": "para", "page": page, "en": "One. ‖ Two.", "zh": "一。‖二。"}],
                               "checks": [{"anchor": f"p{page}-1", "quote": "一。‖二", "body": "x"}]})
        with mock.patch.object(engines, "run", run):
            self.assertEqual(translate.translate_pages(self.ws, self.cfg, [1, 2], threading.Event(), lambda *a: None), {})
        blocks = self.ws.load("paper")["blocks"]
        self.assertTrue(all(b["sents"] == [[4, 2], [9, 4]] for b in blocks))
        self.assertEqual(self.ws.load("discussion")["entries"][0]["quote"], "一。二")

    def test_fill_after_read_aligns_with_program_split(self):
        def structure(cfg, prompt, cwd, images=None, cancel=None, meter=None, json_mode=False):
            page = int(re.search(r"(?:這次只處理第|這次只處理第) ([\d, ]+) (?:頁|頁)", prompt)[1].split(",")[0])
            return json.dumps({"blocks": [{"id": f"p{page}-1", "type": "para", "page": page, "en": "First. Second one."},
                                          {"id": f"s{page}", "type": "heading", "page": page, "en": "Intro. Part"}]})
        seen = []

        def fill(cfg, prompt, cwd, images=None, cancel=None, meter=None, json_mode=False):
            marker = next(m for m in ("要翻譯的內容（鍵 → 英文）：\n", "要翻譯的內容（鍵 → 英文）：\n") if m in prompt)
            items = json.loads(prompt.split(marker, 1)[1])
            seen.append(items)
            self.assertIn("‖ 是句子分界", prompt)
            return json.dumps({"zh": {k: ("第一。‖第二。" if "‖" in v else "標題") for k, v in items.items()}})
        with mock.patch.object(engines, "run", structure):
            translate.translate_pages(self.ws, self.cfg, [1, 2], threading.Event(), lambda *a: None, read=True)
        with mock.patch.object(engines, "run", fill):
            self.assertEqual(translate.translate_pages(self.ws, self.cfg, [1, 2], threading.Event(), lambda *a: None), {})
        self.assertEqual(seen[0], {"p1-1": "First. ‖ Second one.", "s1": "Intro. Part"})  # 標題不切
        p = next(b for b in self.ws.load("paper")["blocks"] if b["id"] == "p1-1")
        self.assertEqual((p["en"], p["zh"], p["sents"]), ("First. Second one.", "第一。第二。", [[6, 3], [18, 6]]))
        self.assertEqual(next(b for b in self.ws.load("paper")["blocks"] if b["id"] == "s1")["zh"], "標題")


if __name__ == "__main__":
    unittest.main()
