"""OpenAI 相容 API：兩種格式都支援。

- chat：POST {base}/chat/completions，幾乎所有服務商都支援（OpenAI、DeepSeek、Ollama……）。
- responses：POST {base}/responses，OpenAI 新版 API；DeepSeek 等也已支援。中繼服務只開了這個時選它。

另外 models() 讀 {base}/models，給設定頁「載入可用模型」用。
"""
from __future__ import annotations

import base64
import json
import math
import mimetypes
import re
import threading
import time
import urllib.error
import urllib.request
import uuid
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Iterator
from urllib.parse import urlparse

from . import __version__, api_diagnostics, http, usage
from .engines import Cancelled, EngineError, OutputLimitReached, QuotaExhausted
from .i18n import tr

def api_kinds() -> list[tuple[str, str]]:
    return [("chat", tr("Chat Completions（通用）")), ("responses", tr("Responses（OpenAI 新版 API）"))]


def _hint(code: int) -> str:
    return {401: tr("（API Key 錯誤或已過期）"), 402: tr("（API 餘額不足）"), 403: tr("（目前的 API Key 無權使用此模型）"),
            404: tr("（請確認 API 位址、模型名稱與 API 格式）"), 429: tr("（服務暫時限制呼叫頻率，請稍後重試或改用其他模型）")}.get(code, "")


_SESSION = f"easyread-{uuid.uuid4()}"  # 每次啟動一個，整個行程內不變


def kind(o: dict) -> str:
    return "responses" if o.get("api") == "responses" else "chat"


def _base(o: dict) -> str:
    base = (o.get("base_url") or "").strip().rstrip("/")
    if not base or not o.get("model"):
        raise EngineError(tr("尚未填寫 API 位址或模型（設定 → 模型）"))
    return base


def _headers(o: dict, stream: bool = False) -> dict:
    # 要帶 User-Agent：Python 預設的 "Python-urllib/x" 會被 Cloudflare 後面的介面（比如 OpenCode）直接攔掉，報 403 error code: 1010
    # x-opencode-session：OpenCode Go 要求帶一個穩定的會話 ID，不帶報 400 MissingSessionID；別的服務商會忽略這個頭
    h = {"Content-Type": "application/json", "User-Agent": f"PaperRead/{__version__}", "x-opencode-session": _SESSION}
    if stream:
        h["Accept"] = "text/event-stream"
    if o.get("api_key"):
        if not str(o["api_key"]).isascii():  # HTTP 頭只能放 ASCII：貼到全形字或說明文字時講清楚，不要當掉
            raise EngineError(tr("API Key 含有中文或全形字元，請重新貼上"))
        h["Authorization"] = "Bearer " + o["api_key"]
    return h


def _body(o: dict, prompt: str, images: list[Path], stream: bool, temperature: float | None,
          json_mode: bool = False) -> dict:
    urls = ["data:" + (mimetypes.guess_type(str(p))[0] or "image/png") + ";base64," + base64.b64encode(p.read_bytes()).decode() for p in images] if o.get("vision") else []
    if kind(o) == "responses":
        content = [{"type": "input_text", "text": prompt}] + [{"type": "input_image", "image_url": u} for u in urls]
        body = {"model": o["model"], "input": [{"role": "user", "content": content}], "store": False}
    else:
        content = [{"type": "text", "text": prompt}] + [{"type": "image_url", "image_url": {"url": u}} for u in urls] if urls else prompt
        body = {"model": o["model"], "messages": [{"role": "user", "content": content}]}
    if json_mode and o.get("preset") == "ollama" and kind(o) == "chat":
        body["response_format"] = {"type": "json_object"}
    # Ollama thinking models default to thinking on (including Qwen3.5). PaperRead
    # intentionally hides <think> blocks, which otherwise leaves the reader waiting
    # with no visible output. Ollama maps reasoning_effort="none" to think=false.
    effort = o.get("reasoning_effort") or ("none" if kind(o) == "chat" and o.get("preset") == "ollama" else "")
    if effort:
        if kind(o) == "responses":
            body["reasoning"] = {"effort": effort}
        else:
            body["reasoning_effort"] = effort
    if o.get("service_tier"):
        body["service_tier"] = o["service_tier"]
    if o.get("max_output_tokens"):
        limit_key = "max_output_tokens" if kind(o) == "responses" else "max_completion_tokens" if re.match(r"^(?:gpt-[5-9]|o[1-9])", str(o.get("model", ""))) else "max_tokens"
        body[limit_key] = int(o["max_output_tokens"])
    if temperature is not None and not o.get("reasoning_effort"):
        body["temperature"] = temperature
    if stream:
        body["stream"] = True
        if kind(o) == "chat":
            body["stream_options"] = {"include_usage": True}  # 最後一塊帶上 token 用量；不支援這個參數的 API會去掉再發
    return body


def _open(o: dict, body: dict, stream: bool):
    """發請求。有的模型（推理模型、Kimi K2 系列）不讓改 temperature、有的介面不認 stream_options，報 400 時去掉再發。"""
    path = "/responses" if kind(o) == "responses" else "/chat/completions"
    for _ in range(3):
        req = urllib.request.Request(_base(o) + path, data=json.dumps(body).encode(), headers=_headers(o, stream))
        try:
            return api_diagnostics.capture(http.urlopen(req, timeout=int(o.get("timeout") or 600)), o)
        except urllib.error.HTTPError as e:
            body_text = e.read(8000).decode("utf-8", "replace")  # Gemini names the exhausted quota and the wait near the end
            e.close()
            api_diagnostics.http_error(e, o, body_text)
            detail = body_text[:300]
            drop = next((k for k in ("temperature", "stream_options") if k in detail and k in body), None)
            if e.code == 400 and drop:
                body = {k: v for k, v in body.items() if k != drop}
                continue
            e.detail, e.body_text = detail, body_text
            raise


_DAILY_QUOTA = re.compile(r"per[ _-]?day\b|\bdaily[ _-](?:\w+[ _-]){0,2}(?:limit|quota)", re.I)


def _daily_quota(e: urllib.error.HTTPError) -> bool:
    """A 429 for a daily quota, not a per-minute limit. Gemini lists the exceeded ones as quotaId (…PerDayPerProject…)."""
    if e.code != 429:
        return False
    text = getattr(e, "body_text", "")
    ids = re.findall(r'"quotaId"\s*:\s*"([^"]+)"', text)
    return any("PerDay" in i for i in ids) if ids else bool(_DAILY_QUOTA.search(_message(text)))


def _retry_wait(e: urllib.error.HTTPError, default: float) -> float:
    """Seconds to wait: the Retry-After header, else Gemini's "retryDelay": "37s" in the body."""
    m = re.search(r'"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"', getattr(e, "body_text", ""))
    return _retry_after(e.headers.get("Retry-After"), float(m.group(1)) + 1 if m else default)


def _message(detail: str) -> str:
    """錯誤回應多半是 JSON：只留給人看的 message。detail 可能被截斷，所以不能直接解析整段。"""
    m = re.search(r'"message"\s*:\s*"((?:[^"\\]|\\.)+)', detail)
    if not m:
        return detail
    try:
        return json.loads('"' + m.group(1) + '"', strict=False).strip() or detail
    except ValueError:
        return m.group(1).strip()


def _http_error(e: urllib.error.HTTPError) -> EngineError:
    if _daily_quota(e):
        return QuotaExhausted(tr("今天的 API 額度用完了，請換一個模型，或等額度重設後再繼續。服務商回覆：{detail}", detail=_message(getattr(e, "detail", ""))))
    return EngineError(tr("API 回應錯誤（HTTP {code}）{hint}：{detail}", code=e.code, hint=_hint(e.code), detail=_message(getattr(e, "detail", ""))))


# ---------- 一次拿到整段（翻譯用） ----------
def complete(o: dict, prompt: str, images: list[Path], cancel=None, meter=None, json_mode: bool = False) -> str:
    body = _body(o, prompt, images, False, 0.2 if kind(o) == "chat" and o.get("preset") != "ollama" else None, json_mode)
    res = None
    attempts = max(1, min(4, int(o.get("request_attempts", 4))))
    for attempt in range(attempts):  # 限流、服務端錯誤、網路抖動：等一會兒再試
        if cancel is not None and cancel.is_set():
            raise Cancelled()
        try:
            res = _fetch(o, body, cancel)
            break
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504) and attempt < attempts - 1 and not _daily_quota(e):
                _sleep(_retry_wait(e, 5 * 2 ** attempt), cancel)
                continue
            raise _http_error(e)
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
            if attempt < min(2, attempts - 1):
                _sleep(5, cancel)
                continue
            raise EngineError(tr("無法連線到 API：{err}", err=e))
    if meter is not None and isinstance(res, dict):
        meter.add(**usage.from_openai(res), actual_model=res.get("model"))
    return _responses_text(res) if kind(o) == "responses" else _chat_text(res)


def _fetch(o: dict, body: dict, cancel) -> dict:
    """發請求、讀完整個回答。請求放線上程裡，點取消就不再等它（這次呼叫的回答丟掉），不然要等介面返回，常常一兩分鐘。"""
    if cancel is None:
        with _open(o, body, False) as r:
            return json.loads(r.read())
    box: dict = {}

    def run():
        try:
            with _open(o, body, False) as r:
                box["res"] = json.loads(r.read())
        except BaseException as e:  # 原樣交回主執行緒，限流重試、連不上這些分支照舊
            box["err"] = e
    t = threading.Thread(target=run, daemon=True)
    t.start()
    while t.is_alive():
        t.join(0.3)
        if cancel.is_set() and t.is_alive():
            raise Cancelled()
    if "err" in box:
        raise box["err"]
    return box["res"]


def _chat_text(res) -> str:
    try:
        choice = res["choices"][0]
        text = choice["message"]["content"] or ""
    except (KeyError, IndexError, TypeError):
        raise EngineError(tr("API 回應格式不正確：{res}", res=str(res)[:300]))
    _check_finish(choice.get("finish_reason"))
    return text


def _responses_text(res) -> str:
    if not isinstance(res, dict):
        raise EngineError(tr("API 回應格式不正確：{res}", res=str(res)[:300]))
    _check_response_status(res)
    if "output" not in res:
        raise EngineError(tr("API 回應格式不正確：{res}", res=str(res)[:300]))
    return "".join(c.get("text") or "" for item in res["output"] if item.get("type") == "message"
                   for c in item.get("content") or [] if c.get("type") == "output_text")


def _truncated() -> EngineError:
    err = OutputLimitReached(tr("模型輸出被截斷了。請提高服務商的單次輸出上限，或改用支援更長輸出的模型。"))
    err.code = "OUTPUT_TRUNCATED"
    return err


def _check_finish(reason) -> None:
    if reason == "length":
        raise _truncated()
    if reason == "content_filter":
        raise EngineError(tr("模型輸出被服務商的內容過濾器中斷了。"))


def _check_response_status(res: dict) -> None:
    if res.get("status") == "incomplete":
        reason = (res.get("incomplete_details") or {}).get("reason")
        if reason == "max_output_tokens":
            raise _truncated()
        raise EngineError(tr("模型尚未完成回答：{reason}", reason=reason or tr("API 未提供錯誤原因。")))
    if res.get("status") == "failed":
        raise EngineError(tr("API 回報錯誤：{err}", err=res.get("error")))


def _retry_after(value: str | None, default: float) -> float:
    """Retry-After 可以是秒數或 HTTP 日期；不合法時使用正常退避。"""
    if not value:
        return default
    try:
        seconds = float(value)
    except ValueError:
        try:
            seconds = parsedate_to_datetime(value).timestamp() - time.time()
        except (ValueError, TypeError, OverflowError):
            return default
    return max(0, seconds) if math.isfinite(seconds) else default


def _sleep(seconds: float, cancel) -> None:
    end = time.time() + min(seconds, 90)
    while time.time() < end:
        if cancel is not None and cancel.is_set():
            raise Cancelled()
        time.sleep(0.5)


# ---------- 逐字輸出（問 AI 用） ----------
def stream(o: dict, text: str, cancel, meter=None, images: list[Path] | None = None) -> Iterator[str]:
    if cancel.is_set():
        raise Cancelled()
    body = _body(o, text, images or [], True, None if kind(o) == "responses" else 0.4)
    try:
        r = _open(o, body, True)
    except urllib.error.HTTPError as e:
        raise _http_error(e)
    except Exception as e:  # noqa: BLE001
        raise EngineError(tr("無法連線到 API：{err}", err=e))
    with r:
        if cancel.is_set():
            raise Cancelled()
        pieces = _responses_pieces(r, cancel, meter) if kind(o) == "responses" else _chat_pieces(r, cancel, meter)
        yield from _strip_think(pieces)


_DONE, _EMPTY, _PARTIAL = object(), object(), object()


def _payload(data: list[str]):
    """一條事件的 data 行合起來：[DONE]、空事件、還沒收完整的 JSON 分別給標記，否則給解析結果。"""
    payload = "\n".join(data).strip()
    if payload == "[DONE]":
        return _DONE
    if not payload:
        return _EMPTY
    try:
        return json.loads(payload)
    except json.JSONDecodeError:
        return _PARTIAL


def _events(r, cancel) -> Iterator[dict | None]:
    """按空行分隔 SSE 事件，同一事件的多個 data 行要合起來解析；[DONE] 給 None。
    有的中繼 API事件之間只隔一個換行，或者最後一條後面沒有空行就斷開：
    已攢下的 data 本身就是完整 JSON 時，碰到下一行 data 或連線結束也照樣交出去。"""
    data = []
    for raw in r:
        if cancel.is_set():
            raise Cancelled()
        line = raw.decode("utf-8", "replace").rstrip("\r\n")
        is_data = line.startswith("data:") or line == "data"
        if data and (not line or is_data):
            ev = _payload(data)
            if not (ev is _PARTIAL and is_data):  # 還不完整又來了 data 行：一條事件拆成了多行，接著攢
                data.clear()
                if ev is _DONE:
                    api_diagnostics.observe(r, None)
                    yield None
                    return
                if ev is not _EMPTY:
                    item = _check_event(ev)
                    api_diagnostics.observe(r, item)
                    yield item
        if is_data:
            data.append(line.partition(":")[2].removeprefix(" "))
    if data:
        ev = _payload(data)
        if ev is _DONE:
            api_diagnostics.observe(r, None)
            yield None
        elif ev is not _EMPTY:
            item = _check_event(ev)
            api_diagnostics.observe(r, item)
            yield item


def _check_event(ev) -> dict:
    if ev is _PARTIAL:
        raise EngineError(tr("API 串流資料不是有效 JSON。"))
    if not isinstance(ev, dict):
        raise EngineError(tr("API 串流資料格式不正確。"))
    return ev


def _chat_pieces(r, cancel, meter=None) -> Iterator[str]:
    finished = False
    for ev in _events(r, cancel):
        if ev is None:
            return
        if ev.get("error"):
            raise EngineError(tr("API 回報錯誤：{err}", err=ev["error"]))
        if ev.get("usage") and meter is not None:
            meter.add(**usage.from_openai(ev))
        choice = (ev.get("choices") or [{}])[0]
        _check_finish(choice.get("finish_reason"))
        finished = finished or bool(choice.get("finish_reason"))
        yield (choice.get("delta") or {}).get("content") or ""
    if not finished:
        raise EngineError(tr("API 連線中斷，回答尚未完成，請重試。"))


def _responses_pieces(r, cancel, meter=None) -> Iterator[str]:
    for ev in _events(r, cancel):
        t = (ev or {}).get("type", "")
        if ev is None:
            return
        if t in ("response.completed", "response.incomplete", "response.failed"):
            res = ev.get("response") or {}
            _check_response_status({**res, "status": res.get("status") or t.split(".")[1]})
            if meter is not None:
                meter.add(**usage.from_openai(res))
            return
        if t == "response.output_text.delta":
            yield ev.get("delta") or ""
        elif t == "error":
            err = (ev.get("response") or {}).get("error") or ev.get("error") or ev.get("message")
            raise EngineError(tr("API 回報錯誤：{err}", err=err))
    raise EngineError(tr("API 連線中斷，回答尚未完成，請重試。"))


def _strip_think(pieces: Iterator[str]) -> Iterator[str]:
    """推理模型把思考過程包在 <think> 裡，讀者不需要看。"""
    thinking = False
    pending = ""
    for piece in pieces:
        pending += piece
        while pending:
            tag = "</think>" if thinking else "<think>"
            index = pending.find(tag)
            if index >= 0:
                if not thinking and index:
                    yield pending[:index]
                pending = pending[index + len(tag):]
                thinking = not thinking
                continue
            # 留下可能是下一個標籤開頭的字尾，下一片到來後再判斷。
            keep = next((n for n in range(len(tag) - 1, 0, -1) if pending.endswith(tag[:n])), 0)
            visible = pending[:-keep] if keep else pending
            if not thinking and visible:
                yield visible
            pending = pending[-keep:] if keep else ""
            break
    if pending and not thinking:
        yield pending


# ---------- 模型清單 ----------
def models(o: dict) -> list[str]:
    """GET {base}/models，返回模型名（排好序）。"""
    base = (o.get("base_url") or "").strip().rstrip("/")
    if not base:
        raise EngineError(tr("請先填寫 API 位址"))
    path = "/models?limit=1000" if urlparse(base).hostname == "api.anthropic.com" else "/models"  # Anthropic 預設一頁只給 20 個
    req = urllib.request.Request(base + path, headers=_headers(o))
    try:
        with http.urlopen(req, timeout=20) as r:
            res = json.loads(r.read())
    except urllib.error.HTTPError as e:
        e.detail = e.read(300).decode("utf-8", "replace")
        e.close()
        if e.code in (401, 403) and not o.get("api_key"):
            raise EngineError(tr("這個服務需要 API Key，請先填寫"))
        raise _http_error(e)
    except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
        raise EngineError(tr("無法連線到 API：{err}", err=e))
    except json.JSONDecodeError:
        raise EngineError(tr("這個位址不提供模型清單，請自行輸入模型名稱"))
    items = res.get("data") if isinstance(res, dict) else res
    if not isinstance(items, list):  # Gemini 的舊格式是 {"models": [...]}
        items = (res or {}).get("models") or []
    ids = [str(m.get("id") or m.get("name") or "").removeprefix("models/") if isinstance(m, dict) else str(m) for m in items]
    return sorted({i for i in ids if i})
