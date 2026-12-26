"""Significance stars and \text formulas outside the reading page.  python -m unittest tests.test_significance"""
import json
import shutil
import unittest
from pathlib import Path

from easyread import build, checks, epub, epub_math, significance

CASES = json.loads((Path(__file__).parent / "fixtures" / "significance_stars.json").read_text(encoding="utf-8"))


class SignificanceTest(unittest.TestCase):
    def test_same_cases_as_the_reading_page(self):
        for text, expected in CASES:
            with self.subTest(text=text):
                self.assertEqual(significance.mask(text, lambda stars: f"⟦{stars}⟧"), expected)

    def test_exported_page(self):
        self.assertEqual(build._inline_md("0.25*** 與 0.31***"),
                         '0.25<sup class="sig">***</sup> 與 0.31<sup class="sig">***</sup>')
        self.assertEqual(build._inline_md("*p < .05, **重點**"), '<sup class="sig">*</sup>p &lt; .05, <strong>重點</strong>')
        self.assertIn('</code><sup class="sig">**</sup>', build._inline_md("$0.25$** 且 $0.3$**"))

    def test_epub(self):
        book = epub._EpubBuilder.__new__(epub._EpubBuilder)  # plain text needs none of its state
        self.assertEqual(book._inline_md("0.25*** 與 0.31***", "p.xhtml"), "0.25<sup>***</sup> 與 0.31<sup>***</sup>")


class TextFormulaTest(unittest.TestCase):
    def test_epub_does_not_print_underscores(self):
        self.assertEqual(epub_math._fix_tex(r"0.5\text{ M H_2SO_4}"), r"0.5\mathrm{\ M\ H_2SO_4}")
        self.assertEqual(epub_math._fix_tex(r"\text{ A mg_{Pt}}^{-1}"), r"\mathrm{\ A\ mg_{Pt}^{-1}}")
        self.assertEqual(epub_math._fix_tex(r"x\text{ if }y"), r"x\text{ if }y")

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_check_and_export_accept_what_the_page_can_draw(self):
        tex = r"0.5\text{ M H_2SO_4}"
        self.assertEqual(checks.tex_problems([["p1", tex, False]]), [])
        self.assertEqual(len(checks.tex_problems([["p1", r"\frac{a", False]])), 1)
        self.assertNotIn("katex-error", build._render_math_batch([{"key": "a", "tex": tex, "display": False}])["a"])


if __name__ == "__main__":
    unittest.main()
