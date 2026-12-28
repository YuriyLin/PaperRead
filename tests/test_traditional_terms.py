import json
import tempfile
import unittest
from pathlib import Path

from easyread import prompts
from easyread.store import Workspace, text_hash
from easyread.traditional import _fix_terms, convert, normalize, repair_terms


class TestTraditionalTerms(unittest.TestCase):
    def test_algorithm(self):
        cases = [
            ("算法", "演算法"),
            ("演算法", "演算法"),
            ("近似算法", "近似演算法"),
            ("近似演算法", "近似演算法"),
            ("贪心算法", "貪心演算法"),
            ("推演演算法", "推演演算法"),
        ]

        for src, expected in cases:
            with self.subTest(src=src):
                self.assertEqual(convert(src), expected)

    def test_idempotence(self):
        text = convert("近似算法")
        self.assertEqual(convert(text), text)

    def test_simplified_text_gets_the_terms_papers_use(self):
        self.assertEqual(convert("模型参数的扩展，每个像素的参数名"), "模型參數的擴展，每個像素的參數名")
        self.assertEqual(convert("扩展名"), "副檔名")
        self.assertIsNone(convert(None))

    def test_prompts_keep_the_right_words(self):
        rules = prompts.rules("zh-TW")
        self.assertIn("演算法", rules)
        self.assertNotIn("演演算法", rules)


class NormalizeTest(unittest.TestCase):
    def fixed(self, *texts):
        data = {"blocks": [{"zh": text} for text in texts]}
        normalize(data)
        return [block["zh"] for block in data["blocks"]]

    def test_traditional_text_is_never_touched(self):
        texts = ["這個演算法在線上調整參數與像素，擴展模型", "以循環神經網路處理局部特徵的實例", "支持這項主張的文件類型",
                 "皇后在公里外的檯面上干擾", "胜肽的對映", "演算法", "參數", "算法"]
        self.assertEqual(self.fixed(*texts), texts)
        self.assertEqual(self.fixed("演算法"), ["演算法"])  # nothing around it to tell either

    def test_simplified_text_is_converted_with_taiwanese_terms(self):
        self.assertEqual(self.fixed("这个软件的算法", "算法"), ["這個軟體的演算法", "演算法"])

    def test_a_few_simplified_characters_are_changed_alone(self):
        self.assertEqual(self.fixed("這個演算法的参數與實例，头发與发展"), ["這個演算法的參數與實例，頭髮與發展"])

    def test_sentence_ends_follow_the_same_choice(self):
        text = "软件的算法。很快。"
        data = {"zh": text, "sents": [[3, 6], [5, 9]]}
        normalize(data)
        self.assertEqual((data["zh"], data["sents"]), ("軟體的演算法。很快。", [[3, 7], [5, 10]]))


class RepairTermsTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "p"
        self.root.mkdir()

    def paper(self, target="zh-TW"):
        first = "這個演演算法有 7 B 引數。"
        zh = first + "它很快。"
        blocks = [
            {"id": "a", "type": "para", "page": 1, "zh": zh, "en": "This algorithm has 7B parameters. It is fast.",
             "sents": [[33, len(first)], [45, len(zh)]]},
            {"id": "b", "type": "para", "page": 1, "zh": "函式的引數", "en": "The arguments of the function, not its parameters"},
            {"id": "c", "type": "para", "page": 1, "zh": "推演演算法", "en": "Deriving the algorithm"},
            {"id": "t", "type": "table", "page": 1, "head": [["引數"]], "rows": [["7 B"]], "caption_zh": "引數量", "caption_en": "Parameters"},
        ]
        reader = {"rev": 3, "edits": {"a": {"zh": "我改過的演演算法", "base": text_hash(zh)}, "b": {"zh": "我寫的演演算法", "base": "x"}},
                  "notes": {"n": {"key": "a", "anchor": "a", "side": "zh", "quote": "演演算法有 7 B 引數", "prefix": "這個", "suffix": "。", "body": "我打的演演算法"}},
                  "ai_annotations": {"m": {"key": "a", "side": "zh", "quote": "它很快。", "prefix": "引數。", "source_zh_hash": text_hash(zh)}}}
        for name, data in (("paper", {"meta": {"target": target}, "blocks": blocks, "glossary": [{"en": "parameter", "zh": "引數"}]}), ("reader", reader)):
            (self.root / f"{name}.json").write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        return Workspace(self.root), zh

    def test_stored_translation_and_its_marks_are_corrected_together(self):
        ws, _ = self.paper()
        original = (self.root / "paper.json").read_bytes()
        self.assertTrue(repair_terms(ws))
        paper, reader = ws.load("paper"), ws.load("reader")
        a, b, c, t = paper["blocks"]
        self.assertEqual(a["zh"], "這個演算法有 7 B 參數。它很快。")
        self.assertEqual(a["zh"][a["sents"][0][1]:a["sents"][1][1]], "它很快。")
        self.assertEqual((b["zh"], c["zh"]), ("函式的引數", "推演演算法"))
        self.assertEqual((t["caption_zh"], paper["glossary"][0]["zh"]), ("參數量", "參數"))
        self.assertEqual(reader["edits"]["a"], {"zh": "我改過的演算法", "base": text_hash(a["zh"])})
        self.assertEqual(reader["edits"]["b"]["zh"], "我寫的演演算法")  # not taken over from the translation
        note = reader["notes"]["n"]
        self.assertIn(note["prefix"] + note["quote"] + note["suffix"], a["zh"])
        self.assertEqual(note["body"], "我打的演演算法")
        mark = reader["ai_annotations"]["m"]
        self.assertEqual((mark["prefix"], mark["source_zh_hash"]), ("參數。", text_hash(a["zh"])))
        self.assertEqual((self.root / "history/before-term-repair/paper.json").read_bytes(), original)
        self.assertFalse(repair_terms(ws))

    def test_other_languages_are_left_alone(self):
        ws, zh = self.paper(target="zh")
        self.assertFalse(repair_terms(ws))
        self.assertEqual(ws.load("paper")["blocks"][0]["zh"], zh)

    def test_the_source_text_decides_between_two_real_words(self):
        for zh, en, want in (
            ("可擴充套件性", "scalability", "可擴展性"), ("瀏覽器擴充套件", "a browser extension that scales", "瀏覽器擴充套件"),
            ("迴圈神經網路", "recurrent neural network", "循環神經網路"), ("巢狀迴圈", "nested loops", "巢狀迴圈"),
            ("區域性特徵", "local features", "局部特徵"), ("區域性差異", "regional differences", "區域性差異"),
            ("檔案影像", "document images", "文件影像"), ("設定檔案", "the document's config file", "設定檔案"),
            ("任務型別", "task types", "任務類型"), ("資料型別", "data types", "資料型別"),
            ("例項層級", "instance level", "實例層級"), ("條例項目", "items of the act", "條例項目"),
            ("可線上上傳", "upload online", "可線上上傳"),
        ):
            with self.subTest(zh=zh, en=en):
                self.assertEqual(_fix_terms(zh, en), want)
