import unittest

from easyread.traditional import convert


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
