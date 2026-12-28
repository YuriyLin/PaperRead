"""介面文字對賬：哪些中文還沒套 PR.t / tr，哪些詞條缺英文。

    python scripts/i18n_check.py            # 列出問題，有問題時退出碼 1
    python scripts/i18n_check.py --missing  # 只輸出缺英文的詞條（JSON，補翻譯時用）

規則：前端介面文字寫 PR.t("中文")，後端會顯示到介面上的寫 tr("中文")。
確實不該翻譯的中文（匹配後端輸出的正則、給模型的提示詞……）在那一行末尾寫註釋 i18n-ok。
由共用 DOM 翻譯器在渲染後翻譯的字串，可標記 i18n-dom；此標記僅適用於已載入 common/i18n.js 的頁面。
"""
from __future__ import annotations

import json
import re
import sys
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "easyread" / "web"
EN = WEB / "i18n" / "en.json"
PT_BR = WEB / "i18n" / "pt-BR.json"
CJK = re.compile("[、-〿一-鿿！-～]")  # 漢字和全形標點

# 後端裡只檢查會顯示到介面上的模組；cli（命令列）、prompts*（給模型的提示詞）不翻
PY_SKIP = {"cli.py", "prompts.py", "prompts_en.py", "front_context.py", "i18n.py", "log.py", "__main__.py"}

_JS_STR = r'"(?:[^"\\\n]|\\.)*"|\'(?:[^\'\\\n]|\\.)*\'|`(?:[^`\\]|\\.)*`'
_PY_STR = r'"(?:[^"\\\n]|\\.)*"|\'(?:[^\'\\\n]|\\.)*\''


def _unquote(lit: str) -> str:
    body = lit[1:-1]
    return re.sub(r"\\(.)", lambda m: {"n": "\n", "t": "\t"}.get(m[1], m[1]), body)


def _strip_js_comments(src: str) -> str:
    out, i, n = [], 0, len(src)
    while i < n:
        c = src[i]
        if c in "\"'`":
            m = re.compile(_JS_STR, re.S).match(src, i)
            if m:
                out.append(m[0]); i = m.end(); continue
        if src.startswith("//", i):
            j = src.find("\n", i)
            j = n if j < 0 else j
            out.append(" " * (j - i)); i = j; continue
        if src.startswith("/*", i):
            j = src.find("*/", i + 2)
            j = n if j < 0 else j + 2
            out.append(re.sub(r"[^\n]", " ", src[i:j])); i = j; continue
        out.append(c); i += 1
    return "".join(out)


def scan_js(path: Path, keys: set, raw: list):
    text = path.read_text(encoding="utf-8")
    lines = text.splitlines()
    code = _strip_js_comments(text)
    for m in re.finditer(_JS_STR, code, re.S):
        lit = m[0]
        if not CJK.search(lit):
            continue
        line_no = code.count("\n", 0, m.start()) + 1
        if "i18n-ok" in lines[line_no - 1] or "i18n-dom" in lines[line_no - 1]:
            continue
        before = code[max(0, m.start() - 6):m.start()]
        if re.search(r"\bt\(\s*$", before) and not lit.startswith("`"):
            keys.add(_unquote(lit))
        else:
            raw.append(f"{path.relative_to(ROOT)}:{line_no}: {lit[:70]}")


def scan_py(path: Path, keys: set, raw: list):
    lines = path.read_text(encoding="utf-8").splitlines()
    in_doc = False
    for no, line in enumerate(lines, 1):
        s = line.strip()
        if s.count('"""') % 2 == 1:
            in_doc = not in_doc
            continue
        if in_doc or s.startswith("#") or s.startswith('"""') or "i18n-ok" in line or "i18n-dom" in line:
            continue
        code = line.split("  #")[0]
        for m in re.finditer(r"(f?)(" + _PY_STR + ")", code):
            lit = m[2]
            if not CJK.search(lit):
                continue
            if re.search(r"\btr\(\s*$", code[:m.start()]) and not m[1]:
                keys.add(_unquote(lit))
            elif not re.search(r"\blog\.\w+\(\s*$", code[:m.start()]):  # 日誌給人排查用，不翻
                raw.append(f"{path.relative_to(ROOT)}:{no}: {m[0][:70]}")


class _Html(HTMLParser):
    ATTRS = {"placeholder", "title", "aria-label", "alt"}

    def __init__(self):
        super().__init__()
        self.found, self._skip = [], 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"):
            self._skip += 1
        for k, v in attrs:
            if k in self.ATTRS and v and CJK.search(v):
                self.found.append(v.strip())

    def handle_endtag(self, tag):
        if tag in ("script", "style"):
            self._skip -= 1

    def handle_data(self, data):
        if not self._skip and CJK.search(data):
            self.found.append(data.strip())


def collect():
    keys, raw = set(), []
    for path in sorted((WEB / "js").rglob("*.js")):
        if path.name != "i18n.js":
            scan_js(path, keys, raw)
    for path in sorted(p for p in (WEB / "src").rglob("*") if p.suffix in (".js", ".ts", ".tsx")):
        scan_js(path, keys, raw)
    for path in sorted(WEB.glob("*.html")):
        parser = _Html()
        parser.feed(path.read_text(encoding="utf-8"))
        keys.update(parser.found)
    package = ROOT / "easyread"
    for path in sorted(package.rglob("*.py")):
        if path.parent != package:
            scan_py(path, keys, [])  # 子套件多是提示詞與匯出格式，只檢查 tr() 詞條有沒有英文
        elif path.name not in PY_SKIP:
            scan_py(path, keys, raw)
    return keys, raw


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    keys, raw = collect()
    en = json.loads(EN.read_text(encoding="utf-8"))
    pt_br = json.loads(PT_BR.read_text(encoding="utf-8")) if PT_BR.is_file() else {}
    missing = sorted(k for k in keys if not en.get(k))
    missing_pt = sorted(k for k in (keys | set(en)) if not pt_br.get(k))
    if "--missing" in sys.argv:
        print(json.dumps({"en": missing, "pt-BR": missing_pt} if missing_pt else missing, ensure_ascii=False, indent=1))
        return
    extra_pt = sorted(set(pt_br) - set(en))
    ph_re = re.compile(r"\{[A-Za-z0-9_]+\}")
    bad_placeholders = sorted(
        k for k in (set(en) & set(pt_br))
        if sorted(ph_re.findall(en[k])) != sorted(ph_re.findall(pt_br[k]))
    )
    unused = sorted(set(en) - keys)
    for line in raw:
        print("沒套 PR.t / tr：", line)
    for k in missing:
        print("缺英文：", k)
    for k in missing_pt:
        print("缺葡萄牙語（巴西）：", k)
    for k in extra_pt:
        print("多餘的葡萄牙語（巴西）詞條：", k)
    for k in bad_placeholders:
        print("葡萄牙語（巴西）佔位符不一致：", k)
    for k in unused:
        print("用不到的英文（可以刪）：", k)
    print(
        f"詞條 {len(keys)}，缺英文 {len(missing)}，缺 pt-BR {len(missing_pt)}，"
        f"pt-BR 多餘 {len(extra_pt)}，佔位符不一致 {len(bad_placeholders)}，"
        f"沒套的中文 {len(raw)}，用不到 {len(unused)}"
    )
    sys.exit(1 if raw or missing or missing_pt or extra_pt or bad_placeholders else 0)


if __name__ == "__main__":
    main()
