/* 行內與區塊級標記：$TeX$ / \(TeX\)、**粗體**、*斜體*、`程式碼`、[n] 引用、[Jimenez et al., 2024](#cite:Jimenez-2024) 作者-年份引用，
   以及 [表 3](#tab:3) 這樣指向論文裡圖表、公式、章節的連結。區塊級 Markdown 由 markdown-it 解析，保留前置公式/程式碼/引用保護。 */
(function (PR) {
  "use strict";
  // The tab shell loads this file without util.js.
  PR.esc = PR.esc || ((s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"));
  // 先識別程式碼、完整公式和連結，避免分段、Markdown 和表格的 | 拆壞 TeX。
  // For numeric openers, a dollar introducing another price or following prose is not a close.
  const TOKENS = new RegExp([
    /(?<!\\)(`+)([\s\S]*?)\1/.source,  // i18n-ok
    /(?<!\\)\$\$([\s\S]+?)(?<!\\)\$\$/.source,
    /(?<![\\$])\$(?!\$)((?![0-9])(?:\\\$|[^$])+?|[0-9](?:\\\$|[^$])*?(?<![\s，。；、：（(\u3400-\u9fff])(?=\$(?![0-9])))(?<!\\)\$(?!\$)/.source,
    /(?<!\\)\\\[([\s\S]+?)(?<!\\)\\\]/.source,
    /(?<!\\)\\\(([\s\S]+?)(?<!\\)\\\)/.source,
        // 連結文字不以 [ 開頭：[[A](#cite:…), [B](#cite:…)] 外層的方括號是正文，不是第一個連結的一部分。
    /(?<!\\)\[((?:\\.|[^\[\]\\\n])+)\]\(((?:[^\s()<>]|\([^\s()<>]*\))+)\)/.source,
  ].join("|"), "g");
  const mathCache = new Map();

  function dedentFence(body, text, offset) {
    const lineStart = text.lastIndexOf("\n", offset - 1) + 1;
    const prefix = text.slice(lineStart, offset);
    if (!prefix || !/^(?:[ \t]|>[ \t]*)+$/.test(prefix)) return body;
    const qDepth = (prefix.match(/>/g) || []).length;
    const indentRe = new RegExp("^[ \\t]{1," + prefix.replace(/>/g, " ").length + "}");
    const lines = body.split("\n");
    return lines.map((line, i) => {
      if (i === lines.length - 1 && /^(?:[ \t]|>[ \t]*)*$/.test(line)) return "";
      if (line.startsWith(prefix)) return line.slice(prefix.length);
      if (qDepth) {
        let s = line;
        for (let q = 0; q < qDepth; q++) s = s.replace(/^[ \t]*>[ \t]?/, "");
        return s;
      }
      return line.replace(indentRe, "");
    }).join("\n");
  }

  function tokens(text, blocks) {
    let prefix = "\uE000";
    while (text.includes(prefix)) prefix += "\uE000";
    const values = [];
    const masked = text.replace(TOKENS, (raw, ticks, code, dollarBlock, dollarInline, bracketBlock, parenInline, linkLabel, linkUrl, offset, whole) => {
      if (linkLabel != null) {
        values.push({ raw, text: linkLabel.replace(/\\([\[\]\\])/g, "$1"), link: linkUrl });
        return prefix + (values.length - 1) + "I\uE001";
      }
      const display = ticks ? ticks.length >= 3 && code.includes("\n") : dollarBlock != null || bracketBlock != null;
      let body = ticks ? (display ? code.replace(/^[\w+-]*\r?\n/, "") : code) : dollarBlock ?? dollarInline ?? bracketBlock ?? parenInline;
      if (ticks && display) body = dedentFence(body, whole, offset);
      values.push({ raw, text: body, code: !!ticks, display, at: offset });
      return prefix + (values.length - 1) + (blocks && display ? "B" : "I") + "\uE001";
    });
    return { prefix, text: masked, values, inline: new RegExp(prefix + "(\\d+)I\\uE001", "g"), blocks: new RegExp(prefix + "(\\d+)B\\uE001", "g") };
  }

  const INTERNAL = /^#(fig|tab|eq|sec|alg|lst):(.+)$/;
  function tokenHtml(t, block, opts) {
    if (t.footnote != null) return footnoteAnchor(t.footnote, opts || {});
    if (t.link && /^#b-[\w-]+$/.test(t.link)) return '<a href="' + PR.esc(t.link) + '">' + PR.esc(t.text) + "</a>";
    if (t.link && t.link.startsWith("#")) {
      opts = opts || {};
      if (t.link.startsWith("#cite:")) {
        const ref = opts.cite !== false && PR.citeTarget(t.link.slice(6));
        return ref ? '<a class="cite" data-ref="' + PR.esc(ref) + '">' + PR.esc(t.text) + "</a>" : PR.esc(t.text);
      }
      const m = t.link.match(INTERNAL);
      const target = m && opts.xref !== false && PR.xindex && PR.xindex[m[1]] && PR.xindex[m[1]][m[2]];
      return target ? '<a class="xref" data-kind="' + m[1] + '" data-key="' + PR.esc(m[2]) + '">' + PR.esc(t.text) + "</a>" : PR.esc(t.text);
    }
    if (t.link) {
      if (!/^(https?:\/\/|mailto:)/i.test(t.link) || /[\x00-\x20\x7f]/.test(t.link)) return PR.esc(t.raw);
      try {
        const url = new URL(t.link);
        if (url.protocol !== "mailto:" && !url.hostname) return PR.esc(t.raw);
        return '<a class="external-link" href="' + PR.esc(url.href) + '" target="_blank" rel="noopener noreferrer">' + PR.esc(t.text) + '</a>';
      } catch (e) { return PR.esc(t.raw); }
    }
    if (t.code) return (t.display ? "<pre><code>" : "<code>") + PR.esc(t.text) + (t.display ? "</code></pre>" : "</code>");
    const html = PR.tex(t.display ? t.text.trim() : t.text, t.display);
    return block ? '<div class="eq">' + html + "</div>" : html;
  }

  function restore(s, saved, raw, opts) {
    s = s.replace(saved.inline, (m, i) => raw ? saved.values[i].raw : tokenHtml(saved.values[i], false, opts));
    if (!raw && saved.blocks) s = s.replace(saved.blocks, (m, i) => tokenHtml(saved.values[i], true, opts));
    return s;
  }

  /* A heading keeps its number apart from its text, yet some models repeat it there (num "6", text "6. Conclusion").
     Same rule as easyread/headings.py. */
  PR.headingText = function (num, text) {
    text = String(text || "");
    num = String(num || "").trim().replace(/\.$/, "");
    if (!num) return text;
    // "A" and "I" can also start a title ("A Study of …"), so a lone letter needs punctuation after it
    const gap = /^[A-Za-z]$/.test(num) ? "[.．、:：)]\\s*" : "(?:[.．、:：)]\\s*|\\s+)";  // i18n-ok
    return text.replace(new RegExp("^\\s*(\\**)" + num.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + gap + "(?=[^\\s\\d*.])"), "$1");
  };
  /* "6 Conclusion" for places that show one line of plain text */
  PR.headingLabel = (h) => (h.num ? h.num + " " : "") + PR.plain(PR.headingText(h.num, PR.textFor(h.id) || h.zh || h.en));

  PR.unlink = (text) => String(text || "").replace(/(?<!\\)\[((?:\\.|[^\]\\\n])+)\]\(#[^)\s]*\)/g, (m, words) => words.replace(/\\([\[\]\\])/g, "$1"));

  /* The formulas in a text: [{ tex, raw, at }], at being where raw starts */
  PR.mathOf = (text) => tokens(String(text || ""), false).values.filter((v) => v.link == null && !v.code)
    .map((v) => ({ tex: v.display ? v.text.trim() : v.text, raw: v.raw, at: v.at }));

  PR.tex = function (tex, display) {
    const key = (display ? "D" : "I") + tex;
    if (mathCache.has(key)) return mathCache.get(key);
    let html;
    try {
      html = katex.renderToString(tex, { displayMode: !!display, throwOnError: false, strict: "ignore", trust: false });
    } catch (e) {
      html = '<code title="' + PR.t("公式渲染失敗") + '">' + PR.esc(tex) + "</code>";
    }
    mathCache.set(key, html);
    return html;
  };

  /* A formula inside one line of text: display-only commands would make KaTeX fail there. "" when it cannot be drawn. */
  function lineMath(tex) {
    const html = PR.tex(tex.trim()
      .replace(/\\(?:tag\*?|label)\s*\{[^{}]*\}/g, "")
      .replace(/\\(begin|end)\{(align|gather)\*?\}/g, "\\$1{$2ed}")
      .replace(/\\(?:begin|end)\{equation\*?\}/g, ""), false);
    return html.includes("katex-error") ? "" : html;
  }

  /* 摘要或引文高亮關鍵字，同時安全渲染 LaTeX 數學公式與程式碼。
     The result has no links or blocks, so it fits inside a button. A formula that contains a keyword is marked as a whole. */
  PR.highlightSnippet = function (text, terms, markClass) {
    if (text == null || text === "") return "";
    const cls = markClass || "rw-kw-mark";
    const saved = tokens(String(text), false);
    const list = Array.isArray(terms) ? terms : [terms];
    const valid = list
      .flatMap((t) => (Array.isArray(t) ? t : [t]))
      .map((t) => (t == null ? "" : String(t)).trim())
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)
      .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, (m) => "\\" + m));

    const regex = valid.length ? new RegExp("(" + valid.join("|") + ")", "i") : null;
    const mark = (html) => '<mark class="' + PR.esc(cls) + '">' + html + "</mark>";
    const words = (s) => (regex ? s.split(regex) : [s]).map((p, i) => (i % 2 ? mark(PR.esc(p)) : PR.esc(p))).join("")
      .replace(/&lt;(sup|sub)&gt;((?:(?!&lt;).)*)&lt;\/\1&gt;/gi, (m, tag, inner) => "<" + tag.toLowerCase() + ">" + inner + "</" + tag.toLowerCase() + ">");
    // Split at the placeholders first: a search for "1" must not match the number inside one.
    return saved.text.split(saved.inline).map((part, i) => {
      if (i % 2 === 0) return words(part);
      const token = saved.values[part];
      if (token.link != null) return words(token.text);
      if (token.code) return "<code>" + words(token.text) + "</code>";
      const html = lineMath(token.text);
      if (!html) return words(token.text);
      return regex && regex.test(token.text.replace(/\\[a-zA-Z]+/g, " ")) ? mark(html) : html;
    }).join("");
  };

  // Titles allow math, but preserve literal Markdown punctuation and links.
  PR.titleHtml = function (text) {
    const saved = tokens(String(text == null ? "" : text), false);
    return PR.esc(saved.text)
      .replace(/&lt;(\/?(?:sup|sub))&gt;/gi, (_, tag) => "<" + tag.toLowerCase() + ">")
      .replace(saved.inline, (match, index) => {
        const token = saved.values[index];
        return token.code || token.link ? PR.esc(token.raw) : PR.tex(token.text, false);
      });
  };
  PR.titleText = function (text) {
    return String(text == null ? "" : text)
      .replace(/\$\$([\s\S]+?)\$\$|\$([^$]+)\$|\\\\\[([\s\S]+?)\\\\\]|\\\\\(([^)]*?)\\\\\)/g, (m, block, inline, bracket, paren) => block ?? inline ?? bracket ?? paren ?? m)
      .replace(/\\[a-zA-Z]+(?:\{([^}]*)\})?/g, (m, inner) => inner || "")
      .replace(/<\/?sup>/gi, "")
      .replace(/[{}]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  };

  const superscriptNumber = /^[⁰¹²³⁴⁵⁶⁷⁸⁹]{1,3}/;
  function noteNumber(b) {
    if (b.type !== "para") return "";
    if (b.role === "footnote" && /^\d{1,3}$/.test(String(b.num))) return String(b.num);
    // Older papers used ids such as fn3-1 (the suffix is a sequence, not the note number).
    if (!/^fn(?:\d|[-_])/.test(b.id) && b.role !== "footnote") return "";
    const text = String(b.en || b.zh || "").trimStart();
    return text.match(superscriptNumber)?.[0].normalize("NFKC") ||
      text.match(/^\$\^\{?(\d{1,3})\}?\$/)?.[1] || text.match(/^(\d{1,3})(?!\d)/)?.[1] || "";
  }
  PR.buildFootnoteIndex = function (blocks) {
    const index = { pages: new Map(), all: new Map() };
    const add = (map, key, id) => map.set(key, map.has(key) ? null : id);
    for (const b of blocks || []) {
      const n = noteNumber(b);
      if (!n) continue;
      add(index.pages, b.page + ":" + n, b.id);
      add(index.all, n, b.id);
    }
    PR.footnoteIndex = index;
  };
  PR.footnoteOptions = function (key) {
    const b = (PR.blockById || {})[String(key).split("#")[0]];
    if (!b) return {};
    return { footnotePage: b.page };
  };

  const citeParts = (key) => String(key || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .split(/-+/).map((p) => p.replace(/[^a-z0-9+]/g, "")).filter(Boolean);
  const looseKey = (parts) => (parts.length > 1 && /^\d{4}[a-z]?$/.test(parts[parts.length - 1]) ? parts[0] + "-" + parts[parts.length - 1] : "");
  PR.buildCiteIndex = function (references) {
    const exact = new Map(), loose = new Map();
    for (const r of references || []) {
      const id = String(r.id), parts = citeParts(id), short = looseKey(parts);
      exact.set(parts.join("-"), id);
      if (short) loose.set(short, loose.has(short) ? null : id);
    }
    PR.citeIndex = { exact, loose };
  };
  PR.citeTarget = function (key) {
    const ix = PR.citeIndex, parts = citeParts(key);
    return ix ? ix.exact.get(parts.join("-")) || ix.loose.get(looseKey(parts)) || "" : "";
  };
  PR.refLabel = (id) => (/^\d+[a-z]?$/.test(id) || !/\d{4}[a-z]?$|^r[0-9a-f]{8}$/.test(id) ? "[" + id + "]" : "");

  function citeLinks(s) {
    return s.replace(/\[(\d+(?:\s*[,，–-]\s*\d+)*)\]/g, (m, inner) => {
      const parts = inner.split(/(\s*[,，–-]\s*)/);
      const linked = parts.map((p) => (/^\d+$/.test(p) && PR.refById && PR.refById[p])
        ? '<a class="cite" data-ref="' + p + '">' + p + "</a>" : p).join("");
      return "[" + linked + "]";
    });
  }

  /* AI 回答裡偶爾會帶出段落編號 [p4-5]、[eq7]，換成讀者看得懂的“式 7”“第 4 頁” */
  function blockLabel(s) {
    return s.replace(/\[([a-z]+\d*(?:-[\w-]+)?)\]/g, (m, id) => {
      const b = PR.blockById && PR.blockById[id];
      if (!b) return m;
      return b.type === "math" && b.tag ? PR.t("（式 {tag}）", { tag: b.tag }) : b.page ? PR.t("（第 {page} 頁）", { page: b.page }) : m;
    });
  }

  function xref(kind, key, label) {
    const target = PR.xindex && PR.xindex[kind] && PR.xindex[kind][key];
    return target ? '<a class="xref" data-kind="' + kind + '" data-key="' + PR.esc(key) + '">' + label + "</a>" : label;
  }
  // 已譯論文裡的純文字仍可跳轉；顯式 Markdown 連結、程式碼和公式已經由 tokens 隔開。
  function legacyXrefs(text) {
    text = text.replace(/(?:公式|方程|\bEqs?\.|\bEquations?)\s*[（(]\d+(?:\.\d+)*[）)](?:\s*(?:和|與|与|及|、|或|,|，|and|or)\s*[（(]\d+(?:\.\d+)*[）)])*/gi,
      (m) => m.replace(/[（(](\d+(?:\.\d+)*)[）)]/g, (label, n) => xref("eq", n, label)));
    text = text.replace(/公式\s*(\d+)(?![\d.）)])/g, (m, n) => xref("eq", n, m));
    text = text.replace(/第\s*(\d+(?:\.\d+)*)\s*[節节]/g, (m, n) => xref("sec", n, m));
    text = text.replace(/(?<!列)表\s*(\d+)/g, (m, n) => xref("tab", n, m));
    text = text.replace(/(?:圖|图)\s*(\d+)/g, (m, n) => xref("fig", n, m));
    return text;
  }

  const FOOTNOTE = /(?<!\\)\[\^(\d{1,3}|[*∗†‡§¶]{1,3})\]/g;
  const footnoteNum = (n) => String(n).replace(/∗/g, "*");
  function footnoteAnchor(mark, opts) {
    const n = footnoteNum(mark), ix = PR.footnoteIndex, key = opts.footnotePage + ":" + n;
    const id = ix && (ix.pages.has(key) ? ix.pages.get(key) : ix.all.get(n));
    const label = "<sup>" + n.replace(/\*/g, "&#42;") + "</sup>";
    return id ? '<a class="footnote-ref" href="#b-' + PR.esc(id) + '" data-footnote="b-' + PR.esc(id) + '">' + label + "</a>" : label;
  }

  function maskFootnotes(saved) {
    saved.text = saved.text.replace(FOOTNOTE, (raw, mark) => {
      saved.values.push({ raw, footnote: mark });
      return saved.prefix + (saved.values.length - 1) + "I\uE001";
    });
  }

  function applySuperscriptNotes(saved, opts) {
    // Some older translations have literal superscripts instead of [^n]. Only use a
    // same-page note after prose. Keep standalone powers, units, code and full TeX intact.
    const noteHere = n => PR.footnoteIndex?.pages.get(opts.footnotePage + ":" + n);
    if (opts.footnotePage != null && PR.footnoteIndex) {
      const proseEnd = /(?:[.。！？!?，,；;：:][ \t]*|(?:^|[\s(])[A-Za-z]{3,}|[\u3400-\u9fff]{2,})$/;
      const inProse = (s, i) => proseEnd.test(s.slice(Math.max(0, i - 80), i));
      saved.text = saved.text.replace(saved.inline, (raw, i, at, str) => {
        const token = saved.values[i];
        const n = !token.code && !token.link && !token.display && token.text.match(/^\^(?:\{(\d{1,3})\}|(\d))$/);
        const num = n && (n[1] || n[2]);
        return num && noteHere(num) && inProse(str, at) ? "[^" + num + "]" : raw;
      }).replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, (raw, at, str) => {
        const num = raw.normalize("NFKC");
        return noteHere(num) && inProse(str, at) ? "[^" + num + "]" : raw;
      });
    }
  }

  function renderPlainSegment(chunk, opts) {
    if (!chunk) return "";
    let s = blockLabel(PR.esc(chunk));
    if (opts.xref !== false) s = legacyXrefs(s);
    if (opts.cite !== false) s = citeLinks(s);
    return s;
  }

  function renderPlainText(text, env) {
    const saved = env && env.saved, opts = (env && env.opts) || {};
    if (!saved) return renderPlainSegment(text, opts);
    return text.split(saved.inline).map((part, i) => (i % 2 ? saved.prefix + part + "I\uE001" : renderPlainSegment(part, opts))).join("");
  }

  function prepareBlockMarkdown(saved) {
    let text = saved.text;
    // 中文頓號編號或實心圓點列表（如「1、 第一步」「• 要點」）轉為標準列表語法
    text = text.replace(/^([ \t]*(?:>[ \t]*)*)(\d+)、[ \t]+/gm, "$1$2. ").replace(/^([ \t]*(?:>[ \t]*)*)•[ \t]+/gm, "$1- ");
    // 行間區塊標記（$$...$$、\[...\]、圍欄程式碼塊）佔獨立行，便於在列表/引用內正確成塊
    const blockRe = new RegExp("(" + saved.prefix + "\\d+B\\uE001)", "g");
    return text.split("\n").map((line) => {
      if (!blockRe.test(line)) return line;
      blockRe.lastIndex = 0;
      if (line.includes("|") && !/^\s*\uE000+\d+B\uE001\s*$/.test(line)) return line;
      const listMatch = line.match(/^([ \t]*(?:>[ \t]*)*)((?:[-+*]|\d{1,9}[.)])[ \t]+)/);
      const contPrefix = listMatch
        ? listMatch[1] + " ".repeat(listMatch[2].length)
        : (line.match(/^([ \t]*(?:>[ \t]*)+|[ \t]+)/) || ["", ""])[1];
      const prefixOnlyRe = /^([ \t]*(?:>[ \t]*)*)$/;
      return line.replace(blockRe, (tok, _g, off) => {
        const before = line.slice(0, off);
        const after = line.slice(off + tok.length);
        const needBefore = before.trim() && !prefixOnlyRe.test(before);
        const needAfter = after.trim();
        return (needBefore ? "\n" + contPrefix : "") + tok + (needAfter ? "\n" + contPrefix : "");
      });
    }).join("\n");
  }

  let mdEngine = null;
  function markdown() {
    if (mdEngine) return mdEngine;
    if (!PR.MarkdownIt) return null;
    const md = new PR.MarkdownIt({ html: false, breaks: true, linkify: false });
    md.validateLink = (url) => /^(https?:\/\/|mailto:|#)/i.test(String(url || "").trim());

    const StateInline = md.inline.State;
    if (!StateInline.prototype._erCjkPatched) {
      const origScan = StateInline.prototype.scanDelims;
      const isCjkOrFull = (c) => (c >= 0x2E80 && c <= 0x9FFF) || (c >= 0xAC00 && c <= 0xD7AF) || (c >= 0xF900 && c <= 0xFAFF) || (c >= 0xFF00 && c <= 0xFFEF) || (c >= 0x20000 && c <= 0x2FA1F);
      const isCjkPunct = (c) => (c >= 0x2010 && c <= 0x2027) || (c >= 0x3000 && c <= 0x303F) || (c >= 0xFF01 && c <= 0xFF0F) || (c >= 0xFF1A && c <= 0xFF20) || (c >= 0xFF3B && c <= 0xFF40) || (c >= 0xFF5B && c <= 0xFF65);
      const isSpace = (c) => c === 0x20 || c === 0x09 || c === 0x0A || c === 0x0D || c === 0x3000;
      const codePointBefore = (src, index) => {
        if (index <= 0) return 0x20;
        const c = src.charCodeAt(index - 1);
        if (c >= 0xDC00 && c <= 0xDFFF && index >= 2) {
          const h = src.charCodeAt(index - 2);
          if (h >= 0xD800 && h <= 0xDBFF) return 0x10000 + ((h - 0xD800) << 10) + (c - 0xDC00);
        }
        return c;
      };
      StateInline.prototype.scanDelims = function (start, canSplitWord) {
        const res = origScan.call(this, start, canSplitWord);
        const marker = this.src.charCodeAt(start);
        if (marker !== 0x2A && marker !== 0x5F) return res;
        let pos = start;
        while (pos < this.posMax && this.src.charCodeAt(pos) === marker) pos++;
        const prev = codePointBefore(this.src, start);
        const next = pos < this.posMax ? this.src.codePointAt(pos) : 0x20;
        const prevCjkP = isCjkPunct(prev), nextCjkP = isCjkPunct(next);
        const prevCjk = isCjkOrFull(prev) && !prevCjkP;
        const nextCjk = isCjkOrFull(next) && !nextCjkP;
        if (prevCjk && !isSpace(next) && nextCjkP) res.can_open = true;
        if (nextCjk && !isSpace(prev) && prevCjkP) res.can_close = true;
        if (nextCjkP && !isSpace(prev)) res.can_open = true;
        if (prevCjkP && !isSpace(next)) res.can_close = true;
        if (marker === 0x2A && prevCjk && nextCjk) { res.can_open = true; res.can_close = true; }
        return res;
      };
      StateInline.prototype._erCjkPatched = true;
    }

    md.block.ruler.before("code", "er_block", function (state, startLine, _endLine, silent) {
      const pos = state.bMarks[startLine] + state.tShift[startLine];
      const max = state.eMarks[startLine];
      const line = state.src.slice(pos, max).trim();
      if (!/^\uE000+\d+B\uE001$/.test(line)) return false;
      if (silent) return true;
      const token = state.push("er_block", "", 0);
      token.content = line;
      token.map = [startLine, startLine + 1];
      state.line = startLine + 1;
      return true;
    }, { alt: ["paragraph", "reference", "blockquote", "list"] });

    md.renderer.rules.er_block = (toks, idx) => toks[idx].content + "\n";
    md.renderer.rules.heading_open = (toks, idx, options, _env, self) => {
      toks[idx].attrJoin("class", "md-h");
      return self.renderToken(toks, idx, options);
    };
    md.renderer.rules.table_open = () => '<div class="tbl-wrap"><table class="tbl">\n';
    md.renderer.rules.table_close = () => "</table></div>\n";
    md.renderer.rules.text = (toks, idx, _options, env) => renderPlainText(toks[idx].content, env);

    md.core.ruler.after("inline", "er_task_list", (state) => {
      const toks = state.tokens;
      for (let i = 2; i < toks.length; i++) {
        if (toks[i].type !== "inline" || toks[i - 1].type !== "paragraph_open" || toks[i - 2].type !== "list_item_open") continue;
        const m = toks[i].content.match(/^\[([ xX])\]\s+/);
        if (!m || !toks[i].children || !toks[i].children.length || toks[i].children[0].type !== "text") continue;
        const first = toks[i].children[0];
        if (!/^\[([ xX])\]\s+/.test(first.content)) continue;
        first.content = first.content.replace(/^\[([ xX])\]\s+/, "");
        toks[i - 2].attrJoin("class", "task-list-item");
        const cb = new state.Token("html_inline", "", 0);
        cb.content = '<input type="checkbox" disabled' + (m[1].toLowerCase() === "x" ? " checked" : "") + "> ";
        toks[i].children.unshift(cb);
      }
    });

    mdEngine = md;
    return mdEngine;
  }

  /* 最小兜底：極簡測試環境未載入 markdown-it.js 時保持基礎渲染 */
  function fallbackInline(text, opts) {
    let s = renderPlainSegment(text.replace(/\\\$/g, "$"), opts);
    s = s.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
    return s.replace(/\n/g, "<br>");
  }

  /* 一行/一段文字 -> HTML */
  PR.md = function (text, opts) {
    opts = opts || {};
    text = String(text == null ? "" : text);
    const saved = tokens(text, false);
    applySuperscriptNotes(saved, opts);
    maskFootnotes(saved);
    const md = markdown();
    const html = md ? md.renderInline(saved.text, { saved, opts }) : fallbackInline(saved.text, opts);
    return restore(html, saved, false, opts);
  };

  /* 區塊級 Markdown（AI 對話、頁邊討論、筆記預覽） */
  PR.mdBlocks = function (text, opts) {
    opts = opts || {};
    const src = String(text || "").trim();
    if (!src) return "";
    const saved = tokens(src, true);
    maskFootnotes(saved);
    const md = markdown();
    const html = md
      ? md.render(prepareBlockMarkdown(saved), { saved, opts })
      : saved.text.split(saved.blocks).map((part, i) => (i % 2 ? tokenHtml(saved.values[part], true, opts) :
          part.split(/\n\s*\n/).map((p) => (p.trim() ? "<p>" + fallbackInline(p.trim(), opts) + "</p>" : "")).join(""))).join("");
    return restore(html, saved, false, opts);
  };

  /* 去掉標記的純文字，給目錄、列表摘要用 */
  PR.plain = (text) => {
    const saved = tokens(String(text || ""), false);
    return saved.text.replace(saved.inline, (m, i) => saved.values[i].text).replace(/\*\*|`/g, "");
  };
})(window.PR);
