"""EPUB 3.0 匯出測試：ZIP 結構、嚴格 XML 檢查、雙語正文、批註劃線、插圖、論文筆記與 HTTP 介面。"""
from __future__ import annotations

import io
import os
import tempfile
import threading
import unittest
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

from easyread import config, server
from easyread.epub import build_epub
from easyread.store import Workspace, write_json_atomic


class EpubExportTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.ws = Workspace(Path(self.tmp.name) / "paper001")
        (self.ws.root / "figures").mkdir(parents=True)
        (self.ws.root / "figures" / "fig1.png").write_bytes(b"\x89PNG\r\n\x1a\nfake-png-bytes")
        (self.ws.root / "figures" / "fig1-zh.webp").write_bytes(b"RIFF\x00\x00\x00\x00WEBPVP8 fake")

        write_json_atomic(self.ws.paper_path, {
            "schema": 2,
            "meta": {
                "title_zh": "给评测加上误差条：$\\alpha < \\beta$ & 统计学方法",
                "short_zh": "误差条评测",
                "title_en": "Adding Error Bars to Evals: Statistical Methods",
                "authors": "Evan Miller",
                "affiliation": "Anthropic",
                "date": "2024-11-04",
                "venue": "arXiv:2411.00640",
                "target": "zh",
                "pages": [{"n": 1, "img": "pages/p1.webp"}],
            },
            "translation": {"done_pages": [1]},
            "references": [
                {"id": "1", "text": "Smith et al. (2024). Evaluation Stats. https://example.com/paper"},
                {"id": "Miller-2024", "text": "Miller, E. (2024). Error bars."},
            ],
            "blocks": [
                {
                    "id": "abs",
                    "type": "para",
                    "role": "abstract",
                    "page": 1,
                    "zh": "这是摘要，包含 **粗体**、*斜体*、行内公式 $a < b & c > d$ 和代码 `<div & x>`。",
                    "en": "This is the abstract with **bold**, $a < b & c > d$, and `code`.",
                },
                {
                    "id": "h1",
                    "type": "heading",
                    "level": 1,
                    "num": "1",
                    "page": 1,
                    "zh": "引言",
                    "en": "Introduction",
                },
                {
                    "id": "p1",
                    "type": "para",
                    "page": 1,
                    "zh": "第一段原始译文，引用了[图 1](#fig:1)和[文献 1](#cite:1)，含特殊符号 & < >。\x07",
                    "en": "First paragraph original English text referencing [Figure 1](#fig:1).",
                },
                {
                    "id": "p-en-only",
                    "type": "para",
                    "page": 1,
                    "en": "An untranslated English-only paragraph with $x < y$.",
                },
                {
                    "id": "h1-1",
                    "type": "heading",
                    "level": 2,
                    "num": "1.1",
                    "page": 1,
                    "zh": "方法细节",
                    "en": "Method Details",
                },
                {
                    "id": "lst1",
                    "type": "para",
                    "role": "listing",
                    "num": "1",
                    "page": 1,
                    "zh": "def score(a, b):\n    return a < b and b > 0",
                    "en": "def score(a, b):\n    return a < b and b > 0",
                },
                {
                    "id": "eq1",
                    "type": "math",
                    "tag": "1",
                    "page": 1,
                    "tex": r"\text{SE} = \sqrt{\frac{p(1-p)}{n}} & \alpha < 0.05",
                },
                {
                    "id": "l1",
                    "type": "list",
                    "ordered": False,
                    "page": 1,
                    "items": [
                        {"zh": "第一条列表项", "en": "First list item"},
                        {"zh": "第二条列表项", "en": "Second list item"},
                    ],
                },
                {
                    "id": "t1",
                    "type": "table",
                    "num": "1",
                    "page": 1,
                    "align": "lr",
                    "head": [["模型", "准确率"]],
                    "rows": [["  Baseline", "82.1%\n(±1.2%)"], ["注：所有结果取均值。", ""]],
                    "caption_zh": "表 1：评测结果对比",
                    "caption_en": "Table 1: Benchmark comparison",
                },
                {
                    "id": "f1",
                    "type": "figure",
                    "num": "1",
                    "page": 1,
                    "src": "figures/fig1.png",
                    "translated_image": {"src": "figures/fig1-zh.webp", "source": "figures/fig1.png"},
                    "caption_zh": "图 1：误差条示意图",
                    "caption_en": "Figure 1: Error bar diagram",
                },
            ],
        })

        write_json_atomic(self.ws.reader_path, {
            "schema": 2,
            "rev": 3,
            "edits": {
                "p1": {"zh": "第一段修订译文，重点关注**误差条**与[图 1](#fig:1)以及[文献 1](#cite:1)。"},
            },
            "notes": {
                "n-hl": {
                    "id": "n-hl",
                    "anchor": "p1",
                    "key": "p1",
                    "side": "zh",
                    "kind": "highlight",
                    "color": "yellow",
                    "quote": "重点关注误差条",
                    "body": "",
                    "deleted": False,
                },
                "n-note": {
                    "id": "n-note",
                    "anchor": "p1",
                    "key": "p1",
                    "side": "zh",
                    "kind": "note",
                    "color": "blue",
                    "quote": "修订译文",
                    "body": "这里要核对公式 $x < y$ 的推导。",
                    "deleted": False,
                },
                "n-del": {
                    "id": "n-del",
                    "anchor": "p1",
                    "key": "p1",
                    "side": "zh",
                    "kind": "note",
                    "body": "这条已删除，不应出现",
                    "deleted": True,
                },
                "n-unmatched": {
                    "id": "n-unmatched",
                    "anchor": "p1",
                    "key": "p1",
                    "side": "zh",
                    "kind": "highlight",
                    "quote": "不存在的正文片段",
                    "body": "這條未命中不該顯示膠囊",
                    "deleted": False,
                },
            },
            "paper_note": {
                "body": "# 总结\n\n这篇论文非常实用，给出了样本量估算方法。\n\n- 要点 1：中心极限定理\n- 要点 2：配对检验\n\n```python\nassert 1 < 2\n```",
            },
        })

        write_json_atomic(self.ws.discussion_path, {
            "schema": 2,
            "entries": [
                {"id": "d1", "anchor": "p1", "kind": "explain", "title": "补充解释", "body": "标准误随 $\\sqrt{n}$ 缩小。"},
            ],
        })

    def _assert_valid_epub_archive(self, epub_bytes: bytes) -> dict[str, bytes]:
        with zipfile.ZipFile(io.BytesIO(epub_bytes), "r") as zf:
            infos = zf.infolist()
            self.assertGreater(len(infos), 5)
            # 1. mimetype 必須是第一個條目且不壓縮
            self.assertEqual(infos[0].filename, "mimetype")
            self.assertEqual(infos[0].compress_type, zipfile.ZIP_STORED)
            self.assertEqual(zf.read("mimetype"), b"application/epub+zip")

            files = {info.filename: zf.read(info.filename) for info in infos}

        for required in ("META-INF/container.xml", "OEBPS/content.opf", "OEBPS/nav.xhtml", "OEBPS/toc.ncx", "OEBPS/style.css"):
            self.assertIn(required, files, f"Missing required EPUB entry: {required}")

        # 2. 每個 XML / XHTML / OPF / NCX 都必須嚴格透過 ET.fromstring
        for name, data in files.items():
            if name.endswith((".xhtml", ".opf", ".ncx", ".xml")):
                with self.subTest(xml_entry=name):
                    try:
                        ET.fromstring(data)
                    except ET.ParseError as exc:
                        self.fail(f"Invalid XML in {name}: {exc}\n{data.decode('utf-8', errors='replace')}")
        return files

    def test_build_epub_full_content_and_strict_xml(self):
        out = build_epub(self.ws)
        self.assertTrue(out.is_file())
        self.assertEqual(out.suffix, ".epub")
        files = self._assert_valid_epub_archive(out.read_bytes())

        # 檢查 OPF 後設資料與資源清單
        opf_text = files["OEBPS/content.opf"].decode("utf-8")
        self.assertIn("Evan Miller", opf_text)
        self.assertIn("arXiv:2411.00640", opf_text)
        self.assertIn("zh-CN", opf_text)
        self.assertIn("image/png", opf_text)
        self.assertIn("image/webp", opf_text)
        self.assertIn("mso.js", opf_text)
        self.assertIn('properties="scripted"', opf_text)
        self.assertIn("paper-note.xhtml", opf_text)
        self.assertIn("OEBPS/mso.js", files)

        # 檢查目錄包含標題、二級標題與論文筆記
        nav_text = files["OEBPS/nav.xhtml"].decode("utf-8")
        ncx_text = files["OEBPS/toc.ncx"].decode("utf-8")
        for expected_toc in ("1 引言", "1.1 方法细节", "論文筆記"):
            self.assertIn(expected_toc, nav_text)
            self.assertIn(expected_toc, ncx_text)

        # 合併所有章節文字檢查正文內容
        chapter_texts = "\n".join(
            data.decode("utf-8")
            for name, data in files.items()
            if name.startswith("OEBPS/ch-") and name.endswith(".xhtml")
        )
        # 譯文（採用修訂譯文）與原文雙語並存
        self.assertIn("修订译文", chapter_texts)
        self.assertNotIn("第一段原始译文", chapter_texts)
        self.assertIn("First paragraph original English text", chapter_texts)
        # 僅有原文的段落只出現一次
        self.assertEqual(chapter_texts.count("An untranslated English-only paragraph"), 1)
        # 划线醒目提示 <mark> 搭配 EPUB 3 弹出式脚注（noteref + aside footnote）
        self.assertIn('<mark class="hl hl-yellow">', chapter_texts)
        self.assertIn('<mark class="hl hl-blue">', chapter_texts)
        self.assertIn('epub:type="noteref"', chapter_texts)
        self.assertIn('<aside epub:type="footnote"', chapter_texts)
        self.assertIn("这里要核对公式", chapter_texts)
        # AI 回答默认折叠在 <details class="ai-fold"> 中（无 open 属性）
        self.assertIn('<details class="ai-fold">', chapter_texts)
        self.assertNotIn('<details class="ai-fold" open', chapter_texts)
        self.assertIn('<summary class="ai-fold-summary">', chapter_texts)
        self.assertIn("补充解释", chapter_texts)
        self.assertNotIn("这条已删除，不应出现", chapter_texts)
        self.assertNotIn("note-ref-row", chapter_texts)
        self.assertNotIn("noteref-pill", chapter_texts)
        self.assertNotIn("這條未命中不該顯示膠囊", chapter_texts)
        # 多状态三语切换控件存在于章节正文
        for token in (
            'id="mso-bi"',
            'id="mso-zh"',
            'id="mso-en"',
            'type="button"',
            'data-mode="bi"',
            'data-mode="zh"',
            'data-mode="en"',
            'src="mso.js"',
        ):
            self.assertIn(token, chapter_texts)
        mso_js = files["OEBPS/mso.js"].decode("utf-8")
        for js_token in ("touchend", "click", "preventDefault"):
            self.assertIn(js_token, mso_js)
        # 表格、程式碼清單、公式、圖片、參考文獻均存在
        self.assertIn("<table class=\"data-table\">", chapter_texts)
        self.assertIn("Baseline", chapter_texts)
        self.assertIn("def score(a, b):", chapter_texts)
        self.assertIn("math-block", chapter_texts)
        self.assertIn("<img src=\"images/", chapter_texts)
        self.assertIn("Smith et al. (2024)", chapter_texts)

        # 圖片位元組實際打入壓縮包
        image_files = [name for name in files if name.startswith("OEBPS/images/")]
        self.assertEqual(len(image_files), 2)
        self.assertIn(b"\x89PNG\r\n\x1a\nfake-png-bytes", files.values())

        # 獨立論文筆記章節
        paper_note_xhtml = files["OEBPS/paper-note.xhtml"].decode("utf-8")
        self.assertIn("这篇论文非常实用", paper_note_xhtml)
        self.assertIn("assert 1 &lt; 2", paper_note_xhtml)

    def test_exclude_notes_opt_out_produces_clean_bilingual_only(self):
        out = build_epub(self.ws, include_notes=False)
        files = self._assert_valid_epub_archive(out.read_bytes())
        chapter_texts = "\n".join(
            data.decode("utf-8")
            for name, data in files.items()
            if name.startswith("OEBPS/ch-") and name.endswith(".xhtml")
        )
        self.assertNotIn('<mark class="hl', chapter_texts)
        self.assertNotIn('epub:type="noteref"', chapter_texts)
        self.assertNotIn("ai-fold", chapter_texts)
        self.assertNotIn("这里要核对公式", chapter_texts)
        self.assertNotIn("补充解释", chapter_texts)
        self.assertNotIn("OEBPS/paper-note.xhtml", files)

    def test_equations_are_offline_images_with_source_fallback(self):
        write_json_atomic(self.ws.paper_path, {"blocks": [
            {"type": "para", "id": "p", "zh": r"比较 $x_i$ 和 \(x_i\)，保留代码 `$x_i$`。"},
            {"type": "math", "id": "eq", "tex": r"\frac{a}{b}", "tag": "2"},
            {"type": "math", "id": "unknown", "tex": r"\unknowncommand{x}"},
        ]})
        write_json_atomic(self.ws.reader_path, {"paper_note": {"body": "$$\n\\sqrt{x}\n$$"}})
        files = self._assert_valid_epub_archive(build_epub(self.ws).read_bytes())
        body = files["OEBPS/ch-00.xhtml"].decode()
        self.assertIn('<code>$x_i$</code>', body)
        self.assertIn(r'<code class="math-tex">\unknowncommand{x}</code>', body)
        self.assertIn('<span class="math-tag">(2)</span>', body)
        self.assertEqual(body.count('src="math/eq-1.svg"'), 2)
        self.assertIn(b'class="equation"', files["OEBPS/paper-note.xhtml"])
        manifest = ET.fromstring(files["OEBPS/content.opf"])
        images = manifest.findall(".//{*}item[@media-type='image/svg+xml']")
        self.assertEqual(len(images), 3)
        for image in images:
            svg = ET.fromstring(files["OEBPS/" + image.attrib["href"]])
            self.assertIsNotNone(svg.find(".//{http://www.w3.org/2000/svg}path"))

    def test_no_paper_note_omits_paper_note_chapter(self):
        write_json_atomic(self.ws.reader_path, {"schema": 2, "rev": 1, "edits": {}, "notes": {}, "paper_note": {}})
        out = build_epub(self.ws)
        files = self._assert_valid_epub_archive(out.read_bytes())
        self.assertNotIn("OEBPS/paper-note.xhtml", files)

    def test_http_endpoint_returns_epub(self):
        # The delayed index sync would outlive this test and open its database inside a later test's temp folder.
        sync = mock.patch("easyread.research.index.schedule_sync")
        sync.start()
        self.addCleanup(sync.stop)
        old_env = os.environ.get("EASYREAD_LIBRARY")
        old_app = getattr(server.Handler, "app", None)
        os.environ["EASYREAD_LIBRARY"] = self.tmp.name
        try:
            server.Handler.app = server.App(config.load())
            httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
            threading.Thread(target=httpd.serve_forever, daemon=True).start()
            try:
                url = f"http://127.0.0.1:{httpd.server_address[1]}/api/p/paper001/export?format=epub"
                with urllib.request.urlopen(url, timeout=5) as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertEqual(resp.headers.get("Content-Type"), "application/epub+zip")
                    disp = resp.headers.get("Content-Disposition") or ""
                    self.assertIn(".epub", disp)
                    body = resp.read()
                self._assert_valid_epub_archive(body)
            finally:
                httpd.shutdown()
                httpd.server_close()
        finally:
            server.Handler.app = old_app
            if old_env is None:
                os.environ.pop("EASYREAD_LIBRARY", None)
            else:
                os.environ["EASYREAD_LIBRARY"] = old_env

    def test_cover_image_and_pagination_layout(self):
        out = build_epub(self.ws)
        files = self._assert_valid_epub_archive(out.read_bytes())

        self.assertIn("OEBPS/cover.png", files)
        self.assertTrue(files["OEBPS/cover.png"].startswith(b"\x89PNG\r\n\x1a\n"))
        import io
        from PIL import Image

        with Image.open(io.BytesIO(files["OEBPS/cover.png"])) as cover_img:
            logo_crop = cover_img.crop((92, 58, 164, 130))
            min_luma = min(sum(px[:3]) for px in logo_crop.getdata())
            self.assertLess(min_luma, 120)
            # 確認中上滿版領域橫幅色塊存在且屬於 8 組低飽和出版級配色
            band_px = cover_img.getpixel((1100, 220))
            self.assertIn(band_px, {
                (38, 65, 86), (47, 84, 71), (158, 110, 46), (148, 72, 59),
                (45, 93, 99), (91, 68, 90), (106, 82, 67), (73, 84, 94),
            })

        self.assertIn("OEBPS/cover.xhtml", files)
        cover_xhtml = files["OEBPS/cover.xhtml"].decode("utf-8")
        self.assertIn('src="cover.png"', cover_xhtml)

        opf = files["OEBPS/content.opf"].decode("utf-8")
        self.assertIn('<meta name="cover" content="cover-image"/>', opf)
        self.assertIn('id="cover-image" href="cover.png" media-type="image/png" properties="cover-image"', opf)
        self.assertIn('<itemref idref="cover" linear="yes"/>', opf)
        self.assertIn('id="mso-js" href="mso.js" media-type="application/javascript"', opf)

        css = files["OEBPS/style.css"].decode("utf-8")
        self.assertIn(".bilingual-pair.keep-together", css)
        self.assertIn("break-inside: avoid", css)
        self.assertIn("#mso-zh:checked", css)
        self.assertIn("#mso-en:checked", css)
        self.assertIn("prefers-color-scheme: dark", css)
        self.assertIn("invert(0.92)", css)
        self.assertIn('data-epub-theme="dark"', css)
        self.assertIn("background-image: linear-gradient", css)
        self.assertIn("border-bottom: 2px solid", css)
        self.assertNotIn("background-color: white;", css)

        mso_js = files["OEBPS/mso.js"].decode("utf-8")
        self.assertIn("data-epub-theme", mso_js)
        self.assertIn("backgroundColor", mso_js)

        ch0 = files["OEBPS/ch-00.xhtml"].decode("utf-8")
        self.assertIn("bilingual-pair", ch0)
        self.assertIn('class="lang-mso"', ch0)


if __name__ == "__main__":
    unittest.main()
