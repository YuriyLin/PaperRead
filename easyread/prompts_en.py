"""“只讀原文”的兩段提示詞：
- structure：不翻譯，只把原頁整理成和譯文一樣的塊（段落、標題、公式、表格），文字都放 en；
- fill：之後想看中文了，給已經整理好的塊就地補上 zh，塊 id 不變，筆記、劃線都還掛得住。"""
from __future__ import annotations

import json

from . import langs, links
from .prompts import MATH_RULES, TABLE_NOTES, _context, _page_texts, _target_prompt, peek_note, rules
from .store import Workspace

RULES_EN = """整理要求（不翻譯）：
- 只把原文整理好，不翻譯、不解釋、不總結，不加原文沒有的內容。原文的筆誤照錄。
- 保留材料中的 Markdown 連結 [文字](URL)，文字和 URL 原樣保留，不猜網址，不把連結移到段落外。
- 本文內部引用寫成連結：提到本文有編號的圖、表、公式、章節、附錄、演算法、程式碼清單時，en 把指代它的文字寫成 [文字](#型別:編號)。型別：fig 圖，tab 表，eq 公式，sec 章節和附錄，alg 演算法，lst 程式碼清單；編號照原文（3、A1、2.1、C.1）。例如 [Figure 3](#fig:3)、Section [3.1](#sec:3.1)、Eqs. [(4)](#eq:4) and [(5)](#eq:5)、[Listing 3](#lst:3)。材料裡的 [文字](#) 是 PDF 自己的內部連結，按它指的物件補上型別和編號；沒標出的引用也照樣寫。引用別的論文裡的圖表不寫連結；標題、作者、單位、參考文獻條目、題注開頭的編號（Figure 1:）裡不寫。
- 保留粗體和斜體：抽取的文字裡 **…** 是原文的粗體，*…* 是斜體，由程式按 PDF 字型標出。en 照錄這些標記，成對出現，不放進 $公式$ 和程式碼；整行加粗的標題、題注開頭的編號（Figure 1:）不用標，原文沒有的不要自己加。有原頁圖時以原頁為準，補上抽取文字裡漏標的。
- 保留原文的閱讀順序、章節編號、引用號 [n]。雙欄論文按欄讀，斷在行尾的連字元單詞拼回去。
""" + MATH_RULES + TABLE_NOTES + """
- 表格重排成 table 塊，表頭和單元格照原文。圖用 figure 塊：給出歸一化裁剪框 `box:[x0,y0,x1,y1]`（0 到 1，框住圖本身、不含題注）；不要識別或抄寫圖內文字，不輸出 `image_en`。沒有原頁圖時不猜框，`src` 留空由程式裁圖。
- 參考文獻列表：輸出一個 references 塊，條目放進 references 陣列（text 是原文）。id 是這條的引用鍵：編號式列表寫編號（"13"）；作者-年份式寫作者的姓和年份，用連字元連起來，一兩位作者寫全部的姓，三位及以上只寫第一作者的姓，姓裡的空格去掉，年份帶原文的 a/b 字尾，例如 Jimenez-2024、Chen-Jiang-2025、Chen-2026a、DaSilva-2025、Anthropic-2025；字母標籤式寫標籤（JYW+24）。
- 作者-年份式、字母標籤式的文獻引用寫成連結 [文字](#cite:鍵)，鍵和參考文獻條目的 id 同一個寫法，例如 [Jimenez et al. (2024)](#cite:Jimenez-2024)；括號裡有幾條就各寫一個連結，方括號留在連結外：[[Jimenez et al., 2024](#cite:Jimenez-2024), [Chen and Jiang, 2025](#cite:Chen-Jiang-2025)]。材料裡指向參考文獻的 [文字](#) 也這樣補上鍵；一處引用被拆成幾個 [文字](#)（作者和年份分開鏈）時合成一個連結。編號式引用照舊寫 [13]，不寫連結。
- 腳註與參考文獻獨立：文獻引用使用 [13]，腳註標記使用 [^13]（13 換成原編號；符號腳註照原符號寫，如 [^*]、[^†]），en/zh 兩邊保持一致，不要混用。材料里程式已按 PDF 標出的 [^…] 照錄在原位。腳註內容單獨輸出 para 塊，加 "role":"footnote","num":"13"（符號腳註寫 "num":"*" 這樣的原符號），page 填腳註所在頁；塊的 en/zh 只放腳註正文，不重複編號。腳註不得放入 references 陣列，也不能當頁尾丟棄。同號文獻與腳註可以同時存在；不確定時保留原標記，不猜。標題、作者、單位裡不寫腳註標記。
- 題註標為 Fig. 或 Figure 的程式碼示例也要按圖保留：輸出帶原圖編號和題注的 figure 塊，按圖塊規則處理裁剪框。
- 其餘程式碼和虛擬碼用 para 塊，en 中用 Markdown 程式碼圍欄包住程式碼，用空格和換行還原原頁縮排，原樣保留符號；題注放在圍欄外。不要輸出 code 或 listing 型別，不要在程式碼裡插句子分界 ‖。原文給它編了號（Listing 3、Algorithm 1）時，這塊加 "role":"listing" 或 "role":"algorithm"，num 填對應編號。
- 看不清的地方寫“[unclear, see page N]”，不要猜。
- 頁首、頁尾、頁碼、arXiv 側邊水印不要輸出。"""

SCHEMA_EN = """輸出格式：只輸出一個 JSON 物件，不要任何別的文字。
{
  "meta": {"title_en": "", "authors": "作者, 用逗號分隔", "affiliation": "", "date": "", "venue": ""},   // 只有包含第 1 頁時才寫
  "references": [{"id": "1", "text": "原文條目"}],             // 本批出現參考文獻列表時才寫
  "blocks": [ ... ]
}
塊（每塊都要 id、type、page；page 是這塊在原 PDF 中開始的頁碼；文字只寫 en，不寫 zh）：
- {"id":"p3-2","type":"para","page":3,"en":"原文（行內數學也寫成 $TeX$）"}   摘要段落加 "role":"abstract"；緊接在公式後的半句（如 where …）加 "cont": true
- {"id":"s2-1","type":"heading","page":2,"level":1或2,"num":"2.1","en":"Independent questions"}   附錄標題加 "appendix": true，摘要標題 num 留空
- {"id":"p2-5","type":"list","page":2,"ordered":true,"items":[{"en":"…"}]}
- {"id":"eq1","type":"math","page":3,"tex":"…","tag":"1"}   沒有編號不寫 tag；多行用 \\begin{aligned}…\\end{aligned}
- {"id":"tab2","type":"table","page":3,"num":"2","head":[["Method","Questions","…"]],"rows":[["MATH","5,000","65.5%\\n(0.7%)"]],"align":"lrr","caption_en":"Table 2: …"}
- {"id":"fig1","type":"figure","page":4,"num":"1","src":"","box":[0.1,0.2,0.9,0.8],"caption_en":"Figure 1: …"}
- {"id":"refs","type":"references","page":10,"en":"References"}
id 規則：段落 p{頁}-{序號}，標題 s{編號，點換成橫線}，公式 eq{編號} 或 eq-p{頁}-{序號}，表 tab{編號}，圖 fig{編號}。
注意 JSON 裡 TeX 的反斜槓要寫兩個（\\\\frac、\\\\text、\\\\bar）。字串裡的英文雙引號要轉義成 \\"。表格和圖按它在原頁上的位置排，不要挪到提到它的段落後面。"""


def structure(ws: Workspace, pages: list[int], engine: str, next_head: str, skip_head: bool = False, peek=(),
              page_text_override: str | dict[int, str] | None = None) -> str:
    see = ""
    if engine == "claude":
        imgs = "、".join(f"extract/page-{n:03d}.jpg" for n in pages)
        see = f"\n先用 Read 工具看原頁圖 {imgs}，以原頁為準核對公式、表格、上下標和閱讀順序（雙欄論文按欄讀）。抽取的文字只作參考。"
    elif engine == "attached":
        see = "\n附上了這幾頁的原頁圖，以原頁為準核對公式、表格和閱讀順序。"
    see += peek_note(engine, pages, list(peek))
    look = ("\n===== 下一頁開頭（本批末句沒說完就只補到那一句結束。後面的新句即使在同一段也歸下一批）=====\n" + next_head) if next_head else ""
    target = langs.of_paper(ws.load("paper").get("meta"))
    lead = _target_prompt(f"你在把一篇學術論文的 PDF 整理成便於閱讀的結構化原文（讀者要直接讀英文，不要翻譯），這次只處理第 {', '.join(map(str, pages))} 頁。{see}", target)
    rules_text = _target_prompt(RULES_EN, target)
    schema_text = _target_prompt(SCHEMA_EN, target)
    if isinstance(page_text_override, dict):
        body_text = _page_texts(ws, pages, overrides=page_text_override)
    elif page_text_override is not None:
        body_text = (
            f"===== 第 {pages[0]} 頁（本頁片段，僅整理這段文字；公式和表格可能是亂的；**粗體**、*斜體*、[文字](#) 內部連結、[^…] 腳註標記按 PDF 標出）=====\n"
            + page_text_override
        )
    else:
        body_text = _page_texts(ws, pages)
    return (lead + "\n\n" + f"{_context(ws, pages, skip_head=skip_head)}\n\n{rules_text}\n\n{schema_text}\n\n"
            + body_text + look)


def todo(blocks: list[dict]) -> dict[str, object]:
    """這些塊裡還沒有中文的地方：{鍵: 英文}。鍵同頁面：塊 id、id#caption、id#序號（表格僅翻譯題注，表頭與單元格保留原文）。"""
    out: dict[str, object] = {}
    for b in blocks:
        t = b.get("type")
        if t in ("para", "heading") and b.get("en") and not b.get("zh"):
            out[b["id"]] = b["en"]
        elif t == "list":
            for i, it in enumerate(b.get("items", [])):
                if it.get("en") and not it.get("zh"):
                    out[f"{b['id']}#{i}"] = it["en"]
        elif t in ("table", "figure"):
            if b.get("caption_en") and not b.get("caption_zh"):
                out[f"{b['id']}#caption"] = b["caption_en"]
    return out


def fill(ws: Workspace, pages: list[int], items: dict[str, object], custom_prompt: str = "") -> str:
    """給已經整理好的原文塊補譯文。"""
    urls = links.ensure(ws)
    records = [link for page in pages for link in urls.get(str(page), [])]
    items = {key: links.insert(value, records) if isinstance(value, str) else value for key, value in items.items()}
    first = 1 in pages
    target = langs.of_paper(ws.load("paper").get("meta"))
    name = langs.prompt_name(target)
    meta = ('  "meta": {"title_zh": "", "short_zh": "' + ("不超過 12 字的短標題" if target in ("zh", "zh-TW") else "不超過 6 個詞的短標題") + '"},   // 論文英文標題：'
            + json.dumps(ws.load("paper").get("meta", {}).get("title_en", ""), ensure_ascii=False) + "\n") if first else ""
    lead = _target_prompt(f"你在把一篇學術論文譯成{name}。原文已經整理成塊，這次只翻譯第 {', '.join(map(str, pages))} 頁上下面這些鍵對應的文字。", target)
    sentence_rule = _target_prompt(f"- 英文裡的 ‖ 是句子分界：譯文在對應的句子交界處也插 ‖，個數和這條英文的一樣。兩句英文在{name}裡要合成一句時，也在合併後最接近的位置插上。", target)
    output_rule = _target_prompt("輸出格式：只輸出一個 JSON 物件，不要任何別的文字。", target)
    glossary = _target_prompt("本批新出現的核心術語", target)
    checks = _target_prompt("原文有問題時才寫", target)
    keys_rule = _target_prompt("下面每個鍵都要有，一個不漏", target)
    tex_rule = _target_prompt("注意 JSON 裡 TeX 的反斜槓要寫兩個（\\\\frac、\\\\text、\\\\bar）。", target)
    content_rule = _target_prompt("要翻譯的內容（鍵 → 英文）：", target)
    return (lead + "\n\n" + f"{_context(ws, pages, new_blocks=False)}\n\n{rules(target, custom_prompt=custom_prompt)}\n"
            + (sentence_rule + "\n" if any(isinstance(v, str) and "‖" in v for v in items.values()) else "") + "\n"
            + output_rule + "\n{\n" + meta +
            '  "glossary": [{"en": "standard error", "zh": "' + ("標準誤差" if target == "zh-TW" else "标准误差" if target == "zh" else name + "譯名") + '"}],   // ' + glossary + '\n'
            '  "checks": [{"anchor": "塊 id", "quote": "譯文裡相關的幾個字（可空）", "title": "一句話：哪裡不對", "body": "具體說明和依據"}],   // ' + checks + '\n'
            '  "zh": {"鍵": "' + name + '譯文", …}   // ' + keys_rule + '\n}\n'
            + tex_rule + ("字串內的中文引號請用「」或『』。" if target == "zh-TW" else "字串裡的中文引號用“”或「」。" if target == "zh" else "字串裡的英文雙引號要轉義。") + "\n\n"
            + content_rule + "\n" + json.dumps(items, ensure_ascii=False, indent=1))
