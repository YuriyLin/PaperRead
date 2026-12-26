/* 把 paper.json 的塊排成正文。譯文優先取「我的修改」，否則取譯者稿。
   只讀原文（不翻譯）整理出來的塊沒有 zh，正文直接排英文；之後翻譯了就地換成中文。 */
(function (PR) {
  "use strict";
  const S = PR.state;

  /* ---------- 譯文取值：key 形如 "s1-p1"、"tab1#caption"、"s1-recs#2" ---------- */
  PR.blockById = {};
  function fields(key) {  // [譯文, 原文]
    const [id, field] = key.split("#");
    const b = PR.blockById[id];
    if (!b) return ["", ""];
    if (field === "caption") return [b.caption_zh || "", b.caption_en || ""];
    if (field != null && /^\d+$/.test(field)) { const it = (Array.isArray(b.items) ? b.items : [])[+field] || {}; return [it.zh || "", it.en || ""]; }
    return [b.zh || "", b.en || ""];
  }
  PR.agentText = function (key) { const [zh, en] = fields(key); return zh || en; };
  /* 這處還沒有譯文、正文排的是英文原文（只讀原文） */
  PR.isEnKey = function (key) { const [zh, en] = fields(key); return !zh && !!en && !PR.editOf(key); };
  PR.hasZh = (b) => !!(b.zh || b.caption_zh || (Array.isArray(b.items) && b.items.some((i) => i && i.zh)));
  PR.editOf = function (key) { const e = (S.reader.edits || {})[key]; return e && e.zh != null ? e : null; };
  PR.textFor = function (key) { const e = PR.editOf(key); return e ? e.zh : PR.agentText(key); };
  PR.isStale = function (key) { const e = PR.editOf(key); return !!(e && e.base && e.base !== PR.hashText(PR.agentText(key))); };
  PR.blockKeys = function (b) {
    if (b.type === "list") return (Array.isArray(b.items) ? b.items : []).map((_, i) => b.id + "#" + i);
    if (b.type === "table" || b.type === "figure") return [b.id + "#caption"];
    if (b.type === "math" || b.type === "references" || b.type === "note") return [];
    return [b.id];
  };

  let missingReferences = null;
  function buildIndex() {
    if (PR.buildFootnoteIndex) PR.buildFootnoteIndex(S.paper.blocks);
    PR.blockById = {};
    PR.xindex = { eq: {}, tab: {}, fig: {}, sec: {}, alg: {}, lst: {} };
    PR.headings = [];
    PR.refById = {};
    PR.order = {};
    (S.paper.references || []).forEach((r) => (PR.refById[String(r.id)] = r));
    PR.buildCiteIndex(S.paper.references);
    (S.paper.blocks || []).forEach((b, i) => {
      if (!b || typeof b !== "object") return;
      PR.blockById[b.id] = b;
      PR.order[b.id] = i;
      if (b.type === "math" && b.tag) PR.xindex.eq[b.tag] = b.id;
      if (b.type === "table" && b.num) PR.xindex.tab[b.num] = b.id;
      if (b.type === "figure" && b.num) PR.xindex.fig[b.num] = b.id;
      if (b.type === "heading" || b.type === "references") { if (b.num) PR.xindex.sec[b.num] = b.id; PR.headings.push(b); }
      if (b.type === "para" && b.num && (b.role === "listing" || b.role === "algorithm")) PR.xindex[b.role === "listing" ? "lst" : "alg"][b.num] = b.id;
    });
    missingReferences = null;
    if ((S.paper.references || []).length && !(S.paper.blocks || []).some((b) => b && b.type === "references")) {
      let id = "__references";
      while (PR.blockById[id]) id += "_";
      missingReferences = { id, type: "references", level: 1, zh: PR.t("參考文獻"), en: "References" };
      PR.blockById[id] = missingReferences;
      PR.headings.push(missingReferences);
    }
  }

  function staleTag(key) { return PR.isStale(key) ? '<button class="stale-tag" data-t="stale" title="' + PR.t("你改過這段之後，譯者稿又更新了") + '">' + PR.t("譯者稿有更新") + "</button>" : ""; }
  // 段落和清單項有句子對齊時一句一個 span（sentences.js），沒有就整段
  const sentMd = (key, side, text) => (PR.sentMd ? PR.sentMd(key, side, text) : PR.md(text, PR.footnoteOptions ? PR.footnoteOptions(key) : undefined));
  function zhDiv(key) {
    const en = PR.isEnKey(key) ? ' lang="en"' : "";
    return '<div class="zh' + (en ? " en-main" : "") + '"' + en + ' data-key="' + PR.esc(key) + '">' + sentMd(key, "zh", PR.textFor(key)) + staleTag(key) + "</div>";
  }
  const enIfZh = (key, text) => (PR.isEnKey(key) ? "" : enDiv(text, key));  // 正文已經是英文了，就不再附一份原文
  function enDiv(text, key) { return text ? '<div class="en" lang="en">' + (key ? sentMd(key, "en", text) : PR.md(text)) + "</div>" : ""; }

  function captionHtml(b) {
    const key = b.id + "#caption";
    const text = PR.textFor(key);
    const m = text.match(/^([^：:]{1,12})[：:]/);
    const opts = PR.footnoteOptions ? PR.footnoteOptions(b.id) : undefined;
    const body = m ? '<span class="label">' + PR.esc(m[1]) + "</span>" + PR.md(text.slice(m[1].length), opts) : PR.md(text, opts);
    const en = PR.isEnKey(key) ? ' lang="en"' : "";
    return '<div class="caption"><div class="zh' + (en ? " en-main" : "") + '"' + en + ' data-key="' + key + '">' + body + staleTag(key) + "</div>" + enIfZh(key, b.caption_en) + "</div>";
  }
  function hasPageImage(page) {
    if (PR.feature && !PR.feature("pages")) return false;
    if (PR.store && PR.store.mode === "static") {
      const rel = "pages/page-" + String(page).padStart(3, "0") + ".webp";
      return !!(PR.state && PR.state.images && PR.state.images[rel]);
    }
    return true;
  }
  PR.hasPageImage = hasPageImage;

  function tableRows(value) {
    if (!Array.isArray(value) || !value.length) return [];
    if (value.every((row) => !Array.isArray(row))) return [value];
    return value.map((row) => (Array.isArray(row) ? row : [row]));
  }
  // Older translations sometimes store a whole table note in the last row's first cell.
  PR.tableParts = function (b) {
    const head = tableRows(b.head), rows = tableRows(b.rows);
    const notes = [];
    let end = rows.length;
    if (head.some((r) => r.length > 1) || rows.some((r) => r.length > 1)) {
      while (end) {
        const row = rows[end - 1], note = String(row[0] ?? "").trim();
        if (!/^(?:\*{1,2})?(?:notes?|注[釋釋]?|備註|備註)\s*[:：.]/i.test(note) ||
            row.slice(1).some((c) => String(c ?? "").trim())) break;
        notes.unshift(note);
        end--;
      }
    }
    // HTML collapses leading ASCII spaces. Preserve row-label indentation in the
    // display copy shared by the reader, the figure/table preview and offline HTML.
    const displayRows = rows.slice(0, end).map((row) => {
      const label = row[0];
      if (typeof label !== "string" || !/^ {2,}\S/.test(label)) return row;
      return [label.replace(/^ +/, (spaces) => "\u00a0".repeat(spaces.length)), ...row.slice(1)];
    });
    return { head, rows: displayRows, notes };
  };
  PR.tableNotesHtml = (notes, b) => notes.map((note) => '<div class="caption table-note">' +
    PR.md(note, PR.footnoteOptions ? PR.footnoteOptions(b.id) : undefined) + "</div>").join("");
  function cell(c, b) {
    const opts = Object.assign({}, PR.footnoteOptions ? PR.footnoteOptions(b.id) : {}, { xref: false, cite: false });
    return PR.md(String(c ?? ""), opts).replace(/<br>(\([^<]*\))/g, '<br><span class="sub">$1</span>');
  }
  const _TEX_WRAP_RE = /\\(?:text|mathrm|mathbf|mathit|operatorname|textbf|textit)\{([^{}]*)\}/g;
  const _FULLWIDTH_RE = /[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]/;
  function _cellVisInfo(raw) {
    const s = String(raw ?? "").trim();
    if (!s || s.includes("\n")) return null;
    const hasMath = /\$[^$\n]+\$/.test(s);
    let vis = s.replace(/\[([^\]\n]+)\]\([^)\n]+\)/g, "$1").replace(/\*\*|__|`/g, "");
    vis = vis.replace(_TEX_WRAP_RE, "$1").replace(_TEX_WRAP_RE, "$1");
    vis = vis.replace(/\\[A-Za-z]+/g, "x").replace(/[$^{}_]/g, "").replace(/\s+/g, " ").trim();
    let w = 0;
    for (const ch of vis) w += _FULLWIDTH_RE.test(ch) ? 2 : 1;
    return { w, hasMath, hasSpace: /\s/.test(vis), words: vis ? vis.split(" ").length : 0 };
  }
  PR.isDataTable = function (rows, colCount) {
    if (colCount >= 5) return true;
    let short = 0, total = 0;
    for (const row of rows || []) {
      for (let i = 1; i < row.length; i++) {
        const s = String(row[i] ?? "").trim();
        if (!s) continue;
        total++;
        const firstLine = s.split("\n")[0];
        const info = _cellVisInfo(firstLine);
        if (info && info.w <= 14) short++;
      }
    }
    return total > 0 && short / total >= 0.5;
  };
  PR.tableCellClass = function (raw, isHead, colIdx, colCount, dataTable) {
    const info = _cellVisInfo(raw);
    if (!info) return "";
    if (!info.hasSpace && info.w <= 14) return "cell-nowrap";
    if (info.hasMath && info.w <= 18 && info.words <= 3) return "cell-nowrap";
    if (!isHead && dataTable && colIdx === 0 && info.w <= 18 && info.words <= 3) return "cell-nowrap";
    return "";
  };
  PR.tableGroupRows = function (rows) {
    const out = new Set();
    if (!Array.isArray(rows) || rows.length < 4) return out;
    const c0 = rows.map((r) => String((r && r[0]) ?? "").trim());
    const c1 = rows.map((r) => String((r && r[1]) ?? "").trim());
    const deltaRe = /^(?:\$?\\?(?:Delta|Sigma|sum)\b|[ΔΣ±])/i;
    const isMod = (r) => /^(?:[\u00a0 ]{2,}\S|(?:w\/o?|with(?:out)?|\+|-|└|├)\s)/i.test(String((r && r[0]) ?? ""));
    if (c0.some((v) => !v) && c0.filter(Boolean).length >= 2) {
      for (let i = 1; i < rows.length; i++) if (c0[i]) out.add(i);
    } else if ((rows[0] || []).length >= 3 && c0.every(Boolean) && c1.some((v) => !v) && c1.filter(Boolean).length >= 2) {
      for (let i = 1; i < rows.length; i++) if (c1[i] || deltaRe.test(c0[i])) out.add(i);
    } else if (rows.some(isMod)) {
      for (let i = 1; i < rows.length; i++) {
        if (!isMod(rows[i]) && (isMod(rows[i - 1]) || (i + 1 < rows.length && isMod(rows[i + 1])))) out.add(i);
      }
    }
    for (let i = 1; i < rows.length; i++) {
      if (deltaRe.test(c0[i]) && !deltaRe.test(c0[i - 1])) out.add(i);
    }
    return out;
  };

  function zoomBtnHtml(b) {
    if (!b) return "";
    const icon = PR.icon ? PR.icon("search", "sm") : '<svg class="i sm" viewBox="0 0 20 20" aria-hidden="true"><path d="M9 15a6 6 0 1 0 0-12 6 6 0 0 0 0 12zM13.5 13.5L17 17"/></svg>';
    const blockAttr = b.id ? ' data-zoom-block="' + PR.esc(b.id) + '"' : "";
    if (b.type === "figure" && b.src) {
      const label = PR.t("放大檢視圖片");
      return '<button type="button" class="fig-zoom-btn" data-zoom-src="' + PR.esc(PR.imageUrl(b.src)) + '"' + blockAttr + ' title="' + PR.esc(label) + '" aria-label="' + PR.esc(label) + '">' + icon + "</button>";
    }
    if (!b.page || !hasPageImage(b.page)) return "";
    const label = PR.t("放大檢視原文第 {n} 頁", { n: b.page });
    return '<button type="button" class="fig-zoom-btn" data-zoom-page="' + b.page + '"' + blockAttr + ' title="' + PR.esc(label) + '" aria-label="' + PR.esc(label) + '">' + icon + "</button>";
  }
  const PRINT_CSS_PX = 4 / 3;
  const CROP_SCALE = 3;
  const FIG_MAX_H = 720;
  const FIG_MIN_W = 24;

  function figureBox(v) {
    return Array.isArray(v) && v.length === 4 && v.every((n) => typeof n === "number" && isFinite(n)) && v[2] > v[0] && v[3] > v[1] ? v : null;
  }

  function figureWidthStyle(b, page) {
    const box = figureBox(b.abox) || figureBox(b.box);
    if (!box || !page.w) return "";
    const fracW = box[2] - box[0];
    // 截圖以 3x DPI 產生，改用原生寬度並由 CSS max-width: 100% 貼合欄寬，避免雙欄圖過小浪費空間
    const minW = Math.round(fracW * page.w * PRINT_CSS_PX);
    let w = Math.round(fracW * page.w * CROP_SCALE);
    if (page.h) {
      const pxH = (box[3] - box[1]) * page.h * CROP_SCALE;
      if (pxH > FIG_MAX_H && pxH > 0) w = Math.max(minW, Math.min(w, Math.round(FIG_MAX_H * (w / pxH))));
    }
    return w >= FIG_MIN_W ? ' style="width:' + Math.min(w, Math.round(page.w * CROP_SCALE)) + 'px"' : "";
  }
  function linkify(t) { return PR.esc(t).replace(/(https?:\/\/[^\s<]+[^\s<.,;)])/g, '<a href="$1" target="_blank" rel="noopener">$1</a>'); }

  const R = {
    heading(b) {
      const tag = (b.level || 1) === 1 ? "h2" : "h3";
      const en = PR.isEnKey(b.id);
      return "<" + tag + ' class="zh' + (en ? ' en-main" lang="en"' : '"') + ' data-key="' + b.id + '">' + (b.num ? '<span class="num">' + PR.esc(b.num) + "</span>" : "") +
        "<span>" + PR.md(PR.headingText(b.num, PR.textFor(b.id)), PR.footnoteOptions ? PR.footnoteOptions(b.id) : undefined) + "</span>" + staleTag(b.id) +
        (b.en && !en ? '<span class="en-title" lang="en">' + PR.md(PR.headingText(b.num, b.en), { cite: false, xref: false }) + "</span>" : "") + "</" + tag + ">";
    },
    para: (b) => (b.role === "footnote" ? '<span class="footnote-label"><sup>' + PR.esc(b.num || "") + "</sup></span>" : "") + zhDiv(b.id) + enIfZh(b.id, b.en),
    list(b) {
      const tag = b.ordered ? "ol" : "ul";
      const items = Array.isArray(b.items) ? b.items : [];
      return "<" + tag + ">" + items.map((it, i) => '<li><div class="list-text">' + zhDiv(b.id + "#" + i) + enIfZh(b.id + "#" + i, it && it.en) + "</div></li>").join("") + "</" + tag + ">";
    },
    math: (b) => '<div class="math-row"><div class="math-body" tabindex="0" role="button" aria-label="' + PR.t("公式，點選可選擇螢光筆或底線") + '">' + PR.tex(b.tex, true) + "</div>" + (b.tag ? '<div class="math-tag">(' + PR.esc(b.tag) + ")</div>" : "") + "</div>",
    table(b) {
      const parts = PR.tableParts(b);
      const colCount = Math.max(0, ...parts.head.map((r) => r.length), ...parts.rows.map((r) => r.length));
      const dataTable = PR.isDataTable(parts.rows, colCount);
      const al = (b.align || "").split("");
      const cellAttrs = (c, isHead, i) => {
        const cls = PR.tableCellClass(c, isHead, i, colCount, dataTable);
        const clsAttr = cls ? ' class="' + cls + '"' : "";
        const stAttr = al[i] ? ' style="text-align:' + ({ l: "left", r: "right", c: "center" }[al[i]] || "left") + '"' : "";
        return clsAttr + stAttr;
      };
      const groups = PR.tableGroupRows(parts.rows);
      const head = parts.head.map((r) => "<tr>" + r.map((c, i) => "<th" + cellAttrs(c, true, i) + ">" + cell(c, b) + "</th>").join("") + "</tr>").join("");
      const rows = parts.rows.map((r, rIdx) => "<tr" + (groups.has(rIdx) ? ' class="tbl-group"' : "") + ">" + r.map((c, i) => "<td" + cellAttrs(c, false, i) + ">" + cell(c, b) + "</td>").join("") + "</tr>").join("");
      const label = PR.t("讓模型重新解析此表格（可輸入提示詞）");
      const reparseBtn = PR.canAsk && PR.canAsk()
        ? '<button type="button" class="tbl-reparse-btn" data-t="reparse-table" title="' + PR.esc(label) + '" aria-label="' + PR.esc(label) + '">' + PR.icon("redo", "sm") + "</button>"
        : "";
      const table = '<div class="table-media"><div class="tbl-wrap"><table class="tbl"><thead>' + head + "</thead><tbody>" + rows + "</tbody></table></div>" + reparseBtn + "</div>";
      return (b.caption_pos === "above" ? captionHtml(b) + table : table + captionHtml(b)) + PR.tableNotesHtml(parts.notes, b);
    },
    figure(b) {
      const available = hasPageImage(b.page);
      const page = b.page && (S.paper.meta || {}).pages ? (S.paper.meta.pages.find((p) => p.n === b.page) || {}) : {};
      const style = figureWidthStyle(b, page);
      const img = b.src ? '<img src="' + PR.esc(PR.imageUrl(b.src)) + '" alt="" loading="lazy"' + style + ">"
        : '<button class="fig-missing"' + (available ? ' data-t="page"' : " disabled") + ">" +
          (available ? PR.t("圖見原文第 {n} 頁（點選檢視）", { n: b.page }) : PR.t("圖見原文第 {n} 頁", { n: b.page })) + "</button>";
      return '<div class="figure-media">' + img + zoomBtnHtml(b) + "</div>" + captionHtml(b);
    },
    note: (b) => '<div class="inline-note"><div class="lbl">' + PR.t("閱讀批註（非原文）") + "</div>" + PR.mdBlocks(b.zh) + "</div>",
    references(b) {
      const refs = (S.paper.references || []).map((r) => {
        const label = PR.refLabel(String(r.id));
        return '<li id="ref-' + PR.esc(r.id) + '"' + (label ? "" : ' class="plain"') + ">" + (label ? '<span class="n">' + PR.esc(label) + "</span>" : "") + "<span>" + linkify(r.text) + "</span></li>";
      }).join("");
      if (!b.zh && b.en) return '<h2 class="zh en-main" lang="en" data-key="' + b.id + '"><span>' + PR.esc(b.en) + '</span></h2><div class="refs"><ol>' + refs + "</ol></div>";
      return '<h2 class="zh" data-key="' + b.id + '"><span>' + PR.esc(b.zh || PR.t("參考文獻")) + '</span><span class="en-title" lang="en">' + PR.esc(b.en || "References") + "</span></h2>" +
        '<div class="refs"><p class="note">' + PR.t("條目保留原文，便於檢索。") + "</p><ol>" + refs + "</ol></div>";
    },
  };

  function blockClass(b) {
    let c = "blk blk-" + b.type;
    if (b.type === "heading") c += " h" + (b.level || 1) + (b.appendix ? " appendix" : "");
    if (b.type === "references") c += " blk-heading h1";
    if (b.cont) c += " cont";
    if (b.role === "abstract") c += " abstract";
    if (b.role === "footnote") c += " footnote";
    return c;
  }
  const edited = (b) => PR.blockKeys(b).some((k) => PR.editOf(k));

  function sectionHtml(b, extraClass, pageMark) {
    return '<section class="' + blockClass(b) + (extraClass || "") + '" id="b-' + PR.esc(b.id) + '" data-id="' + PR.esc(b.id) + '">' +
      (pageMark ? '<button class="pgmark" data-t="page" title="' + PR.t("看原文第 {n} 頁", { n: b.page }) + '">p.' + b.page + "</button>" : "") +
      R[b.type](b) + (edited(b) ? '<span class="edited-dot" title="' + PR.t("這裡有你改過的譯文") + '"></span>' : "") + "</section>";
  }

  function blockErrorHtml(b, error) {
    const id = PR.esc(b && b.id ? b.id : "unknown");
    console.error("PaperRead block render failed", b && b.id, error);
    return '<section class="blk blk-error" id="b-' + id + '" data-id="' + id + '">' +
      '<div class="inline-note"><div class="lbl">' + PR.t("這個區塊無法顯示") + '</div><p>' + PR.t("區塊 {id} 的資料格式有問題，其他內容仍可閱讀。", { id }) + '</p></div></section>';
  }

  /* 線上演示的署名和許可（CC BY 要求寫明出處），網址做成連結 */
  function creditHtml() {
    const c = S.demo && S.demo.credit;
    if (!c) return "";
    const link = (u) => '<a href="' + u + '" target="_blank" rel="noopener">' + u.replace(/^https?:\/\//, "") + "</a>";
    return '<p class="demo-credit">' + PR.esc(c).replace(/https?:\/\/[^\s（）()，。,]+/g, link) + "</p>";
  }

  function headHtml() {
    const m = S.paper.meta || {};
    const tr = S.paper.translation || {};
    const kicker = [m.arxiv, m.venue, m.date].filter(Boolean).map(PR.esc).join("　·　");
    const by = [m.authors, m.affiliation].filter(Boolean).map(PR.esc).join("　·　");
    const pages = (m.pages || []).length, done = (tr.done_pages || []).length, en = (tr.en_pages || []).length;
    const toZh = en && PR.canAsk() && !jobRunning() && (S.job || {}).state !== "confirm" ? '<button class="btn sm line" data-t="translate-en">' + PR.t("翻譯成{lang}", { lang: PR.targetName((S.paper.meta || {}).target || PR.target) }) + "</button>" : "";
    const scope = (en ? "<b>" + PR.t("英文原文") + "</b>　" + (done - en ? PR.t("其中 {n} 頁已譯，", { n: done - en }) : "") + PR.t("{n} 頁沒有翻譯", { n: en }) + toZh
      : "<b>" + PR.t("譯文") + "</b>　" + (pages ? (done >= pages ? PR.t("全文 {n} 頁", { n: pages }) : PR.t("已譯 {done} / {n} 頁", { done, n: pages })) : PR.t("尚未處理"))) +
      (tr.note ? "　" + PR.esc(tr.note) : "") +
      "";
    const editBtn = '<button class="title-edit-btn" data-t="edit-title" title="' + PR.t("編輯翻譯標題（亦可直接按兩下標題）") + '" aria-label="' + PR.t("編輯翻譯標題") + '">' + PR.icon("edit", "sm") + "</button>";
    return '<header class="paper-head" id="b-head" data-id="head">' + (kicker ? '<div class="kicker">' + kicker + "</div>" : "") +
      '<h1 data-title-key="title_zh" title="' + PR.t("按兩下可編輯翻譯標題") + '"><span class="title-text">' + (PR.titleHtml ? PR.titleHtml(m.title_zh || m.title_en || PR.t("（正在識別標題）")) : PR.esc(m.title_zh || m.title_en || PR.t("（正在識別標題）"))) + "</span>" + editBtn + "</h1>" +
      (m.title_zh && m.title_en && m.title_zh !== m.title_en ? '<p class="title-en" lang="' + (m.target === "en" ? "" : "en") + '" data-title-key="title_en">' + (PR.titleHtml ? PR.titleHtml(m.title_en) : PR.esc(m.title_en)) + "</p>" : "") +
      (by ? '<p class="byline">' + by + "</p>" : "") + '<p class="scope">' + scope + "</p>" + creditHtml() + "</header>";
  }

  PR.renderPaperHead = function () {
    const head = PR.$("#b-head");
    if (!head) return;
    head.outerHTML = headHtml();
    PR.applyReadingLanguage && PR.applyReadingLanguage();
  };

  /* 還沒譯的頁：放原頁圖，邊譯邊讀 */
  function origFig(p) {
    const label = PR.t("原文第 {n} 頁", { n: p.n });
    const zoom = '<button type="button" class="btn sm" data-zoom-page="' + p.n + '">' +
      PR.icon("search", "sm") + PR.t("放大 PDF") + '</button>';
    return '<figure class="orig-page" id="orig-' + p.n + '"><figcaption>' + label + zoom +
      '</figcaption><img loading="lazy" src="' + PR.imageUrl(p.img) + '" alt="' + label + '"></figure>';
  }
  const failedOf = () => ((S.job || {}).state === "partial" && S.job.failed) || {};
  const jobRunning = () => ["queued", "running"].includes((S.job || {}).state);
  const reading = () => !!((S.job || {}).read || ((S.paper.translation || {}).en_pages || []).length);  // 這篇是隻讀原文

  /* 中間漏掉的頁（多半是譯失敗了）：就地放原頁，給重試 */
  function gapHtml(pages) {
    const failed = failedOf();
    const bad = pages.filter((p) => failed[p.n]);
    const running = ["queued", "running"].includes((S.job || {}).state);
    const label = pages.length > 1 ? PR.t("第 {a}–{b} 頁", { a: pages[0].n, b: pages[pages.length - 1].n }) : PR.t("第 {n} 頁", { n: pages[0].n });
    let ctxTip = "";
    if (bad.length) {
      const err = failed[bad[0].n] || "";
      if (/exceeds (?:the )?available context|context length|context size|context_length/i.test(err)) {
        ctxTip = '<div class="pending-tip">' + PR.t("提示：請求超出模型上下文視窗。建議在 config.json 將 batch_pages 改為 1（改為每次只譯 1 頁），或在本機模型中調大 context size / num_ctx。") + '</div>';
      }
    }
    const head = bad.length ? (reading() ? PR.t("{label}整理失敗：", { label }) : PR.t("{label}翻譯失敗：", { label })) + PR.esc(failed[bad[0].n]) + (PR.canAsk() && !running ? '<button class="btn sm line" data-t="retry-failed">' + PR.t("重試") + "</button>" : "") + ctxTip
      : running ? (reading() ? PR.t("{label}還在排隊整理，先放原頁。", { label }) : PR.t("{label}還在排隊翻譯，先放原頁。", { label }))
      : reading() ? PR.t("{label}還沒整理，先放原頁。", { label }) : PR.t("{label}還沒有譯文，先放原頁。", { label });
    return '<div class="pending-pages gap"><div class="pending' + (bad.length ? " bad" : "") + '">' + head + "</div>" + pages.map(origFig).join("") + "</div>";
  }

  function pendingHtml(lastPage) {
    const m = S.paper.meta || {};
    const done = new Set((S.paper.translation || {}).done_pages || []);
    const miss = (m.pages || []).filter((p) => !done.has(p.n) && p.n > lastPage);
    if (!(m.pages || []).length) return '<div class="pending"><span class="spin"></span> ' + PR.t("正在產生原頁影像、擷取文字…") + "</div>";
    if (!miss.length) return "";
    const job = S.job || {};
    const running = ["queued", "running"].includes(job.state);
    const nFailed = miss.filter((p) => failedOf()[p.n]).length;
    const jobMsg = PR.formatJobMessage ? PR.formatJobMessage(job) : (job.message || PR.t("翻譯中"));
    const head = job.state === "confirm" ? PR.t("等待確認期間，仍可閱讀原頁。") : running ? '<span class="spin"></span> ' + PR.esc(jobMsg) + (job.total ? PR.t("（{done}/{total} 頁）", { done: job.done, total: job.total }) : "") + '<span class="hint">' + PR.t("譯好的頁會自動出現在這裡") + (PR.usageShort(job.usage) ? " · " + PR.esc(PR.usageShort(job.usage)) : "") + "</span>"
      : reading() ? PR.t("下面 {n} 頁還沒整理，先放原頁。", { n: miss.length }) + (nFailed ? PR.t("其中 {n} 頁上次整理失敗。", { n: nFailed }) : "") +
        (PR.canAsk() && job.state !== "error" ? '<button class="btn sm line" data-t="read-rest">' + PR.t("整理剩下的頁") + "</button>" : "")
      : PR.t("下面 {n} 頁還沒有譯文，先放原頁。", { n: miss.length }) + (nFailed ? PR.t("其中 {n} 頁上次翻譯失敗。", { n: nFailed }) : "") +
        (PR.canAsk() ? '<button class="btn sm line" data-t="translate-rest">' + PR.t("翻譯剩下的頁") + "</button>" : "");
    const errText = job.error || (job.message ? (PR.formatJobMessage ? PR.formatJobMessage(job.message) : job.message) : "");
    const recovery = job.read && job.state === "error" && PR.store.mode === "server"
      ? '<div class="err">' + PR.esc(errText) + '</div><p class="hint">' + PR.t("整理原文需要可用模型。請檢查模型設定後重試；重試使用目前翻譯模型，已整理的內容會保留。") +
        '</p><button class="btn sm line" data-t="model-settings">' + PR.t("模型設定") + '</button> <button class="btn sm accent" data-t="read-rest">' + PR.t("重試整理原文") + "</button>"
      : "";
    return '<div class="pending-pages"><div class="pending">' + head + recovery + "</div>" + miss.map(origFig).join("") + "</div>";
  }

  PR.renderPaper = function () {
    buildIndex();
    let html = headHtml() + (PR.store.mode === "server" ? PR.pageCapHtml(S.job) : ""), appendixSeen = false, lastPage = 0;
    const done = new Set((S.paper.translation || {}).done_pages || []);
    const allPages = (S.paper.meta || {}).pages || [];
    for (const raw of S.paper.blocks || []) {
      const b = raw && typeof raw === "object" ? raw : null;
      if (!b || !R[b.type]) continue;
      if (b.page && b.page > lastPage + 1) {
        const gap = allPages.filter((p) => p.n > lastPage && p.n < b.page && !done.has(p.n));
        if (gap.length) html += gapHtml(gap);
      }
      let extra = "";
      if (b.appendix && !appendixSeen) { extra = " appendix-start"; appendixSeen = true; }
      const mark = b.page && b.page > lastPage;
      if (b.page) lastPage = Math.max(lastPage, b.page);
      try {
        html += sectionHtml(b, extra, mark);
      } catch (error) {
        html += blockErrorHtml(b, error);
      }
    }
    if (missingReferences) html += sectionHtml(missingReferences, "", false);
    PR.$("#paper").innerHTML = html + pendingHtml(lastPage);
    // 一段譯文都沒有（只讀原文）：頂欄的「譯文 / 對照」沒意義，藏起來
    document.body.classList.toggle("en-only", (S.paper.blocks || []).length > 0 && !(S.paper.blocks || []).some((b) => b && PR.hasZh(b)));
    // 譯文語言決定正文字型（base.css 按 data-target 換字型）；1.3 以前譯的論文沒記語言，都是中文
    const target = (S.paper.meta || {}).target || ((S.paper.blocks || []).some((b) => b && PR.hasZh(b)) ? "zh" : PR.target);
    document.documentElement.dataset.target = target;
    const paperEl = document.getElementById("paper");
    if (paperEl) paperEl.lang = target === "zh" ? "zh-CN" : target;  // 讓瀏覽器選對日文、韓文字形，西文能斷詞
    PR.emit("rendered");
  };

  /* 只重排一個塊（編輯儲存後用），不動別的塊 */
  PR.renderBlock = function (id) {
    const b = PR.blockById[id];
    const node = document.getElementById("b-" + id);
    if (!b || !node || !R[b.type]) return;
    const fresh = document.createElement("div");
    try {
      fresh.innerHTML = sectionHtml(b, node.classList.contains("appendix-start") ? " appendix-start" : "", !!node.querySelector(":scope > .pgmark"));
    } catch (error) {
      fresh.innerHTML = blockErrorHtml(b, error);
    }
    const nn = fresh.firstChild;
    ["show-en", "notes-open", "current"].forEach((c) => node.classList.contains(c) && nn.classList.add(c));
    node.replaceWith(nn);
    PR.emit("block-rendered", id);
  };

  /* 內文寬度放不下的長公式、寬表格：先縮小字級，再不行才橫向捲動。
     公式原本多寬只和字級、字型有關，量一次記下來；開關側欄、改視窗大小隻是內文寬度變了，不用再把幾百個公式復原重量一遍
     （復原再量要整頁重排，長論文一兩百毫秒，點「原頁」「筆記」會明顯頓一下）。 */
  // 記的是 { w, over }：over 為真時 w 是放不下時量到的真實寬度；為假時只知道「寬 w 的內文寬度放得下」，內文寬度變窄得重量
  const natural = new WeakMap();
  let typeface = "";
  PR.fitWide = function (scope, remeasure) {  // remeasure：字型剛載入完這類，量過的也不作數
    const paper = PR.$("#paper");
    const cs = getComputedStyle(paper);
    const tf = cs.fontSize + "|" + cs.fontFamily;
    const fresh = remeasure || tf !== typeface;
    typeface = tf;
    const boxes = PR.$$(".math-body, .tbl-wrap", fresh ? paper : scope || paper).filter((box) => box.firstElementChild);
    const avail = boxes.map((box) => box.clientWidth);
    const todo = boxes.filter((box, i) => {
      const n = !fresh && natural.get(box.firstElementChild);
      return !n || !n.w || (!n.over && avail[i] < n.w - 1);  // w 為 0：上次量時藏著（比如對照模式的英文）
    });
    // 要重量的：先全部復原、再一起量、最後一起改，邊改邊量會讓瀏覽器每個公式都重排一次整頁
    todo.forEach((box) => { box.firstElementChild.style.fontSize = ""; });
    todo.forEach((box) => {
      const need = box.firstElementChild.scrollWidth, w = box.clientWidth;
      natural.set(box.firstElementChild, need > w + 1 ? { w: need, over: true } : { w, over: false });
    });
    const floor = window.innerWidth < 760 ? 0.58 : 0.72;
    boxes.forEach((box, i) => {
      const n = natural.get(box.firstElementChild);
      let size = "";
      if (n.over && n.w > avail[i] + 1) {
        const r = Math.max(floor, avail[i] / n.w) * 0.99;
        size = box.classList.contains("tbl-wrap") ? (0.86 * r).toFixed(3) + "em" : (r * 100).toFixed(1) + "%";
      }
      if (box.firstElementChild.style.fontSize !== size) box.firstElementChild.style.fontSize = size;
    });
  };
  PR.on("rendered", () => PR.fitWide());
  PR.on("block-rendered", (id) => PR.fitWide(document.getElementById("b-" + id)));

  /* 僅更新頁頭、頁數上限提示與頁尾待譯狀態，不動已渲染的正文段落 */
  PR.renderPendingState = function () {
    const paper = PR.$("#paper");
    if (!paper) return;
    PR.renderPaperHead();
    if (PR.store && PR.store.mode === "server" && PR.pageCapHtml) {
      const capHtml = PR.pageCapHtml(S.job);
      const oldCap = paper.querySelector(":scope > .page-cap");
      if (capHtml) {
        const wrap = document.createElement("div");
        wrap.innerHTML = capHtml;
        if (oldCap) oldCap.replaceWith(wrap.firstChild);
        else {
          const head = paper.querySelector("#b-head");
          if (head) head.insertAdjacentElement("afterend", wrap.firstChild);
        }
      } else if (oldCap) oldCap.remove();
    }
    let lastPage = 0;
    for (const raw of S.paper.blocks || []) if (raw && raw.page) lastPage = Math.max(lastPage, raw.page);
    const tailHtml = pendingHtml(lastPage);
    const oldTail = paper.querySelector(":scope > .pending-pages:not(.gap), :scope > .pending");
    if (tailHtml) {
      const wrap = document.createElement("div");
      wrap.innerHTML = tailHtml;
      if (oldTail) oldTail.replaceWith(wrap.firstChild);
      else paper.insertAdjacentElement("beforeend", wrap.firstChild);
    } else if (oldTail) oldTail.remove();
    PR.emit("pending-pages");
  };

  /* 保持閱讀位置不動地整頁重排，並保留已測量高度與展開狀態 */
  PR.rerenderKeepingPlace = function () {
    const anchor = PR.readingBlock && PR.readingBlock();
    const node = anchor && document.getElementById("b-" + anchor);
    const before = node ? node.getBoundingClientRect().top : 0;
    const heights = new Map();
    const states = new Map();
    for (const el of PR.$$("#paper > .blk[data-id]")) {
      const id = el.dataset.id;
      if (el.offsetHeight > 0) heights.set(id, el.offsetHeight);
      const cls = ["show-en", "notes-open", "current"].filter((c) => el.classList.contains(c));
      if (cls.length) states.set(id, cls);
    }
    PR.renderPaper();
    for (const el of PR.$$("#paper > .blk[data-id]")) {
      const id = el.dataset.id;
      const h = heights.get(id);
      if (h) el.style.containIntrinsicSize = "auto " + h + "px";
      const cls = states.get(id);
      if (cls) cls.forEach((c) => el.classList.add(c));
    }
    const after = anchor && document.getElementById("b-" + anchor);
    if (after) window.scrollBy(0, after.getBoundingClientRect().top - before);
  };
})(window.PR);
