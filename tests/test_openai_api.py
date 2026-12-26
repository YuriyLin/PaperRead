"""OpenAI 相容介面的兩種格式（chat / responses）、去掉 temperature 重試、模型列表。  python -m unittest tests.test_openai_api"""
import json
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

from easyread import config, engines, openai_api, presets, settings_api

SEEN = []
AUTH = []


class FakeAPI(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, code, obj, ctype="application/json"):
        data = obj if isinstance(obj, bytes) else json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.headers.get("User-Agent", "").startswith("Python-urllib"):  # 像 Cloudflare 那樣攔預設 UA（#10）
            return self._send(403, b"error code: 1010", "text/plain")
        if self.path.startswith("/locked/"):
            return self._send(401, {"error": {"message": "Incorrect \"key\"", "type": "invalid_request_error"}})
        self._send(200, {"object": "list", "data": [{"id": "b-model"}, {"id": "a-model"}]})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        SEEN.append((self.path, body))
        AUTH.append(self.headers.get("Authorization"))
        if not self.headers.get("x-opencode-session"):  # 像 OpenCode Go 那樣要求會話 ID（#10）
            return self._send(400, {"type": "error", "error": {"type": "MissingSessionID"}})
        if body.get("model") == "slow":
            import time
            time.sleep(3)
        if body.get("model") == "fixed-temp" and "temperature" in body:
            return self._send(400, {"error": {"message": "invalid temperature: only 1 is allowed for this model"}})
        if self.path.endswith("/responses"):
            if body.get("stream"):
                evs = [{"type": "response.created"}, {"type": "response.output_text.delta", "delta": "你"},
                       {"type": "response.output_text.delta", "delta": "好"}, {"type": "response.completed"}]
                return self._send(200, b"".join(b"event: x\ndata: " + json.dumps(e).encode() + b"\n\n" for e in evs), "text/event-stream")
            return self._send(200, {"object": "response", "status": "completed", "output": [
                {"type": "reasoning", "content": [{"type": "reasoning_text", "text": "想一想"}]},
                {"type": "message", "content": [{"type": "output_text", "text": '{"ok": true}'}]}]})
        return self._send(200, {"choices": [{"message": {"content": "chat-ok"}, "finish_reason": "stop"}]})


class OpenAIApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), FakeAPI)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.srv.server_address[1]}/v1"

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()

    def setUp(self):
        SEEN.clear()

    def test_responses_complete(self):
        out = openai_api.complete({"base_url": self.base, "model": "m", "api": "responses"}, "問題", [])
        self.assertEqual(out, '{"ok": true}')                 # 只要 message，不要推理過程
        path, body = SEEN[0]
        self.assertEqual(path, "/v1/responses")
        self.assertNotIn("temperature", body)
        self.assertEqual(body["input"][0]["content"][0], {"type": "input_text", "text": "問題"})

    def test_responses_stream(self):
        o = {"base_url": self.base, "model": "m", "api": "responses"}
        self.assertEqual("".join(openai_api.stream(o, "問題", threading.Event())), "你好")

    def test_cancel_does_not_wait_for_response(self):
        import time
        from easyread.engines import Cancelled
        cancel = threading.Event()
        self.assertEqual(openai_api.complete({"base_url": self.base, "model": "m"}, "q", [], cancel), "chat-ok")
        threading.Timer(0.2, cancel.set).start()
        start = time.monotonic()
        with self.assertRaises(Cancelled):
            openai_api.complete({"base_url": self.base, "model": "slow"}, "q", [], cancel)
        self.assertLess(time.monotonic() - start, 1.5)  # 介面 3 秒才回，點了取消不用等它

    def test_chat_drops_temperature_when_rejected(self):
        self.assertEqual(openai_api.complete({"base_url": self.base, "model": "fixed-temp"}, "q", []), "chat-ok")
        self.assertEqual([("temperature" in b) for _, b in SEEN], [True, False])

    def test_models(self):
        self.assertEqual(openai_api.models({"base_url": self.base + "/"}), ["a-model", "b-model"])

    def test_anthropic_model_list_asks_for_every_model(self):
        with mock.patch.object(openai_api.http, "urlopen", side_effect=OSError("offline")) as opened:
            for base in ("https://api.anthropic.com/v1", "https://api.openai.com/v1"):
                with self.assertRaises(engines.EngineError):
                    openai_api.models({"base_url": base, "api_key": "k"})
        self.assertEqual([c.args[0].full_url for c in opened.call_args_list],
                         ["https://api.anthropic.com/v1/models?limit=1000", "https://api.openai.com/v1/models"])

    def test_model_list_errors_are_readable(self):
        locked = self.base.replace("/v1", "/locked")
        with self.assertRaises(engines.EngineError) as no_key:
            openai_api.models({"base_url": locked})
        self.assertIn("API Key", str(no_key.exception))
        self.assertNotIn("401", str(no_key.exception))
        with self.assertRaises(engines.EngineError) as bad_key:
            openai_api.models({"base_url": locked, "api_key": "wrong"})
        self.assertIn('Incorrect "key"', str(bad_key.exception))
        self.assertNotIn("{", str(bad_key.exception))
        with self.assertRaises(engines.EngineError):  # used to crash with UnicodeEncodeError
            openai_api.models({"base_url": self.base, "api_key": "ｓｋ－全形"})
        self.assertEqual(openai_api._message('{"error":{"message":"cut off he'), "cut off he")
        self.assertEqual(openai_api._message("error code: 1010"), "error code: 1010")

    def test_settings_use_the_saved_key_and_ask_for_a_missing_one(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(config, "CONFIG_PATH", Path(tmp) / "config.json"):
            for name in ("openai", "anthropic", "qwen", "gemini"):
                with mock.patch.object(openai_api.http, "urlopen") as opened:
                    listed = settings_api.list_models({"preset": name, "base_url": self.base, "api_key": ""})
                    tested = settings_api.test_engine({"engine": "openai", "openai": {"preset": name, "base_url": self.base, "model": "m", "api_key": "••••"}})
                opened.assert_not_called()
                for res in (listed, tested):
                    self.assertFalse(res["ok"])
                    self.assertIn("API Key", res["message"])
            self.assertTrue(settings_api.list_models({"preset": "openrouter", "base_url": self.base})["ok"])
            self.assertTrue(settings_api.list_models({"preset": "", "base_url": self.base})["ok"])

            config.save({"openai": {"keys": {"gemini": "saved-key"}}})
            AUTH.clear()
            settings_api.test_engine({"engine": "openai", "openai": {"preset": "gemini", "base_url": self.base, "api": "chat", "model": "m", "api_key": "••••"}})
            self.assertEqual(AUTH, ["Bearer saved-key"])

    def test_qwen_choice_is_international_and_the_china_one_still_resolves(self):
        by_id = {p["id"]: p for p in presets.PRESETS}
        self.assertIn("qwen", presets.api_choices())
        self.assertNotIn("dashscope", presets.api_choices())
        self.assertIn("dashscope-intl.", by_id["qwen"]["base_url"])
        self.assertIn("dashscope.aliyuncs.com", by_id["dashscope"]["base_url"])
        for p in presets.PRESETS:
            if p["models"]:
                self.assertIn(p["model"], [m["id"] for m in p["models"]], p["id"])

    def test_ollama_disables_default_thinking_but_respects_explicit_choice(self):
        default = openai_api._body({"preset": "ollama", "model": "qwen3.5-4b:latest"}, "q", [], True, 0.4)
        self.assertEqual(default["reasoning_effort"], "none")
        enabled = openai_api._body({"preset": "ollama", "model": "qwen3.5-4b:latest", "reasoning_effort": "high"}, "q", [], True, 0.4)
        self.assertEqual(enabled["reasoning_effort"], "high")
        other = openai_api._body({"preset": "openai", "model": "gpt"}, "q", [], True, 0.4)
        self.assertNotIn("reasoning_effort", other)

    def test_json_mode_is_enabled_only_for_ollama_chat_completions(self):
        ollama = openai_api._body({"preset": "ollama", "model": "local"}, "q", [], False, 0.2, True)
        self.assertEqual(ollama["response_format"], {"type": "json_object"})
        other = openai_api._body({"preset": "openai", "model": "gpt"}, "q", [], False, 0.2, True)
        self.assertNotIn("response_format", other)

    def test_max_output_tokens_maps_to_appropriate_key(self):
        o1 = openai_api._body({"model": "o1-preview", "max_output_tokens": 4096}, "q", [], False, None)
        self.assertEqual(o1.get("max_completion_tokens"), 4096)
        gpt4 = openai_api._body({"model": "gpt-4", "max_output_tokens": 2048}, "q", [], False, 0.2)
        self.assertEqual(gpt4.get("max_tokens"), 2048)
        resp = openai_api._body({"model": "gpt-4o", "max_output_tokens": 1024, "api": "responses"}, "q", [], False, None)
        self.assertEqual(resp.get("max_output_tokens"), 1024)

    def test_truncated_error_preserves_code(self):
        err = openai_api._truncated()
        self.assertEqual(getattr(err, "code", ""), "OUTPUT_TRUNCATED")


if __name__ == "__main__":
    unittest.main()
