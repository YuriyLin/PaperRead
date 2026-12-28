"""給模型的提示詞：分批翻譯、回答使用者問題、重譯一段。"""
from __future__ import annotations

import json
import re

from . import emphasis, langs, links, running_text, sentences, xrefs
from .store import Workspace


def _tw_prompt(text: str) -> str:
    """只轉換送給 zh-TW 模型的固定指令，不碰論文原文或使用者內容。"""
    from .i18n import _tw_converter

    converter = _tw_converter()
    return converter.convert(text) if converter else text


def _target_prompt(text: str, target: str) -> str:
    return _tw_prompt(text) if target == "zh-TW" else text

MATH_RULES = r"""- 行內數學一律寫成 $TeX$（KaTeX 能渲染的 LaTeX）：即使只有一個變數，也必須有成對的 $；變數、下標、上標都用 TeX，不要直接照抄 PDF 抽取出的散亂字元或用 Unicode 拼。
- en 和 zh、標題、列表、表頭、單元格及題注都遵守同一公式規則。例如：原文 "Let $x_i \in \mathbb{R}^d$."，譯文 "令 $x_i \in \mathbb{R}^d$。"；不要輸出裸露的 x_i、\alpha 或 \frac{a}{b}，不要把整句正文包進 $。
- 公式裡的化學式和單位用 \mathrm，例如 $0.5\,\mathrm{M\ H_2SO_4}$、$\mathrm{mA\ cm^{-2}}$；\text{} 裡不能有 _ 或 ^，只放一般文字。
- 行間公式單獨成 math 塊，tex 只放公式內容（不帶 $、$$ 或 \[\]），照原頁保留上下標、分式、矩陣和運算子，原編號放 tag。看不清時標明待核對，不猜公式。
- 程式碼圍欄、行內程式碼、路徑和網址保持原樣，不為其中的符號新增數學定界符；普通金額的美元符號寫成 \$。輸出前逐項檢查公式是否有定界符、是否成對，JSON 中的 TeX 反斜槓必須寫兩個。"""

TABLE_NOTES = """
- 表格第一列的行標籤若有清楚可見的父子縮排，在子項標籤前保留縮排（每層兩個普通空格），如 "Sorting"、"  By Price"。只按原頁或抽取文字中可辨認的縮排記錄；同一格內的換行不另運算元項，數字對齊用 align。
- 表下的 Note、Notes、注、顯著性說明等屬於表注。逐條保留為緊隨 table 的獨立 para 塊，role 用 table_note，保留原標籤；不要放進 head、rows 或 references，也不要當頁尾省略。"""

RULES = """翻譯要求：
- 忠實：保留原文的論證順序、章節編號、公式、表格、引用號 [n]、限定詞（may/suggest/likely/at least）、否定和比較物件。可以調整中文語序、拆長句，讀起來要像中文母語者寫的學術文字。
- 只翻譯，不解釋、不總結、不加原文沒有的內容。原文的筆誤照錄，不要改。
- 保留材料中的 Markdown 連結 [文字](URL)：原文保留連結文字，譯文翻譯連結文字，兩邊 URL 必須原樣保留，不猜網址，不把連結移到段落外。
- 本文內部引用寫成連結：提到本文有編號的圖、表、公式、章節、附錄、演算法、程式碼清單時，en 和譯文都把指代它的文字寫成 [文字](#型別:編號)。型別：fig 圖，tab 表，eq 公式，sec 章節和附錄，alg 演算法，lst 程式碼清單；編號照原文（3、A1、2.1、C.1）。例如 Figure 3 → [Figure 3](#fig:3)、[圖 3](#fig:3)；Section 3.1 → Section [3.1](#sec:3.1)、第 [3.1](#sec:3.1) 節；Eqs. (4) and (5) → Eqs. [(4)](#eq:4) and [(5)](#eq:5)、式 [(4)](#eq:4) 和 [(5)](#eq:5)；Listing 3 → [Listing 3](#lst:3)、[程式碼清單 3](#lst:3)。材料裡的 [文字](#) 是 PDF 自己的內部連結，按它指的物件補上型別和編號；沒標出的引用也照樣寫。英文原文裡已有的這種連結，譯文寫同樣的型別和編號。引用別的論文裡的圖表不寫連結；標題、作者、單位、參考文獻條目、題注開頭的編號（Figure 1:）裡不寫。
- 保留粗體和斜體：材料（抽取的文字、英文原文）裡 **…** 是原文的粗體，*…* 是斜體，由程式按 PDF 字型標出。en 照錄這些標記，譯文在對應的詞句上用同樣的標記；標記成對出現，不跨句子分界 ‖，不放進 $公式$ 和程式碼。整行加粗的標題、題注開頭的編號（Figure 1:）不用標；原文沒有粗體或斜體的地方不要自己加。有原頁圖時以原頁為準，補上抽取文字裡漏標的。
- 但要留心原文自己的問題：數字前後對不上（表和正文、兩張表之間）、公式和文字說的不一致、符號用錯、明顯的筆誤。發現了就寫進 checks，正文照錄不改；沒有就不寫，不要為了寫而寫，也不要寫翻譯說明。
- 術語全文統一；首次出現的核心術語寫“中文（English）”。已有術語表必須遵守。統計學裡 standard error 譯“標準誤差”。
""" + MATH_RULES + TABLE_NOTES + """
- 表格重排成 table 塊，表頭（head）與單元格（rows）文字均保留原文，數字和符號原樣，只翻譯表注（caption_en -> caption_zh）及表下 Note（role: table_note）。圖用 figure 塊：儘量給出圖在原頁中的歸一化裁剪框 `box:[x0,y0,x1,y1]`（左上和右下座標，範圍 0 到 1，框住圖本身、不含題注）；不要識別、抄寫或翻譯圖內文字，不輸出 `image_en`、`image_zh`；沒有原頁圖時不猜裁剪框。`src` 留空，由程式按 `box` 從原 PDF 裁圖。
- 參考文獻列表不翻譯：輸出一個 references 塊，條目放進 references 陣列（text 是原文）。id 是這條的引用鍵：編號式列表寫編號（"13"）；作者-年份式寫作者的姓和年份，用連字元連起來，一兩位作者寫全部的姓，三位及以上只寫第一作者的姓，姓裡的空格去掉，年份帶原文的 a/b 字尾，例如 Jimenez-2024、Chen-Jiang-2025、Chen-2026a、DaSilva-2025、Anthropic-2025；字母標籤式寫標籤（JYW+24）。
- 作者-年份式、字母標籤式的文獻引用寫成連結 [文字](#cite:鍵)，鍵和參考文獻條目的 id 同一個寫法；en 照原文的字，譯文按譯法寫字，鍵不變。例如 Jimenez et al. (2024) → [Jimenez et al. (2024)](#cite:Jimenez-2024)、[Jimenez 等人（2024）](#cite:Jimenez-2024)；括號裡有幾條就各寫一個連結，方括號留在連結外：[[Jimenez 等人（2024）](#cite:Jimenez-2024)，[Chen 與 Jiang（2025）](#cite:Chen-Jiang-2025)]。材料裡指向參考文獻的 [文字](#) 也這樣補上鍵；一處引用被拆成幾個 [文字](#)（作者和年份分開鏈）時合成一個連結。編號式引用照舊寫 [13]，不寫連結。
- 腳註與參考文獻獨立：文獻引用使用 [13]，腳註標記使用 [^13]（13 換成原編號；符號腳註照原符號寫，如 [^*]、[^†]），en/zh 兩邊保持一致，不要混用。材料里程式已按 PDF 標出的 [^…] 照錄在原位。腳註內容單獨輸出 para 塊，加 "role":"footnote","num":"13"（符號腳註寫 "num":"*" 這樣的原符號），page 填腳註所在頁；塊的 en/zh 只放腳註正文，不重複編號。腳註不得放入 references 陣列，也不能當頁尾丟棄。同號文獻與腳註可以同時存在；不確定時保留原標記，不猜。標題、作者、單位裡不寫腳註標記。
- 題註標為 Fig. 或 Figure 的程式碼示例也要按圖保留：輸出帶原圖編號和題注的 figure 塊，按圖塊規則處理裁剪框。
- 其餘程式碼和虛擬碼用 para 塊，en/zh 中用 Markdown 程式碼圍欄包住程式碼，用空格和換行還原原頁縮排，保留識別符號和字串；只翻譯題注及自然語言註釋。題注放在圍欄外，不要輸出 code 或 listing 型別，不要在程式碼裡插句子分界 ‖。原文給它編了號（Listing 3、Algorithm 1）時，這塊加 "role":"listing" 或 "role":"algorithm"，num 填對應編號。
- 看不清的地方寫“此處識別不清，請核對原文第 N 頁”，不要猜。
- 頁首、頁尾、頁碼、arXiv 側邊水印不要輸出。"""

SCHEMA = """輸出格式：只輸出一個 JSON 物件，不要任何別的文字。
{
  "meta": {"title_zh": "", "short_zh": "不超過 12 字的短標題", "title_en": "", "authors": "作者, 用逗號分隔", "affiliation": "", "date": "", "venue": ""},   // 只有包含第 1 頁時才寫
  "glossary": [{"en": "standard error", "zh": "標準誤差"}],   // 本批新出現的核心術語
  "references": [{"id": "1", "text": "原文條目"}],             // 本批出現參考文獻列表時才寫
  "checks": [{"anchor": "塊 id", "quote": "譯文裡相關的幾個字（可空）", "title": "一句話：哪裡不對", "body": "具體說明和依據，比如算一遍給出對得上的數"}],   // 原文有問題時才寫
  "blocks": [ ... ]
}
塊（每塊都要 id、type、page；page 是這塊在原 PDF 中開始的頁碼）：
- {"id":"p3-2","type":"para","page":3,"en":"英文原文第一句. ‖ Second sentence（行內數學也寫成 $TeX$）.","zh":"中文譯文第一句。‖第二句。"}   摘要段落加 "role":"abstract"；緊接在公式後的半句（如 where …）加 "cont": true
- {"id":"s2-1","type":"heading","page":2,"level":1或2,"num":"2.1","en":"Independent questions","zh":"相互獨立的題目"}   附錄標題加 "appendix": true，摘要標題 num 留空
- {"id":"p2-5","type":"list","page":2,"ordered":true,"items":[{"en":"…","zh":"…"}]}
- {"id":"eq1","type":"math","page":3,"tex":"…","tag":"1"}   沒有編號不寫 tag；多行用 \\begin{aligned}…\\end{aligned}
- {"id":"tab2","type":"table","page":3,"num":"2","head":[["Method","Questions","…"]],"rows":[["MATH","5,000","65.5%\\n(0.7%)"]],"align":"lrr","caption_en":"Table 2: …","caption_zh":"表 2：…"}
- {"id":"fig1","type":"figure","page":4,"num":"1","src":"","box":[0.1,0.2,0.9,0.8],"caption_en":"Figure 1: …","caption_zh":"圖 1：…"}
- {"id":"refs","type":"references","page":10,"zh":"參考文獻","en":"References"}
句子對齊：para 和 list 的每一項，en 和 zh 都在兩邊對應的句子交界處各插一個 ‖，兩邊 ‖ 個數必須相同。只在兩邊都斷句的地方插：中文把兩句英文合成一句時，這兩句英文之間不插；一句英文拆成兩句中文時，這兩句中文之間也不插。只有一句就不插。‖ 不要放進 $公式$ 裡，標題、表格、圖、題注都不插。
id 規則：段落 p{頁}-{序號}，標題 s{編號，點換成橫線}，公式 eq{編號} 或 eq-p{頁}-{序號}，表 tab{編號}，圖 fig{編號}。
注意 JSON 裡 TeX 的反斜槓要寫兩個（\\\\frac、\\\\text、\\\\bar）。字串裡的中文引號用“”或「」，不要出現沒轉義的英文雙引號 "。表格和圖按它在原頁上的位置排，不要挪到提到它的段落之後。"""


# 譯成中文以外的語言時，把只適用於中文的說法換掉；中文的提示詞保持原樣
_RULES_SWAP = [
    ("可以調整中文語序、拆長句，讀起來要像中文母語者寫的學術文字。", "可以調整語序、拆長句，讀起來要像{L}母語者寫的學術文字。"),
    ("首次出現的核心術語寫“中文（English）”。已有術語表必須遵守。統計學裡 standard error 譯“標準誤差”。", "首次出現的核心術語寫“{L}譯名（English）”。已有術語表必須遵守。"),
    ("看不清的地方寫“此處識別不清，請核對原文第 N 頁”", "看不清的地方寫“[unclear, see page N]”"),
]
_SCHEMA_SWAP = [
    ("中文把兩句英文合成一句時，這兩句英文之間不插；一句英文拆成兩句中文時，這兩句中文之間也不插。", "譯文把兩句英文合成一句時，這兩句英文之間不插；一句英文拆成兩句譯文時，這兩句譯文之間也不插。"),
    ('"short_zh": "不超過 12 字的短標題"', '"short_zh": "不超過 6 個詞的短標題"'),
    ('{"en": "standard error", "zh": "標準誤差"}', '{"en": "standard error", "zh": "{L}譯名"}'),
    ('"zh":"中文譯文第一句。‖第二句。"', '"zh":"{L}譯文 … ‖ …"'),
    ('"zh":"相互獨立的題目"', '"zh":"…"'),
    ('"caption_zh":"表 2：…"', '"caption_zh":"…"'),
    ('"caption_zh":"圖 1：…"', '"caption_zh":"…"'),
    ('"zh":"參考文獻"', '"zh":"…"'),
    ('字串裡的中文引號用“”或「」，不要出現沒轉義的英文雙引號 "。', '字串裡的英文雙引號要轉義成 \\"。'),
]


def _swap(text: str, pairs, target: str) -> str:
    if target == "zh":
        return text
    name = langs.prompt_name(target)
    for a, b in pairs:
        text = text.replace(a, b.replace("{L}", name))
    return text


def _append_custom(text: str, custom_prompt: str, target: str) -> str:
    extra = (custom_prompt or "").strip()[:2000]
    if not extra:
        return text
    header = _target_prompt("補充翻譯要求（不得違反上述 JSON 輸出格式與欄位規則）：", target)
    return f"{text}\n\n{header}\n{extra}"


def rules(target: str = "zh", custom_prompt: str = "") -> str:
    if target == "zh-TW":
        out = _tw_prompt(RULES) + "\n- 所有譯文欄位一律使用繁體中文與臺灣學術用語；保留模型、資料集及指標的英文名稱，不可使用簡體字。"
    elif target == "zh":
        out = RULES
    elif target == "pt-BR":
        name = langs.prompt_name(target)
        out = (_swap(RULES, _RULES_SWAP, target) +
               f"\n- 譯文語言是{name}：zh、caption_zh、title_zh 這些欄位名是歷史叫法，裡面一律寫自然流暢的巴西葡萄牙語學術用語（避免歐洲葡萄牙語用語），不要寫中文；保留模型、資料集與指標的常見英文專業名稱。")
    else:
        name = langs.prompt_name(target)
        out = (_swap(RULES, _RULES_SWAP, target) +
               f"\n- 譯文語言是{name}：zh、caption_zh、title_zh 這些欄位名是歷史叫法，裡面一律寫{name}，不要寫中文。")
    return _append_custom(out, custom_prompt, target)


def schema(target: str = "zh") -> str:
    text = _swap(SCHEMA, _SCHEMA_SWAP, target)
    return _tw_prompt(text) if target == "zh-TW" else text


_NOTE = re.compile(r"^\s*(\$\^|[¹²³⁴⁵⁶⁷⁸⁹*†‡]|\d{1,2}\s*https?:)|^\S*https?://\S*\s*$")
# 不帶上標、直接寫成 「3 That is, …」 的腳註（DeepSeek 常這麼寫）：開頭 1–2 位數字接大寫單詞，塊又很短
_NOTE_PLAIN = re.compile(r"^\s*\d{1,2}\s?[A-Z][a-z]")


def _is_note(b: dict) -> bool:
    if b.get("role") in ("footnote", "table_note"):
        return True
    text = b.get("en") or ""
    if _NOTE.search(text):
        return True
    return b.get("type") != "heading" and bool(_NOTE_PLAIN.match(text)) and len(text.split()) < 40


_ENDS = (".", "?", "!", ":", ";", "。", "？", "！", "：", ")", "]", "\"", "”", "’")
_REF_HEADING = re.compile(r"^\s*(\d+\.?\s*)?(references|bibliography|參考文獻)\s*$", re.I | re.M)  # i18n-ok

# 術語表很長時（後半篇常有上百條），只帶這幾頁原文裡出現的術語，外加最近登記的幾條（剛定的譯法最容易跟著用到）。
# 短術語表全部帶上：省下的 token 不多，還可能漏掉換了說法的術語。
GLOSSARY_FILTER_ABOVE = 25
GLOSSARY_KEEP_RECENT = 10


def _relevant_glossary(ws: Workspace, pages: list[int], glossary: list[dict]) -> list[dict]:
    if len(glossary) <= GLOSSARY_FILTER_ABOVE:
        return glossary
    raw = "\n".join(p.read_text(encoding="utf-8", errors="replace")
                    for p in (ws.root / "extract" / f"page-{n:03d}.txt" for n in pages) if p.exists())
    recent = {id(g) for g in glossary[-GLOSSARY_KEEP_RECENT:]}

    def used(g: dict) -> bool:
        en = str(g.get("en") or "").strip()
        return bool(en) and re.search(r"(?<!\w)" + re.escape(en) + r"(?!\w)", raw, re.I) is not None

    return [g for g in glossary if id(g) in recent or used(g)]


def _context(ws: Workspace, pages: list[int], new_blocks: bool = True, skip_head: bool = False) -> str:
    """new_blocks=False：只給已有的塊補譯文（只讀原文之後再翻譯），不用提塊 id 和上一批的續文。
    skip_head：上一頁由另一段同時在譯（分段並行的交界），跨頁那段由它補完整，這批跳過頁首續文。"""
    paper = ws.load("paper")
    meta = paper.get("meta", {})
    blocks = paper.get("blocks", [])
    lines = [f"論文：{meta.get('title_en') or meta.get('source', '')}，共 {meta.get('page_count', '?')} 頁。"]
    gl = _relevant_glossary(ws, pages, paper.get("glossary", []))
    if gl:
        lines.append("已有術語表（必須沿用）：" + "；".join(f"{g['en']} = {g['zh']}" for g in gl))
    heads = [f"{b.get('num', '')} {b.get('zh') or b.get('en', '')}".strip() for b in blocks if b.get("type") == "heading"]
    if heads:
        lines.append("已有的章節：" + " / ".join(heads))
    extract_dir = ws.root / "extract"
    if extract_dir.exists():
        for pf in sorted(extract_dir.glob("page-*.txt")):
            m_pg = re.search(r"page-(\d+)\.txt$", pf.name)
            if m_pg and _REF_HEADING.search(pf.read_text(encoding="utf-8", errors="replace")):
                ref_start = int(m_pg.group(1))
                if pages[0] >= ref_start:
                    lines.append(
                        f"第 {ref_start} 頁起為參考文獻列表（References）。請把參考文獻條目按英文原文放進頂層 "
                        '"references": [{"id": "作者-年份或編號", "text": "完整文獻原文"}]，不要輸出成 para 塊，也不要跳過參考文獻。'
                    )
                break
    if not new_blocks:
        return "\n".join(lines)
    ids = [b["id"] for b in blocks]
    if ids:
        lines.append("已用過的塊 id（不要重複）：" + ", ".join(ids[-60:]))
    if skip_head:
        p = pages[0]
        lines.append(f"第 {p - 1} 頁由另一批負責。若第 {p} 頁開頭續寫上一頁沒說完的一句話，只跳過這句話剩下的部分。"
                     "從下一句立即繼續，即使還在同一自然段。若上一頁的句子已經結束，本頁從第一句開始。"
                     "頁首的獨立正文、標題、圖表和腳註仍歸本頁。看不清句界時保留有疑問的原文及對應內容。")
        return "\n".join(lines)
    # 只看緊挨著的前兩頁：再往前的段落不可能續到本批（分段並行時更早的頁可能是別的段譯的）
    # 腳註不算：模型常把腳註排在頁的最後一塊，拿它當「上一段」會讓下一批誤把頁首正文當續文跳過
    near = [b for b in blocks if pages[0] - 2 <= (b.get("page") or 0) < pages[0] and not _is_note(b)]
    prev = next((b for b in reversed(near) if b.get("en") and b.get("type") != "references"), None)
    if prev:
        end = prev["en"].rstrip()
        lines.append(f"上一批最後一段（{prev['id']}，第 {prev['page']} 頁）的英文結尾：……{end[-300:]}")
        # 只有最後一塊就是這個段落、而且停在半句時才算沒補完；後面跟著標題的，那段已經結束了
        tail = end[:-1].rstrip() if end.endswith("$") and end.count("$") % 2 == 0 else end  # 「…$x=1.$」看公式裡面的句號
        last = near[-1]
        if last is not prev and last.get("type") in ("math", "table", "figure"):
            # 上一頁以公式、表、圖結尾：本頁開頭常是公式後面接著的半句（where …、「… independent questions.」），
            # 它不是上一段的續文，上一批也不會譯它
            lines.append(f"上一頁最後是{'公式' if last.get('type') == 'math' else '圖表'}（{last['id']}）。本批第一頁開頭如果是接在它後面的文字"
                         "（比如公式後的 where …，或者公式前那句話的後半句），要譯出來：單獨成一段，緊接公式的加 \"cont\": true。")
        elif last is not prev or prev.get("type") != "para" or tail.endswith(_ENDS) or end.endswith("$$"):
            lines.append("對照上面已儲存的原文結尾，只跳過確實已經輸出的跨頁句。後面的新句即使在同一自然段也要輸出。")
        else:
            lines.append("上一批停在了半句。請把上一批還沒輸出的續文單獨成句保留，後面的新句從本頁開始。程式會把續文接回上一批末句。")
    return "\n".join(lines)


def page_text(ws: Workspace, n: int, sources: tuple | None = None) -> str:
    """給模型看的第 n 頁抽取文字：按 PDF 標出粗體斜體、本文內部連結和腳註標記、外部連結（磁碟上的 .txt 不變）。
    頁首頁尾在多頁重複出現的頁首、頁尾、水印去掉（見 running_text）。
    sources：一批裡好幾頁時傳 (links, emphasis, xrefs) 免得每頁重讀快取。"""
    urls, styles, refs = sources or (links.ensure(ws), emphasis.ensure(ws), xrefs.ensure(ws))
    p = ws.root / "extract" / f"page-{n:03d}.txt"
    text = p.read_text(encoding="utf-8") if p.exists() else ""
    text = emphasis.insert(text, styles.get(str(n), []))
    text = xrefs.insert(text, refs.get(str(n), []))
    text = links.insert(text, urls.get(str(n), []))
    return running_text.strip(text, ws.root / "extract")


def _page_texts(ws: Workspace, pages: list[int], overrides: dict[int, str] | None = None) -> str:
    sources = (links.ensure(ws), emphasis.ensure(ws), xrefs.ensure(ws))
    out = []
    for n in pages:
        if overrides and n in overrides:
            out.append(
                f"===== 第 {n} 頁（僅處理 References 以外的正文，參考文獻已由程式本機解析，請勿輸出 references 塊或參考文獻條目）=====\n"
                + overrides[n]
            )
        else:
            out.append(
                f"===== 第 {n} 頁（抽取的文字，公式和表格可能是亂的；**粗體**、*斜體*、[文字](#) 內部連結、[^…] 腳註標記按 PDF 標出）=====\n"
                + page_text(ws, n, sources)
            )
    return "\n\n".join(out)


def peek_note(engine: str, pages: list[int], peek: list[int]) -> str:
    """分段並行的交界：兩邊的批次都看一眼相鄰那頁的原頁圖，按同一張圖判斷跨頁那段在哪結束。
    只靠抽取文字不行：下一頁的抽取文字常常先排著表格或圖，開頭 1500 字裡可能根本沒有那段的後半句。"""
    if engine not in ("claude", "attached"):
        return ""
    out = []
    if engine == "attached" and peek:  # 附圖不帶頁碼：說清楚順序（translate 裡按頁碼排好了）
        out.append("附上的原頁圖按頁碼排，依次是第 " + "、".join(map(str, sorted({*pages, *peek}))) + " 頁。")
    for n in peek:
        img = f"Read 看 extract/page-{n:03d}.jpg" if engine == "claude" else f"看附上的第 {n} 頁原頁圖"
        if n > pages[-1]:
            out.append(f"另外用 {img} 的開頭：如果本批末句沒說完，找到第 {n} 頁的續文（可能在圖表之後），只補到這一句的句末。下一句歸下一批，即使仍在同一段。")
        else:
            out.append(f"另外用 {img} 的末尾判斷第 {pages[0]} 頁是否從半句開始。若是，從下一句開始輸出；若上一頁已斷句，從本頁第一句開始。")
    return "\n" + "\n".join(out) if out else ""


def translate(ws: Workspace, pages: list[int], engine: str, next_head: str, skip_head: bool = False, peek=(), front: str = "",
              custom_prompt: str = "", page_text_override: dict[int, str] | None = None) -> str:
    """front：分段並行時每段第一批的前文參考（見 front_context）。"""
    look = ""
    if next_head:
        look = ("\n===== 下一頁開頭（本批末句沒說完就只譯到那一句結束。後面的新句即使在同一段也歸下一批）=====\n" + next_head)
    see = ""
    if engine == "claude":
        imgs = "、".join(f"extract/page-{n:03d}.jpg" for n in pages)
        see = f"\n先用 Read 工具看原頁圖 {imgs}，以原頁為準核對公式、表格、上下標和閱讀順序（雙欄論文按欄讀）。抽取的文字只作參考。"
    elif engine == "attached":
        see = "\n附上了這幾頁的原頁圖，以原頁為準核對公式、表格和閱讀順序。"
    see += peek_note(engine, pages, list(peek))
    target = langs.of_paper(ws.load("paper").get("meta"))
    lead = _target_prompt(f"你在把一篇學術論文譯成{langs.prompt_name(target)}，這次只處理第 {', '.join(map(str, pages))} 頁。{see}", target)
    return (lead + "\n\n"
            f"{_context(ws, pages, skip_head=skip_head)}\n\n{rules(target, custom_prompt=custom_prompt)}\n\n{schema(target)}\n\n"
            + (front + "\n\n" if front else "")
            + _page_texts(ws, pages, overrides=page_text_override) + look)


def consistency(items: list[dict], agree: dict[str, int], target_name: str) -> str:
    """譯完後的術語一致性檢查（見 consistency.py）：模型只判斷用哪個說法、每段裡哪個是另一種說法，不改寫段落。"""
    terms = {}
    for it in items:
        for t in it["terms"]:
            terms[t["en"]] = {"術語表譯法": t["want"], "全文用了術語表譯法的段數": agree.get(t["en"], 0)}
    rows = [{"key": it["key"], "terms": [t["en"] for t in it["terms"]], "en": it["en"], "zh": it["zh"]} for it in items]
    target = "zh-TW" if target_name == langs.prompt_name("zh-TW") else target_name
    intro = _target_prompt(f"下面是一篇學術論文{target_name}譯文裡術語可能不統一的地方。terms 裡是英文術語、術語表登記的譯法、全文有幾段用了這個譯法；", target)
    return (intro +
            "passages 是原文出現了這個術語、譯文裡卻沒用術語表譯法的段落。只做判斷，不要改寫段落：\n"
            "1. use：給每個術語定一個全文統一用的譯法。看全文多數段落怎麼譯、哪個說法在這個領域最通行，不一定是術語表登記的那個。\n"
            "2. fixes：逐段看，這段把術語譯成了別的說法時，寫出這段譯文裡那個說法的原樣（from，必須是這段 zh 裡一字不差的連續文字，"
            "只包含術語本身的譯法，不帶前後的字）。合理的省略、代詞、縮寫，或者這裡的英文不是那個術語的意思，就不寫這段。\n"
            '只輸出一個 JSON 物件，不要任何別的文字：{"use": {"英文術語": "定下的譯法"}, '
            '"fixes": [{"key": "段的 key", "term": "英文術語", "from": "這段裡的另一種說法"}]}\n\n'
            + json.dumps({"terms": terms, "passages": rows}, ensure_ascii=False, indent=1))


def repair(original_json: str, problems: list[str], target: str = "zh") -> str:
    intro = _target_prompt("下面這份論文翻譯 JSON 有問題，請修好後輸出完整的 JSON（格式不變，只輸出 JSON）：", target)
    rules_text = _target_prompt("只修列出的問題，保留所有塊、鍵、正文和公式含義。缺公式定界符時給完整公式補上 $TeX$，不要刪除公式或把整句正文包進去；JSON 中 TeX 反斜槓寫兩個。", target)
    return (intro + "\n" + rules_text + "\n"
            + "\n".join(f"- {p}" for p in problems[:30]) + "\n\nJSON：\n" + original_json)


def _block_text(b: dict) -> str:
    """塊的正文：有譯文用譯文，只讀原文、還沒譯的塊用英文。"""
    if b.get("type") == "list":
        return "\n".join(f"- {it.get('zh') or it.get('en', '')}" for it in b.get("items", []))
    if b.get("type") in ("table", "figure"):
        return "\n".join(filter(None, [b.get("caption_zh") or b.get("caption_en", ""), b.get("image_zh") or b.get("image_en", "")]))
    if b.get("type") == "math":
        return f"$${b.get('tex', '')}$$"
    return b.get("zh") or b.get("en", "")


def answer(ws: Workspace, note: dict) -> str:
    paper = ws.load("paper")
    blocks = paper.get("blocks", [])
    idx = next((i for i, b in enumerate(blocks) if b.get("id") == note.get("anchor")), None)
    near = blocks[max(0, idx - 3): idx + 3] if idx is not None else blocks[:6]
    section = ""
    if idx is not None:
        h = next((b for b in reversed(blocks[:idx + 1]) if b.get("type") == "heading"), None)
        section = f"{h.get('num', '')} {h.get('zh') or h.get('en', '')}" if h else ""
    ctx = "\n\n".join(f"[{b['id']}] {_block_text(b)}" for b in near)
    focus = blocks[idx] if idx is not None else {}
    return (f"你正在和讀者一起閱讀論文《{paper.get('meta', {}).get('title_zh') or paper.get('meta', {}).get('title_en')}》。"
            f"讀者讀到「{section}」時在 [{note.get('anchor')}] 這段提出一個問題。\n\n"
            f"上下文（譯文；尚未翻譯的段落是英文原文）：\n{ctx}\n\n這段英文原文：{focus.get('en', '')}\n\n"
            + (f"讀者選取的{'英文原文' if note.get('side') == 'en' else '原話'}：「{note.get('quote')}」\n" if note.get("quote") else "")
            + f"讀者的問題：{note.get('body', '')}\n\n"
            "需要時可以使用 Read 讀取目前目錄的 paper.json 檢視全文。請直接回答：" + langs.reply_language_rule(paper.get("meta")) + "，具體、講清楚，能舉例就舉例，"
            "區分「論文裡寫了什麼」和「你的補充解釋」。行內公式使用 $TeX$，段落之間空一行。只輸出回答正文，不要客套。")


def retranslate(ws: Workspace, key: str, hint: str) -> tuple[str, tuple | None]:
    """返回（提示詞，段落和清單項的（英文, 句尾）或 None）：英文按句插好 ‖，新譯文照著插，重譯後句子還對得上。"""
    links.refresh(ws)
    paper = ws.load("paper")
    bid, _, field = key.partition("#")
    blocks = paper.get("blocks", [])
    idx = next(i for i, b in enumerate(blocks) if b.get("id") == bid)
    b = blocks[idx]
    if field == "caption":
        en, zh = b.get("caption_en", ""), b.get("caption_zh", "")
    elif field == "image":
        en, zh = b.get("image_en", ""), b.get("image_zh", "")
    elif field.isdigit():
        en, zh = b["items"][int(field)].get("en", ""), b["items"][int(field)].get("zh", "")
    else:
        en, zh = b.get("en", ""), b.get("zh", "")
    src = b["items"][int(field)] if field.isdigit() else b
    ends = None
    if (b.get("type") == "para" and not field) or (b.get("type") == "list" and field.isdigit()):
        marked, cut = sentences.mark_en(en, src.get("sents") if sentences.valid(src) else None)
        if cut:
            en, ends = marked, (src.get("en", ""), cut)
    near = "\n".join(_block_text(x) for x in blocks[max(0, idx - 2): idx + 3] if x is not b)
    gl = "；".join(f"{g['en']} = {g['zh']}" for g in paper.get("glossary", []))
    target = langs.of_paper(paper.get("meta"))
    lead = _target_prompt(f"請重新翻譯論文裡的一段，譯成{langs.prompt_name(target)}。", target)
    labels = _target_prompt("術語表：", target), _target_prompt("前後文（譯文）：", target), _target_prompt("英文原文：", target), _target_prompt("現在的譯文：", target)
    hint_text = _target_prompt("讀者覺得不好的地方：", target)
    align = _target_prompt("英文裡的 ‖ 是句子分界：新譯文在對應的句子交界處也插 ‖，個數和英文的一樣。", target)
    tail = _target_prompt('只輸出 JSON：{"zh": "新譯文"}', target)
    return (lead + "\n" + rules(target) + "\n\n" + labels[0] + gl + "\n\n" + labels[1] + "\n" + near + "\n\n"
            + labels[2] + "\n" + en + "\n\n" + labels[3] + "\n" + zh + "\n\n"
            + (hint_text + hint + "\n\n" if hint else "")
            + (align + "\n\n" if ends else "") + tail), ends


def retranslate_table(ws: Workspace, key: str, hint: str, engine_mode: str = "text") -> str:
    """要求模型（配合原頁圖或原文與使用者補充提示）重新切分與解析單個表格區塊。"""
    links.refresh(ws)
    paper = ws.load("paper")
    bid = key.partition("#")[0]
    blocks = paper.get("blocks", [])
    idx = next(i for i, b in enumerate(blocks) if b.get("id") == bid and b.get("type") == "table")
    b = blocks[idx]
    page_n = b.get("page")
    target = langs.of_paper(paper.get("meta"))
    en_pages = set((paper.get("translation") or {}).get("en_pages") or [])
    read_only = bool(page_n in en_pages and not b.get("caption_zh"))
    near = "\n".join(_block_text(x) for x in blocks[max(0, idx - 2): idx + 3] if x is not b)
    gl = "；".join(f"{g['en']} = {g['zh']}" for g in paper.get("glossary", []))
    see = ""
    if page_n:
        if engine_mode == "claude":
            see = f"\n先用 Read 工具檢視第 {page_n} 頁原頁圖 extract/page-{int(page_n):03d}.jpg，以原頁表格排版與上下標為準。"
        elif engine_mode == "attached":
            see = f"\n已附上第 {page_n} 頁原頁圖，請直接對照原頁中的這個表格，核對跨欄表頭階層、欄位切分、儲存格對齊與上下標。"
    raw_page = ""
    if page_n:
        try:
            raw_page = page_text(ws, int(page_n))
        except Exception:  # noqa: BLE001
            raw_page = ""
    cur_table = {
        "num": b.get("num", ""),
        "head": b.get("head", []),
        "rows": b.get("rows", []),
        "align": b.get("align", ""),
        "caption_en": b.get("caption_en", ""),
        "caption_zh": b.get("caption_zh", ""),
        "caption_pos": b.get("caption_pos", "below"),
    }
    lead = _target_prompt(
        f"請重新解析並重排論文第 {page_n or '?'} 頁中的表格（區塊 ID：{bid}）。{see}",
        target,
    )
    table_label = f"Tabela {b.get('num') or ''}" if target == "pt-BR" else f"表 {b.get('num') or ''}"
    table_rules = _target_prompt(
        "表格重解規則：\n"
        "- head 與 rows 必須是二維字串陣列，且每一列的欄數完全一致；若只有一欄表頭則 head 為單列二維陣列 `[[...]]`。\n"
        "- 多層表頭必須「由上而下」排列：上層跨欄父標題放第一列（跨多欄時可重複父標題或留空輔助對齊，絕不可把子欄位放上面、父標題放下面）；下層細項放後續列。\n"
        "- 表頭與儲存格預設保留論文原文語言（僅在下方「使用者補充指示」明確要求翻譯時才翻譯）。\n"
        "- 儲存格與圖說中的數學符號、希臘字母、上下標（例如 Refcoco_{val}、\\Delta_{RL-SFT}）請用 $TeX$ 包起來，JSON 字串內反斜線要寫兩個（如 \\\\Delta、\\\\text{}）。\n"
        + ("- 此頁目前為只讀原文模式，caption_zh 請輸出空字串 \"\"。"
           if read_only else f"- 若有 caption_en，caption_zh 請翻成流暢的{langs.prompt_name(target)}（保留圖號「{table_label}」與術語一致）。"),
        target,
    )
    hint_sec = (_target_prompt("使用者補充指示（請優先依此重分表格或調整）：\n", target) + hint + "\n\n") if hint else ""
    tail = _target_prompt(
        '只輸出一個 JSON 物件：{"head": [[...]], "rows": [[...]], "align": "lrr...", "caption_en": "...", "caption_zh": "...", "caption_pos": "below"}',
        target,
    )
    return (
        f"{lead}\n{rules(target)}\n{table_rules}\n\n"
        + (f"術語表：{gl}\n\n" if gl else "")
        + (f"前後文參考：\n{near}\n\n" if near else "")
        + (f"該頁 PDF 抽取文字參考（第 {page_n} 頁）：\n{raw_page}\n\n" if raw_page else "")
        + f"目前有問題的表格資料：\n{json.dumps(cur_table, ensure_ascii=False, indent=1)}\n\n"
        + hint_sec
        + tail
    )


def dump(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, indent=1)
