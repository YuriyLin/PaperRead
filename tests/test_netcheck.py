import http.server
import socket
import threading
import unittest
import ssl
import urllib.error
from unittest.mock import patch

from easyread import netcheck


def _api(url):
    return {"engine": "openai", "openai": {"base_url": url}}


class NetcheckTest(unittest.TestCase):
    def setUp(self):
        netcheck._ok.clear()

    def test_reachable_when_any_http_response(self):
        srv = http.server.HTTPServer(("127.0.0.1", 0), http.server.BaseHTTPRequestHandler)  # 什麼都 501
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            self.assertIsNone(netcheck.problem(_api(f"http://127.0.0.1:{srv.server_port}/v1")))
        finally:
            srv.shutdown()

    def test_unreachable_local_says_open_it(self):
        s = socket.socket()
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
        s.close()
        msg = netcheck.problem(_api(f"http://127.0.0.1:{port}/v1"), timeout=2)
        self.assertIn("請先確認服務已啟動", msg)
        self.assertTrue(netcheck.offline(msg))

    def test_target_names_the_service(self):
        t = netcheck.target({"engine": "openai", "openai": {"preset": "gemini", "base_url": "https://x.example/v1"}})
        self.assertEqual(t, {"name": "Google Gemini", "url": "https://x.example/v1"})
        self.assertEqual(netcheck.target(_api("https://api.deepseek.com"))["name"], "DeepSeek")

    def test_explain_adds_hint_only_for_network_errors(self):
        cfg = {"engine": "codex"}
        message = netcheck.explain(cfg, "stream disconnected before completion")
        self.assertIn("無法連線至 OpenAI（Codex）", message)
        self.assertNotIn("VPN", message)
        self.assertIn("不支援你目前所在的地區", netcheck.explain(cfg, "unsupported_country_region_territory"))
        self.assertEqual(netcheck.explain(cfg, "模型輸出裡沒有 JSON"), "模型輸出裡沒有 JSON")

    def test_certificate_failure_is_not_reported_as_a_region_problem(self):
        err = urllib.error.URLError(ssl.SSLCertVerificationError("CERTIFICATE_VERIFY_FAILED"))
        with patch("easyread.netcheck.http.urlopen", side_effect=err) as request:
            message = netcheck.problem({"engine": "codex"})
        self.assertIn("憑證驗證失敗", message)
        self.assertNotIn("所在地區", message)
        self.assertTrue(netcheck.offline(message))
        self.assertEqual(request.call_count, 1)

    def test_cannot_continue_matches_model_config_and_http_errors(self):
        for msg in (
            "model_not_found: bad model",
            "invalid_request_error: unsupported parameter",
            "This model is not supported",
            "API returned 403",
            "API returned 404",
            "API 回應錯誤（HTTP 403）：denied",
            "余额不足",
        ):
            with self.subTest(msg=msg):
                self.assertTrue(netcheck.cannot_continue(msg))
        self.assertFalse(netcheck.cannot_continue("模型沒有產生任何譯文。"))


if __name__ == "__main__":
    unittest.main()
