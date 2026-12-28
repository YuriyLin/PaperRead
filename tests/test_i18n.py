"""介面語言：系統語言判斷、tr 填佔位符、頁面注入詞典，以及所有介面文字都有英文。  python -m unittest tests.test_i18n"""
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

from easyread import i18n

ROOT = Path(__file__).resolve().parents[1]


class I18nTest(unittest.TestCase):
    def setUp(self):
        i18n.system_lang.cache_clear()

    def tearDown(self):
        i18n.system_lang.cache_clear()

    def test_system_lang_from_electron(self):
        for tag, want in (("zh-CN", "zh-TW"), ("zh-TW", "zh-TW"), ("zh-HK", "zh-TW"), ("zh-Hant", "zh-TW"), ("pt-BR", "pt-BR"), ("pt_BR", "pt-BR"), ("pt-PT", "pt-BR"), ("pt", "pt-BR"), ("en-US", "en"), ("de", "en"), ("ja", "en")):
            i18n.system_lang.cache_clear()
            with mock.patch.dict(os.environ, {"EASYREAD_SYSTEM_LANG": tag}):
                self.assertEqual(i18n.system_lang(), want, tag)

    def test_system_lang_from_env(self):
        env = {k: v for k, v in os.environ.items() if k not in ("EASYREAD_SYSTEM_LANG", "LC_ALL", "LC_MESSAGES", "LANGUAGE")}
        env["LANG"] = "de_DE.UTF-8"
        with mock.patch.dict(os.environ, env, clear=True):
            self.assertEqual(i18n.system_lang(), "en")
        i18n.system_lang.cache_clear()
        env["LANG"] = "pt_BR.UTF-8"
        with mock.patch.dict(os.environ, env, clear=True):
            self.assertEqual(i18n.system_lang(), "pt-BR")

    def test_choice_overrides_system(self):
        with mock.patch.object(i18n, "system_lang", lambda: "zh"), mock.patch.object(i18n, "choice", lambda: "en"):
            self.assertEqual(i18n.lang(), "en")
        with mock.patch.object(i18n, "system_lang", lambda: "en"), mock.patch.object(i18n, "choice", lambda: "auto"):
            self.assertEqual(i18n.lang(), "en")

    def test_tr(self):
        fake = {"已匯入 {n} 篇": "Imported {n} papers"}
        fake_pt = {"已匯入 {n} 篇": "{n} artigos importados"}
        with mock.patch.object(i18n, "en_dict", lambda: fake), mock.patch.object(i18n, "pt_br_dict", lambda: fake_pt):
            with mock.patch.object(i18n, "lang", lambda: "en"):
                self.assertEqual(i18n.tr("已匯入 {n} 篇", n=3), "Imported 3 papers")
                self.assertEqual(i18n.tr("詞典裡沒有"), "詞典裡沒有")
            with mock.patch.object(i18n, "lang", lambda: "pt-BR"):
                self.assertEqual(i18n.tr("已匯入 {n} 篇", n=3), "3 artigos importados")
                self.assertEqual(i18n.tr("詞典裡沒有"), "詞典裡沒有")
            with mock.patch.object(i18n, "lang", lambda: "zh"):
                self.assertEqual(i18n.tr("已匯入 {n} 篇", n=3), "已匯入 3 篇")

    def test_parse_json_reports_model_output_without_json(self):
        from easyread.engines import EngineError, parse_json

        with mock.patch.object(i18n, "lang", lambda: "en"), mock.patch.object(
            i18n, "en_dict", lambda: {"模型回應中找不到 JSON：{text}": "No JSON in model output: {text}"}
        ):
            with self.assertRaisesRegex(EngineError, "No JSON in model output: plain text"):
                parse_json("plain text")

        self.assertEqual(parse_json('{"translated": "ok"}'), {"translated": "ok"})

    def test_traditional_conversion_uses_taiwan_terms(self):
        with mock.patch.object(i18n, "lang", lambda: "zh-TW"):
            self.assertEqual(i18n.tr("設定、軟體和資料夾"), "設定、軟體和資料夾")

    def test_first_run_choice_defaults_to_traditional_chinese(self):
        from easyread import prefs
        env = {k: v for k, v in os.environ.items() if k != "EASYREAD_LANG"}
        with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(prefs, "load", lambda: {}):
            self.assertEqual(i18n.choice(), "zh-TW")

    def test_forced_language_wins_without_reading_the_settings(self):
        from easyread import prefs
        with mock.patch.object(prefs, "load", side_effect=AssertionError("settings were read")):
            for forced, want in (("zh", "zh-TW"), ("zh-TW", "zh-TW"), ("en", "en"), ("pt-BR", "pt-BR"), ("pt_BR", "pt-BR")):
                with mock.patch.dict(os.environ, {"EASYREAD_LANG": forced}):
                    self.assertEqual(i18n.choice(), want)

    def test_inject(self):
        page = '<html lang="zh-TW">\n<head><title>EasyRead</title></head>'
        self.assertNotIn("pr-i18n", i18n.inject(page, "zh"))
        with mock.patch.object(i18n, "en_dict", lambda: {"設定": "Settings</script>"}):
            out = i18n.inject(page, "en")
        self.assertIn('<html lang="en"', out)
        self.assertIn('id="pr-i18n"', out)
        self.assertNotIn("Settings</script>", out)  # 詞典裡的 < 要轉義，不能提前結束 script
        with mock.patch.object(i18n, "pt_br_dict", lambda: {"設定": "Configurações</script>"}):
            out_pt = i18n.inject(page, "pt-BR")
        self.assertIn('<html lang="pt-BR"', out_pt)
        self.assertIn('id="pr-i18n"', out_pt)
        self.assertIn("Configurações\\u003c/script>", out_pt)
        self.assertNotIn("Configurações</script>", out_pt)

    def test_inject_keeps_traditional_html_and_sets_locale(self):
        page = ('<html lang="zh-TW"><head><title>設定</title></head><body>'
                '<button title="開啟設定">設定</button><input placeholder="搜尋資料夾">'
                '<script>const label = "設定";</script></body></html>')
        out = i18n.inject(page, "zh-TW")
        self.assertIn('<html lang="zh-TW"', out)
        self.assertIn("<title>設定</title>", out)
        self.assertIn('title="開啟設定"', out)
        self.assertIn("<button title=\"開啟設定\">設定</button>", out)
        self.assertIn('placeholder="搜尋資料夾"', out)
        self.assertIn('const label = "設定";', out)

    def test_note_quote_controls_have_english(self):
        self.assertEqual(i18n.en_dict().get("收合引用"), "Collapse quote")
        self.assertEqual(i18n.en_dict().get("展開引用"), "Expand quote")

    def test_ui_strings_use_taiwan_wording(self):
        # The source strings are the Traditional Chinese interface, so the wording has to be right in the source.
        sys.path.insert(0, str(ROOT / "scripts"))
        try:
            import i18n_check
        finally:
            sys.path.pop(0)
        keys, _ = i18n_check.collect()
        mainland = ("后", "后臺", "後臺", "當前", "型別", "佈局", "字號", "版心", "賬號", "熒光", "梯子", "VPN", "國內", "海外", "中國站", "鏡像", "網盤", "回收站", "徹底刪除",
                    "獲取", "繫結", "介面地址", "標籤頁", "撤銷", "超時", "雙擊", "拖動", "滾動", "本地", "生成", "校驗", "打開", "側邊欄", "點擊", "日誌", "手編", "“", "”",
                    "链", "删", "标", "颜", "撤销", "应用", "粗体", "斜体", "绿", "蓝", "红", "黄")
        bad = sorted(key for key in keys if any(word in key for word in mainland))
        self.assertEqual(bad, [])

    def test_every_ui_string_has_english(self):
        result = subprocess.run(
            [sys.executable, str(ROOT / "scripts" / "i18n_check.py")],
            capture_output=True, text=True, encoding="utf-8",
        )
        self.assertEqual(result.returncode, 0, result.stdout[-3000:])


class I18nSettingsTest(unittest.TestCase):
    def test_zh_tw_uses_source_strings_without_conversion_script(self):
        # zh-TW is now the source language: inject() only rewrites the lang
        # attribute and no longer emits a pr-zh-tw conversion script.
        html = '<html lang="zh-TW"><head><title>PaperRead</title></head><body></body></html>'
        injected = i18n.inject(html, language="zh-TW")
        self.assertIn('<html lang="zh-TW"', injected)
        self.assertNotIn('id="pr-zh-tw"', injected)

    def test_en_includes_tab_autohide_translations(self):
        html = '<html lang="zh-TW"><head><title>PaperRead</title></head><body></body></html>'
        injected = i18n.inject(html, language="en")
        self.assertIn('id="pr-i18n"', injected)
        start = injected.find('<script id="pr-i18n" type="application/json">') + len('<script id="pr-i18n" type="application/json">')
        end = injected.find('</script>', start)
        payload = json.loads(injected[start:end])
        self.assertIn("自動隱藏分頁列", payload)
        self.assertEqual(payload["自動隱藏分頁列"], "Auto-hide tabs")
        self.assertIn("移出分頁列時自動收合，滑鼠移至頂部邊緣時滑出，提供更開闊的閱讀視野", payload)

    def test_brand_mark_has_explicit_dimensions(self):
        lib_html = Path("easyread/web/library.html").read_text(encoding="utf-8")
        self.assertIn('class="mark" src="/web/paperread-mark.png" width="26" height="26"', lib_html)


class ReleaseI18nTest(unittest.TestCase):
    def test_english_dictionary_has_no_duplicate_keys(self):
        pairs = json.loads((ROOT / "easyread/web/i18n/en.json").read_text(encoding="utf-8"), object_pairs_hook=list)
        keys = [key for key, _ in pairs]
        self.assertEqual(len(keys), len(set(keys)))

    def test_new_feature_translations_preserve_named_parameters(self):
        import re
        en = json.loads((ROOT / "easyread/web/i18n/en.json").read_text(encoding="utf-8"))
        sources = ["common/page-cap.js", "library/cite-export.js", "common/cite.js",
                   "common/library-nav.js", "library/import.js", "library/detail.js"]
        for source in sources:
            code = (ROOT / "easyread/web/js" / source).read_text(encoding="utf-8")
            for key in re.findall(r'PR\.t\("([^"\n]+)"', code):
                with self.subTest(source=source, key=key):
                    self.assertTrue(en.get(key))
                    self.assertEqual(set(re.findall(r"\{\w+\}", key)), set(re.findall(r"\{\w+\}", en[key])))
                    self.assertIsNone(re.search("[一-鿿]", en[key]))

    def test_pt_br_dictionary_has_no_duplicate_keys_and_matches_en(self):
        import re
        en_pairs = json.loads((ROOT / "easyread/web/i18n/en.json").read_text(encoding="utf-8"), object_pairs_hook=list)
        pt_pairs = json.loads((ROOT / "easyread/web/i18n/pt-BR.json").read_text(encoding="utf-8"), object_pairs_hook=list)
        pt_keys = [key for key, _ in pt_pairs]
        self.assertEqual(len(pt_keys), len(set(pt_keys)))
        en = dict(en_pairs)
        pt_br = dict(pt_pairs)
        self.assertEqual(set(pt_br.keys()), set(en.keys()))
        ph_re = re.compile(r"\{[A-Za-z0-9_]+\}")
        for key, en_val in en.items():
            pt_val = pt_br[key]
            self.assertIsInstance(pt_val, str)
            self.assertTrue(pt_val.strip(), msg=f"Empty pt-BR translation for {key!r}")
            self.assertEqual(sorted(ph_re.findall(en_val)), sorted(ph_re.findall(pt_val)), msg=key)
            self.assertIsNone(re.search("[一-鿿]", pt_val), msg=f"CJK character in pt-BR for {key!r}")


if __name__ == "__main__":
    unittest.main()
