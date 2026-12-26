"""翻譯 / 回答用的模型後端。

- claude：本機的 Claude Code 無頭模式（claude -p），用你已有的登入，不需要 Key；能自己讀原頁圖核對公式和表格。
- codex：本機的 Codex CLI（codex exec），同樣用已有登入，原頁圖作為附件發過去。
- openai：任何 OpenAI 相容 API（OpenAI、Gemini、DeepSeek、Ollama……），在設定裡填位址、模型和 Key；
  Chat Completions 和 Responses 兩種格式都行（見 openai_api.py）。
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
from pathlib import Path

from .i18n import tr
from . import codex_lean, netcheck, usage
from .log import log




class EngineError(RuntimeError):
    pass


class OutputLimitReached(EngineError):
    """The provider explicitly reported an output token limit."""
    code = "OUTPUT_TRUNCATED"


class QuotaExhausted(EngineError):
    """The provider's daily quota is used up: retrying or sending more pages today cannot succeed."""
    code = "QUOTA_EXHAUSTED"


class Cancelled(RuntimeError):
    pass


ENGINE_NAMES = {"claude": "Claude Code", "codex": "Codex CLI", "antigravity": "Antigravity CLI", "openai": "API", "none": "不翻譯"}  # i18n-ok 顯示時用 engine_name()


def engine_name(engine: str | None) -> str:
    return tr("不翻譯") if engine == "none" else ENGINE_NAMES.get(engine, engine or "")


def run(cfg: dict, prompt: str, cwd: Path, images: list[Path] | None = None, cancel: threading.Event | None = None,
        meter: usage.Meter | None = None, json_mode: bool = False) -> str:
    """meter：傳了就把這次呼叫的 token 用量記進去（整篇翻譯時用）。"""
    bad = netcheck.problem(cfg)
    if bad:
        raise EngineError(bad)
    try:
        return _run(cfg, prompt, cwd, images, cancel, meter, json_mode)
    except OutputLimitReached:
        raise
    except EngineError as e:
        err = EngineError(netcheck.explain(cfg, str(e)))
        err.code = getattr(e, "code", "")
        raise err from None


def _run(cfg: dict, prompt: str, cwd: Path, images: list[Path] | None, cancel: threading.Event | None, meter,
         json_mode: bool = False) -> str:
    engine = cfg.get("engine")
    if engine == "claude":
        return run_claude(cfg["claude"], prompt, cwd, cancel, meter)
    if engine == "codex":
        return run_codex(cfg["codex"], prompt, cwd, images or [], cancel, meter)
    if engine == "antigravity":
        return run_antigravity(cfg["antigravity"], prompt, cwd, cancel, meter)
    if engine == "openai":
        return run_openai(cfg["openai"], prompt, images or [], cancel, meter, json_mode)
    raise EngineError(tr("尚未設定翻譯模型，請至「設定 → 模型」選擇模型。"))


def image_mode(cfg: dict) -> str:
    """提示詞裡怎麼說原頁圖：claude 自己用 Read 讀；codex 和能看圖的介面作為附件；其餘沒有圖。"""
    engine = cfg.get("engine")
    if engine == "claude":
        return "claude"
    if engine == "codex" or (engine == "openai" and cfg["openai"].get("vision")):
        return "attached"
    return "text"


def who(cfg: dict) -> str:
    engine = cfg.get("engine")
    if engine == "openai":
        return cfg["openai"].get("model") or "API"
    return {"claude": "claude", "codex": "codex", "antigravity": "antigravity"}.get(engine, "")


# ---------- 本機 CLI ----------
_NO_WINDOW = 0x08000000 if hasattr(subprocess, "CREATE_NO_WINDOW") else 0
# stream-json 比 json 多一條 rate_limit_event（訂閱額度用了百分之幾）；-p 下用它必須加 --verbose
_CLAUDE_ARGS = ["--output-format", "stream-json", "--verbose", "--allowedTools", "Read", "--strict-mcp-config",
                "--disable-slash-commands", "--no-session-persistence"]


def claude_path(c: dict) -> str | None:
    return shutil.which(c.get("command") or "claude")


def codex_path(c: dict) -> str | None:
    return shutil.which(c.get("command") or "codex")


def _popen(args: list[str], cwd: Path):
    return subprocess.Popen(args, cwd=str(cwd), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            text=True, encoding="utf-8", errors="replace", creationflags=_NO_WINDOW,
                            env=netcheck.proxy_env())


def run_claude(c: dict, prompt: str, cwd: Path, cancel=None, meter=None) -> str:
    exe = claude_path(c)
    if not exe:
        raise EngineError(tr("找不到 Claude Code 指令：{cmd}。請先安裝並登入 Claude Code。", cmd=c.get("command") or "claude"))
    args = [exe, "-p", *_CLAUDE_ARGS]
    if c.get("model"):
        args += ["--model", c["model"]]
    args += list(c.get("extra_args") or [])
    if c.get("reasoning_effort"):
        args += ["--effort", c["reasoning_effort"]]
    # lean（翻譯時）：只給 Read 一個工具。--allowedTools 只是免確認，別的內建工具的定義照樣每次都發，
    # 實測空呼叫固定上下文從約 3.2 萬 token 降到約 5 千。使用者設定（代理、預設模型、登入）照舊讀。
    lean = CLAUDE_LEAN if c.get("lean") else []
    try:
        out = _communicate(_popen(args + lean, cwd), prompt, int(c.get("timeout") or 1200), cancel)
    except EngineError as e:
        if not lean or not option_unknown(e):
            raise
        log.warning("Claude Code 不認 --tools，照舊呼叫：%s", str(e)[-300:])
        out = _communicate(_popen(args, cwd), prompt, int(c.get("timeout") or 1200), cancel)
    events = _json_lines(out)
    res = next((e for e in reversed(events) if e.get("type") == "result"), None)
    if res is None:
        raise EngineError(tr("Claude Code 輸出不是 JSON：{out}", out=out[:300]))
    if meter is not None:
        meter.add(**usage.from_claude(res, next((e for e in reversed(events) if e.get("type") == "rate_limit_event"), None)))
    if res.get("is_error") or res.get("subtype", "success") != "success":
        msg = str(res.get("result") or res.get("terminal_reason") or res.get("subtype"))
        if "limit" in msg.lower():
            msg += tr("（用量到上限了，等額度恢復後點「重試」，或在設定裡換個引擎）")
        raise EngineError(tr("Claude Code 回報錯誤：{msg}", msg=msg))
    return res.get("result") or ""


def run_codex(c: dict, prompt: str, cwd: Path, images: list[Path], cancel=None, meter=None) -> str:
    """c["lean"]：不拉起使用者 Codex 設定裡的 MCP 服務（翻譯時用，見 codex_lean）。
    這些覆蓋參數讓 Codex 報設定錯誤時，去掉它們照舊再調一次。"""
    exe = codex_path(c)
    if not exe:
        raise EngineError(tr("找不到 Codex 指令：{cmd}。請先安裝並登入 Codex CLI。", cmd=c.get("command") or "codex"))
    lean = codex_lean.args() if c.get("lean") else []
    try:
        text, out = _codex_once(exe, c, prompt, cwd, images, cancel, lean)
    except EngineError as e:  # 設定覆蓋不被認時 codex 直接退出、只寫 stderr
        if not lean or not _CONFIG_ERR.search(str(e)):
            raise
        text, out = "", str(e)
    if not text and lean and _CONFIG_ERR.search(out or ""):
        log.warning("Codex 不認關掉 MCP 的引數，照舊呼叫：%s", (out or "")[-300:])
        text, out = _codex_once(exe, c, prompt, cwd, images, cancel, [])
    events = _json_lines(out)
    if meter is not None:
        for e in events:
            if e.get("type") == "turn.completed":
                meter.add(**usage.from_codex(e))
    if not text:
        errs = [str(e.get("message") or (e.get("error") or {}).get("message") or "") for e in events if e.get("type") in ("error", "turn.failed")]
        raise EngineError(tr("Codex 未提供結果：{msg}", msg=(next((m for m in reversed(errs) if m), "") or (out or "")[-300:])))
    return text


_CONFIG_ERR = re.compile(r"config|mcp_servers|notify|unknown (field|key)|invalid", re.I)
_OPTION_ERR = re.compile(r"unknown option|--tools", re.I)
CLAUDE_LEAN = ["--tools", "Read"]  # 只給 Read 一個工具（見 run_claude）


def option_unknown(err) -> bool:
    """Claude Code 版本太舊、不認 --tools 時的報錯。"""
    return bool(_OPTION_ERR.search(str(err)))


def for_translation(cfg: dict) -> dict:
    """本機 CLI 只帶用得到的東西（見 run_claude、run_codex）：整篇翻譯、問 AI、回答筆記、重譯一段都走這裡。"""
    out = dict(cfg)
    for e in ("claude", "codex", "antigravity"):
        if isinstance(cfg.get(e), dict):
            out[e] = {**cfg[e], "lean": True}
    return out




def antigravity_path(c: dict) -> str | None:
    cmd = c.get("command") or "agy"
    found = shutil.which(cmd)
    if found:
        return found
    if os.name == "nt":
        local_app = Path.home() / "AppData" / "Local" / "agy" / "bin" / "agy.exe"
        if local_app.exists():
            return str(local_app)
    return shutil.which("antigravity")


def run_antigravity(c: dict, prompt: str, cwd: Path, cancel=None, meter=None) -> str:
    exe = antigravity_path(c)
    if not exe:
        raise EngineError(tr("找不到 Antigravity CLI 指令：{cmd}。請先安裝並登入 Antigravity CLI。", cmd=c.get("command") or "agy"))
    args = [exe, "--output-format", "json", "--dangerously-skip-permissions", "--disable-slash-commands"]
    model = (c.get("model") or "").strip()
    effort = (c.get("reasoning_effort") or "").strip()
    if model:
        clean_model = re.sub(r"-(low|medium|high|xhigh|max)$", "", model)
        args += ["--model", clean_model]
    if effort:
        args += ["--effort", effort]
    args += list(c.get("extra_args") or [])
    out = _communicate(_popen(args, cwd), prompt, int(c.get("timeout") or 1200), cancel)
    try:
        res = json.loads(out)
    except json.JSONDecodeError:
        lines = [line.strip() for line in out.splitlines() if line.strip().startswith("{") and line.strip().endswith("}")]
        res = None
        for line in reversed(lines):
            try:
                res = json.loads(line)
                break
            except Exception:
                continue
        if res is None:
            raise EngineError(tr("Antigravity CLI 輸出不是 JSON：{out}", out=out[:300]))
    if meter is not None:
        meter.add(**usage.from_antigravity(res))
    if res.get("status") != "SUCCESS":
        msg = res.get("error") or res.get("response") or res.get("status") or tr("未知錯誤")
        raise EngineError(tr("Antigravity CLI 錯誤：{msg}", msg=msg))
    return res.get("response") or ""

def _codex_once(exe: str, c: dict, prompt: str, cwd: Path, images: list[Path], cancel, extra: list[str]) -> tuple[str, str]:
    fd, last = tempfile.mkstemp(suffix=".txt", prefix="easyread-codex-")
    os.close(fd)
    args = [exe, "exec", "--skip-git-repo-check", "--sandbox", "read-only", "--ephemeral", "--color", "never", "--json", "-o", last]
    if c.get("model"):
        args += ["--model", c["model"]]
    for img in images:
        args += ["-i", str(img)]
    args += list(c.get("extra_args") or [])
    for field, key in (("reasoning_effort", "model_reasoning_effort"), ("service_tier", "service_tier")):
        if c.get(field):
            args += ["-c", key + "=" + json.dumps(c[field])]
    args += extra + ["-"]
    try:
        out = _communicate(_popen(args, cwd), prompt, int(c.get("timeout") or 1200), cancel)
        text = Path(last).read_text(encoding="utf-8", errors="replace").strip()
    finally:
        try:
            Path(last).unlink(missing_ok=True)
        except OSError:
            pass
    return text, out


def _json_lines(out: str) -> list[dict]:
    """CLI 一行一個 JSON 事件；夾雜的非 JSON 行跳過。"""
    events = []
    for line in (out or "").splitlines():
        line = line.strip()
        if line.startswith("{"):
            try:
                events.append(json.loads(line))
            except json.JSONDecodeError:
                pass
    return events


def _communicate(proc, stdin_text: str, timeout: int, cancel) -> str:
    result = {}

    def talk():
        result["out"], result["err"] = proc.communicate(stdin_text)

    t = threading.Thread(target=talk, daemon=True)
    t.start()
    waited = 0.0
    while t.is_alive():
        t.join(0.5)
        waited += 0.5
        if cancel is not None and cancel.is_set():
            proc.kill()
            raise Cancelled()
        if waited > timeout:
            proc.kill()
            raise EngineError(tr("等待超過 {n} 秒仍未收到回應。", n=timeout))
    if proc.returncode not in (0, None) and not result.get("out"):
        raise EngineError((result.get("err") or "")[-500:] or tr("結束代碼 {code}", code=proc.returncode))
    return result.get("out", "")


# ---------- OpenAI 相容 API ----------
def run_openai(c: dict, prompt: str, images: list[Path], cancel=None, meter=None, json_mode: bool = False) -> str:
    from . import openai_api  # 它要用本檔案的 EngineError，放這裡免得迴圈匯入
    return openai_api.complete(c, prompt, images, cancel, meter, json_mode)


# 單反斜槓的常見 TeX 命令（\frac、\beta、\theta、\text、\nabla、\rho 等），
# 因 \f \b \t \n \r 在 JSON 是合法控制轉義，json.loads 不會報錯但會把反斜槓吃成控制字元。
_TEX_CTRL = re.compile(
    r'(?<!\\)(\\\\)*\\(?=(?:'
    r'[bf][a-zA-Z]|'
    r't(?:ext|heta|au\b|imes\b|ilde|o\b|op\b|riangle|anh\b|an\b|frac\b|herefore\b)|'
    r'r(?:ho\b|ight|angle\b|ceil\b|floor\b|m\b|eal\b)|'
    r'n(?:abla\b|eq?\b|u\b|ot|i\b|orm\b|atural\b|eg\b|mid\b|parallel\b)'
    r'))'
)
_BAD_ESCAPE = re.compile(r'(?<!\\)(\\\\)*\\(?!["\\/bfnrt]|u[0-9a-fA-F]{4})')


def _strip_outer_think(text: str) -> str:
    """去掉推理模型在 JSON 外層先輸出的 <think>...</think>，不誤刪譯文內容本身提到的字面 <think>...</think>。"""
    s = text.lstrip()
    while True:
        if s.startswith("<think>"):
            end = s.find("</think>")
            if end < 0:
                break
            s = s[end + 8:].lstrip()
            continue
        first_think = s.find("<think>")
        first_json = min((i for i in (s.find("{"), s.find("["), s.find("```")) if i >= 0), default=-1)
        if 0 <= first_think < first_json:
            end = s.find("</think>", first_think)
            if end >= 0:
                s = (s[:first_think] + s[end + 8:]).lstrip()
                continue
        break
    return s


def parse_json(text: str):
    """從模型輸出裡取出 JSON（容忍 ```json 圍欄和前後廢話）。"""
    t = _strip_outer_think(text).strip()  # 推理模型（deepseek-r1、qwen3）先輸出的思考過程
    # 先取最外層的 { … }：譯文裡可能本身帶程式碼塊（論文附錄的 PyTorch 程式碼），按 ``` 圍欄切會切到半截
    bodies = []
    for s in (t, *(m.group(1).strip() for m in re.finditer(r"```(?:json)?\s*([\s\S]*?)```", t))):
        start = min([i for i in (s.find("{"), s.find("[")) if i >= 0], default=-1)
        if start >= 0:
            bodies.append(_TEX_CTRL.sub(r"\g<0>\\", s[start:max(s.rfind("}"), s.rfind("]")) + 1]))
    if not bodies:
        raise EngineError(tr("模型回應中找不到 JSON：{text}", text=text[:200]))
    first = None
    for body in bodies:
        try:
            return json.loads(body)
        except json.JSONDecodeError as e:
            first = first or e
    body = bodies[0]
    # 常見毛病：TeX 反斜槓沒寫成兩個（\alpha、\sum）、字串裡有原樣換行
    fixed = _BAD_ESCAPE.sub(r"\g<0>\\", body)
    try:
        return json.loads(fixed, strict=False)
    except json.JSONDecodeError:
        raise EngineError(tr("模型回應的 JSON 格式不正確（{err}），系統會自動重試。", err=first))


def _version(exe: str) -> str:
    try:
        return subprocess.run([exe, "--version"], capture_output=True, text=True, timeout=30,
                              creationflags=_NO_WINDOW).stdout.strip().splitlines()[0]
    except Exception:  # noqa: BLE001
        return ""


def test(cfg: dict) -> dict:
    """設定頁「測試」按鈕：真的讓模型回一句，確認引擎能用。"""
    engine = cfg.get("engine")
    if engine in ("claude", "codex", "antigravity"):
        exe = (claude_path if engine == "claude" else codex_path if engine == "codex" else antigravity_path)(cfg[engine])
        if not exe:
            return {"ok": False, "message": tr("找不到 {engine} 指令。請先安裝並登入。", engine=engine)}
    if engine == "none":
        return {"ok": True, "message": tr("未啟用自動翻譯")}
    try:
        out = run(cfg, '只回復 JSON，不要別的文字：{"ok": true}', Path(tempfile.gettempdir()), None, None, json_mode=True)  # i18n-ok
        parse_json(out)
        return {"ok": True, "message": tr("可以用：{out}", out=out.strip()[:40])}
    except (EngineError, Cancelled) as e:
        return {"ok": False, "message": str(e)[:300]}
