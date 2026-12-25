/* Formula lens: point at a symbol to see what it means and where else the paper uses it, and unfold a formula
   into its parts right below it.
   - Which symbols a formula has comes from formula-symbols.js; what they mean comes from symbols.json, written by the
     background job in easyread/formula_symbols.py. The reader's own wording (reader.json, symbol_note) wins over it.
   - One letter can mean different things in different parts of a paper: each meaning counts from the passage that
     introduces it until the next one, and highlighting, stepping and own wording stay within that stretch.
   - Without any generated data the paper's own sentences are quoted, so the lens also works offline. */
(function (PR) {
  "use strict";
  const S = PR.state, F = PR.formulaSymbols;
  const HOVER_MS = 350, MAX_SYMBOLS = 240, MAX_ANCHORS = 4, MAX_DEFINITIONS = 6;
  const enabled = () => PR.feature("formulaLens");
  const canRun = () => PR.canAsk() && enabled();

  /* ---------- where the paper mentions a symbol ---------- */
  const AFTER = /^(?:(?:\s*(?:,\s*(?:and|or)|,|、|，|and|or|和|與|与|及|或)\s*|\s+)?\u0001+(?!\u0001))*\s*(?:(?:is|are|be|denotes?|represents?|refers? to|indicates?|stands? for|means?)\b|(?:則|则|分別|分别)?(?:表示|代表|為|为|是|指|即))/i;  // i18n-ok
  const BEFORE = /(?:\b(?:where|let|denoted? (?:as|by)|defined as|called|define|dimensions?|size|length)|其中|記為|记为|設|设|令|(?:維度|维度|大小|長度|长度|數量|数量)(?:為|为|是)?)[，,：:]?\s*$/i;  // i18n-ok
  const NOUN = /\b(?:the|an?|our)\s+(?:[\w-]+\s+){1,4}$/i;
  const ABBR = /(?:\b(?:e\.g|i\.e|et al|cf|vs|resp|w\.r\.t|Figs?|Eqs?|Secs?|Tabs?|Refs?|No)|\b[A-Z])\.$/;
  const readings = new Map();

  // \u0001 stands for a formula, so "W_Q, W_K and W_V are projections" explains all three.
  // Each run is taken whole ((?!\u0001)): a long formula must not make the match backtrack
  /* Every formula in a text: its symbols, the sentence around it, and how much that sentence looks like a definition */
  function read(text) {
    text = String(text || "");
    if (!text.includes("$") && !text.includes("\\(")) return [];
    if (readings.has(text)) return readings.get(text);
    const found = PR.mathOf(text);
    let mask = text;
    for (const m of found) mask = mask.slice(0, m.at) + "\u0001".repeat(m.raw.length) + mask.slice(m.at + m.raw.length);
    const ends = [0];
    for (const m of mask.matchAll(/[.!?](?=\s)|[。！？‖\n]/g)) if (!ABBR.test(mask.slice(Math.max(0, m.index - 8), m.index + 1))) ends.push(m.index + 1);
    ends.push(text.length);
    const out = found.map((m) => {
      const n = ends.findIndex((e) => e > m.at), from = ends[Math.max(0, n - 1)], to = n < 0 ? text.length : ends[n];
      const before = mask.slice(from, m.at), after = mask.slice(m.at + m.raw.length, to);
      return { keys: new Set(F.scan(m.tex).map((s) => s.key)), tex: m.tex, sentence: text.slice(from, to).replace(/‖/g, "").trim(),
        score: AFTER.test(after) ? 3 : BEFORE.test(before) ? 2 : NOUN.test(before) ? 1 : 0 };
    });
    readings.set(text, out);
    return out;
  }

  /* Both languages by default: a symbol is often plain text in one of them and a formula in the other */
  function textsOf(b, shown) {
    if (!b || b.type === "math" || b.type === "references" || b.type === "note") return [];
    const zh = PR.blockKeys(b).map(PR.textFor);
    if (shown && PR.hasZh(b) && !PR.originalFirst()) return zh;
    const en = b.type === "list" ? (Array.isArray(b.items) ? b.items : []).map((i) => i && i.en) : [b.en || b.caption_en];
    if (shown) return en.some(Boolean) ? en : zh;
    return [...en, ...zh, ...(b.type === "table" ? [b.head, b.rows].flat(3).filter((c) => typeof c === "string") : [])];
  }

  /* Map key → { key, tex, blocks: [ids in reading order], display: number of displayed formulas } */
  function buildIndex(blocks) {
    const map = new Map();
    const add = (b, tex, display) => F.scan(tex).forEach((s) => {
      let e = map.get(s.key);
      if (!e) map.set(s.key, (e = { key: s.key, tex: s.tex, blocks: [], display: 0 }));
      if (e.blocks[e.blocks.length - 1] !== b.id) { e.blocks.push(b.id); if (display) e.display++; }
    });
    for (const b of blocks || []) {
      if (!b || typeof b !== "object") continue;
      if (b.type === "math") add(b, b.tex, true);
      else for (const text of textsOf(b)) for (const m of read(text)) add(b, m.tex, false);
    }
    return map;
  }
  let index = new Map(), order = new Map(), section = new Map();
  function survey(blocks) {
    order = new Map(); section = new Map();
    let n = 0;
    (blocks || []).forEach((b, i) => { if (!b || typeof b !== "object") return; if (b.type === "heading") n++; order.set(b.id, i); section.set(b.id, n); });
  }

  /* The sentence that explains a symbol best, in the language on screen; near a given block, the one in its own section */
  function mention(key, shown, at) {
    let best = null, near = null;
    for (const id of (index.get(key) || { blocks: [] }).blocks) {
      for (const text of textsOf(PR.blockById[id], shown)) for (const m of read(text)) {
        if (!m.keys.has(key)) continue;
        const hit = { id, sentence: m.sentence, score: m.score };
        if (!best || m.score > best.score) best = hit;
        if (m.score >= 2 && section.has(at) && section.get(id) === section.get(at) &&
          (!near || m.score > near.score || (m.score === near.score && order.get(id) <= order.get(at)))) near = hit;
      }
    }
    return near || best;
  }

  /* ---------- what a symbol means ---------- */
  // x_i, x_j and x_n are one notation with different running indices; d_k and d_v are not
  const family = (key) => key.replace(/_\{[ijklmnt]\}/, "_{·}");
  let known = { from: null };
  const CONTINUES = /^\s*(?:[a-z]|(?:Where|Here|With|In which)\b|其中|此處|此处|這裡|这里)/;  // i18n-ok
  /* Where a meaning starts: at the passage that introduces it, or at the formulas right above when it goes on from them ("where s is …") */
  function startOf(id) {
    const blocks = S.paper.blocks || [];
    let n = order.has(id) ? order.get(id) : -1;
    if (n > 0 && CONTINUES.test(blocks[n].en || blocks[n].zh || "")) while (n > 0 && blocks[n - 1] && blocks[n - 1].type === "math") n--;
    return n;
  }
  /* All meanings of a symbol in reading order. The first counts from the beginning of the paper. */
  function senses(key) {
    const data = S.symbols || {};
    if (known.from !== data) {
      known = { from: data, exact: new Map(), family: new Map() };
      for (const s of data.symbols || []) {
        if (!known.exact.has(s.key)) known.exact.set(s.key, []);
        known.exact.get(s.key).push(s);
        if (!known.family.has(family(s.key))) known.family.set(family(s.key), known.exact.get(s.key));
      }
    }
    const notes = S.reader.symbol_notes || {}, own = (k) => (notes[k] || {}).text || "";
    const list = (known.exact.get(key) || known.family.get(family(key)) || []).map((entry) => ({ entry, from: entry.anchor || "", start: startOf(entry.anchor) })).sort((a, b) => a.start - b.start);
    if (!list.length) list.push({ entry: null, from: "" });
    list[0].start = -1;
    // Own wording for a later meaning stays even when a new lookup no longer finds that meaning
    for (const k of Object.keys(notes)) {
      const from = k.startsWith(key + "@") ? k.slice(key.length + 1) : "";
      if (from && own(k) && order.has(from) && !list.some((s) => s.from === from)) list.push({ entry: null, from, start: startOf(from) });
    }
    list.sort((a, b) => a.start - b.start);
    list.forEach((s, n) => {
      const scoped = key + "@" + s.from;
      s.note = n && s.from ? scoped : !own(key) && s.from && own(scoped) ? scoped : key;
      const text = own(s.note);
      s.scope = n ? s.from : "";
      s.own = !!text;
      s.meaning = text || (s.entry ? s.entry.meaning : "");
      s.inferred = !text && !!s.entry && s.entry.inferred;
      s.sibling = !text && s.entry && s.entry.key !== key ? s.entry.tex : "";
    });
    return list;
  }
  /* The meaning that holds in a block; without a block, the first one there is */
  function senseAt(list, at) {
    if (!order.has(at)) return list.find((s) => s.meaning) || list[0];
    return list.filter((s) => s.start <= order.get(at)).pop() || list[0];
  }
  function lookup(key, at) {
    const s = senseAt(senses(key), at);
    return s.meaning ? s : null;
  }
  /* The blocks in which the symbol means the same as in this one */
  function sameSense(key, at) {
    const blocks = (index.get(key) || { blocks: [] }).blocks, list = senses(key);
    if (list.length < 2 || !order.has(at)) return blocks;
    const here = senseAt(list, at);
    return blocks.filter((id) => senseAt(list, id) === here);
  }
  const wasAsked = (key) => ((S.symbols || {}).asked || []).some((k) => k === key || family(k) === family(key));

  /* ---------- the background job ---------- */
  const jobs = new Map(), errors = new Map();
  const live = (scope, id) => [...jobs.values()].find((j) => (scope ? j.scope === scope && (!id || j.key === id) : true));
  const busyFor = (id) => live("paper") || live("equation", id);

  const unasked = () => [...index.values()].filter((e) => !lookup(e.key) && !wasAsked(e.key));
  const explained = (b) => { const eq = ((S.symbols || {}).equations || {})[b.id]; return !!eq && eq.tex === b.tex; };
  /* One formula, or the whole paper: what is still missing, or everything again */
  function requestFor(id, again) {
    let list = again ? [...index.values()] : unasked();
    if (id) {
      const mine = new Set(F.scan(PR.blockById[id].tex).map((s) => s.key));
      list = [...index.values()].filter((e) => mine.has(e.key) && !lookup(e.key));
    }
    const seen = new Set();
    list = list.filter((e) => !seen.has(family(e.key)) && seen.add(family(e.key)));
    if (list.length > MAX_SYMBOLS) {
      const top = new Set(list.slice().sort((a, b) => b.display - a.display || b.blocks.length - a.blocks.length).slice(0, MAX_SYMBOLS));
      list = list.filter((e) => top.has(e));
    }
    const symbols = list.map((e) => {
      const rated = e.blocks.map((b, n) => ({ b, n, score: Math.max(0, ...textsOf(PR.blockById[b]).flatMap((t) => read(t).filter((m) => m.keys.has(e.key)).map((m) => m.score))) }));
      rated.sort((x, y) => y.score - x.score || x.n - y.n);
      // Definitions from different sections first: the symbol may stand for something else there
      const met = new Set(), picked = rated.filter((r) => r.score >= 2 && !met.has(section.get(r.b)) && met.add(section.get(r.b))).slice(0, MAX_DEFINITIONS);
      for (const r of rated) if (picked.length < MAX_ANCHORS && !picked.includes(r)) picked.push(r);
      const anchors = picked.sort((x, y) => x.n - y.n).map((x) => x.b);
      return { key: e.key, tex: e.tex, anchors };
    });
    const equations = id ? [id] : (S.paper.blocks || []).filter((b) => b && b.type === "math" && (again || !explained(b))).map((b) => b.id);
    return { scope: id ? "equation" : "paper", key: id || "", symbols, equations, replace: !!again };
  }
  async function run(id, again) {
    if (id ? busyFor(id) : live("paper")) return;
    errors.delete(id || "");
    try { await PR.ask("formula-symbols", requestFor(id, again)); }
    catch (e) { errors.set(id || "", e.message); update(); }
  }
  const mineJob = (j) => j && j.kind === "formula-symbols";
  const track = (j) => { if (mineJob(j)) { jobs.set(j.id, j); update(); } };
  PR.on("job-started", track);
  PR.on("job-progress", (j) => {
    const old = jobs.get(j.id);
    if (!old || old.state !== j.state || old.done !== j.done || old.total !== j.total || old.message !== j.message) track(j);
  });
  PR.on("job-finished", (j) => {
    if (!mineJob(j)) return;
    jobs.delete(j.id);
    if (j.state === "error") { errors.set(j.key || "", j.message); PR.toast(PR.t("符號整理失敗：{msg}", { msg: PR.esc(j.message) })); }
    else if (j.state === "done" && j.scope === "paper") PR.toast(PR.t("符號整理好了，指著公式裡的符號就能看說明"));
    update();
  });
  const jobText = (j) => (j.message === PR.t("正在取消") ? j.message : j.state === "queued" ? PR.t("排隊中") : PR.t("正在整理") + (j.total > 1 ? " " + j.done + "/" + j.total : ""));
  const jobHtml = (j) => '<span class="lens-busy" role="status"><span class="spin"></span>' + PR.esc(jobText(j)) + '</span><button type="button" class="btn sm" data-lens="cancel" data-job="' + PR.esc(j.id) + '">' + PR.t("取消") + "</button>";
  const errorHtml = (id) => (errors.has(id) ? '<p class="lens-error" role="alert">' + PR.t("沒有整理成功：{msg}", { msg: PR.esc(errors.get(id)) }) + "</p>" : "");

  /* ---------- symbols on the page ---------- */
  const decorated = new WeakSet();
  function decorate(node) {
    if (decorated.has(node)) return;
    decorated.add(node);
    const source = node.querySelector('annotation[encoding="application/x-tex"]'), visible = node.querySelector(".katex-html");
    if (!source || !visible) return;
    const { symbols, glyphs } = F.analyze(source.textContent, !!node.closest(".katex-display"));
    if (!glyphs) return;
    const walker = document.createTreeWalker(visible, NodeFilter.SHOW_TEXT), leaves = [];
    for (let n; (n = walker.nextNode());) leaves.push(n);
    if (leaves.length !== glyphs.length || leaves.some((n, i) => n.data !== glyphs[i].text)) return;
    leaves.forEach((n, i) => { if (glyphs[i].symbol >= 0) n.parentElement.dataset.sym = symbols[glyphs[i].symbol].key; });
  }
  const decorateAll = () => PR.$$("#paper .katex").forEach(decorate);
  let warmT = null;
  function warm() {  // prepare in small slices so that scrolling stays smooth on papers full of formulas
    clearTimeout(warmT);
    const queue = PR.$$("#paper .katex").filter((n) => !decorated.has(n));
    const step = () => { const until = performance.now() + 8; while (queue.length && performance.now() < until) decorate(queue.pop()); if (queue.length) warmT = setTimeout(step, 40); };
    warmT = setTimeout(step, 400);
  }

  const glyphsOf = (key, scope) => PR.$$('[data-sym="' + key.replace(/["\\]/g, "\\$&") + '"]', scope || PR.$("#paper"));
  function light(key, at) {
    PR.$$(".lens-on").forEach((n) => n.classList.remove("lens-on"));
    if (!key) return;
    decorateAll();
    const all = (index.get(key) || { blocks: [] }).blocks, mine = new Set(sameSense(key, at));
    glyphsOf(key).forEach((n) => {
      const host = n.closest(".blk");
      if (mine.size === all.length || !host || mine.has(host.dataset.id)) n.classList.add("lens-on");
    });
  }
  PR.on("popover-closed", () => { card = null; light(null); });

  const place = (id) => {
    const b = PR.blockById[id];
    return b ? [b.page ? PR.t("第 {page} 頁", { page: b.page }) : "", PR.sectionOf(id)].filter(Boolean).join(" · ") : "";
  };
  const badge = (m) => (m.own ? '<span class="lens-badge own">' + PR.t("我的說明") + "</span>" : m.inferred ? '<span class="lens-badge" title="' + PR.esc(PR.t("論文沒有明說，這是模型依公式和上下文判斷的")) + '">' + PR.t("推測") + "</span>" : "");
  const quoteHtml = (label, text, id) => '<div class="lens-quote"><span class="lens-label">' + label + "</span><q>" + PR.md(text, { cite: false, xref: false }) + "</q>" +
    (PR.blockById[id] ? '<button type="button" class="lens-link" data-lens="go" data-id="' + PR.esc(id) + '">' + PR.esc(place(id)) + "</button>" : "") + "</div>";

  /* ---------- the card ---------- */
  let card = null, hoverT = null;
  function cardHtml(key, at) {
    const e = index.get(key) || { key, tex: "", blocks: at ? [at] : [] };
    const m = lookup(key, at), said = m && !m.own && m.entry.quote ? null : mention(key, true, at), blocks = sameSense(key, at);
    if (!m && !(said && said.score >= 2) && e.blocks.length < 2) return "";
    const list = senses(key), here = senseAt(list, at), others = list.filter((s) => s !== here && s.meaning);
    const n = blocks.indexOf(at), paperJob = live("paper");
    let html = '<div class="lens-card"><div class="lens-head"><span class="lens-sym">' + PR.tex(e.tex || key, false) + "</span>";
    html += m ? '<span class="lens-meaning">' + PR.md(m.meaning, { cite: false, xref: false }) + badge(m) + "</span></div>"
      : '<span class="lens-meaning none">' + (wasAsked(key) ? PR.t("論文沒有說明這個符號") : PR.t("還沒有說明")) + "</span></div>";
    if (m && m.sibling) html += '<p class="lens-note">' + PR.t("和 {sym} 是同一種記號，只有下標不同", { sym: PR.tex(m.sibling, false) }) + "</p>";
    if (m && !m.own && m.entry.quote) html += quoteHtml(PR.t("論文原話"), m.entry.quote, m.entry.anchor);
    else if (said) html += quoteHtml(said.score >= 2 ? PR.t("文中的說明") : PR.t("首次提到"), said.sentence, said.id);
    if (others.length) html += '<div class="lens-others"><span class="lens-label">' + PR.t("這個符號在其他段落的意思不同") + "</span>" + others.map((s) => {
      const id = s.from || e.blocks.find((b) => senseAt(list, b) === s) || "";
      return '<button type="button" class="lens-other" data-lens="go" data-id="' + PR.esc(id) + '"><span>' + PR.md(s.meaning, { cite: false, xref: false }) + "</span><small>" + PR.esc(place(id)) + "</small></button>";
    }).join("") + "</div>";
    html += '<div class="lens-foot">' + (blocks.length > 1
      ? '<span class="lens-steps"><button type="button" class="btn icon" data-lens="prev" aria-label="' + PR.t("上一處") + '" title="' + PR.t("上一處") + '">‹</button><span>' +
        (n >= 0 ? PR.t("第 {i} / {n} 處", { i: n + 1, n: blocks.length }) : PR.t("全文 {n} 處", { n: blocks.length })) +
        '</span><button type="button" class="btn icon" data-lens="next" aria-label="' + PR.t("下一處") + '" title="' + PR.t("下一處") + '">›</button></span>'
      : '<span class="lens-steps">' + (e.blocks.length > 1 ? "" : PR.t("全文只出現一次")) + "</span>");
    if (m && m.own) html += '<button type="button" class="btn sm" data-lens="reset">' + PR.t("清除我的說明") + "</button>";
    html += '<button type="button" class="btn sm" data-lens="edit">' + (m ? PR.t("改說明") : PR.t("自己寫")) + "</button>";
    if (!m && canRun() && !wasAsked(key)) html += paperJob ? '<span class="lens-busy"><span class="spin"></span>' + PR.esc(jobText(paperJob)) + "</span>" : '<button type="button" class="btn sm accent" data-lens="run">' + PR.t("用 AI 整理全文符號") + "</button>";
    return html + "</div></div>";
  }
  function showCard(key, el, focus) {
    const host = el.closest(".blk"), at = host && host.dataset.id, html = cardHtml(key, at);
    if (!html) return;
    PR.popover(el, html, { wide: true });
    if (PR.$("#popover .lens-card") == null) return;  // a form the reader is filling in stays open
    card = { key, el, at };
    light(key, at);
    PR.$("#popover").onclick = (ev) => {
      const b = ev.target.closest("[data-lens]");
      if (!b) return;
      const act = b.dataset.lens, blocks = sameSense(key, at);
      if (act === "prev" || act === "next") {
        const n = blocks.indexOf(at), step = act === "next" ? 1 : -1;
        visit(key, blocks[((n < 0 && step < 0 ? 0 : n) + step + blocks.length) % blocks.length], act);
      } else if (act === "go") visit(key, b.dataset.id);
      else if (act === "run") { PR.hidePopover(); run(); PR.toast(PR.t("開始整理符號，進度在左側「符號」")); }
      else if (act === "reset") { PR.commit({ op: "symbol_note", key: lookup(key, at).note, text: "" }); PR.hidePopover(); }
      else if (act === "edit") edit(key, el, at);
    };
    if (focus) { const b = PR.$('#popover [data-lens="' + focus + '"]'); b && b.focus(); }
  }
  /* Go to a block and reopen the card on the symbol there */
  function visit(key, id, focus) {
    if (!PR.blockById[id]) return;
    PR.hidePopover();
    PR.jumpTo("b-" + id, { instant: true });
    decorateAll();
    const el = glyphsOf(key, document.getElementById("b-" + id)).find((n) => n.getClientRects().length && !n.closest(".lens-panel"));
    if (el) showCard(key, el, focus);
  }
  async function edit(key, el, at) {
    const m = senseAt(senses(key), at), note = m.note;
    PR.hidePopover();
    const text = await PR.promptText({ title: PR.t("這個符號代表什麼"), value: m.meaning, max: 400, ok: PR.t("儲存"), at: el });
    if (text) PR.commit({ op: "symbol_note", key: note, text });
  }

  const quiet = (e) => !enabled() || e.buttons || PR.editingKey || !getSelection().isCollapsed;
  document.addEventListener("mouseover", (e) => {
    const formula = e.target.closest && e.target.closest("#paper .katex");
    if (!formula || !enabled() || formula.closest(".lens-panel")) return;  // the panel already spells its symbols out
    decorate(formula);
    const el = e.target.closest("[data-sym]");
    if (!el || (card && card.key === el.dataset.sym && card.el.closest(".katex") === formula)) return;
    clearTimeout(hoverT);
    hoverT = setTimeout(() => { if (el.isConnected && !quiet(e)) showCard(el.dataset.sym, el); }, HOVER_MS);
  });
  document.addEventListener("mouseout", (e) => {
    if (!e.target.closest || !e.target.closest("[data-sym]")) return;
    clearTimeout(hoverT);
    if (card) PR.hidePopoverSoon();
  });
  document.addEventListener("mousedown", () => clearTimeout(hoverT));
  ["wheel", "touchmove"].forEach((type) => document.addEventListener(type, (e) => { if (card && !e.target.closest("#popover")) PR.hidePopover(); }, { passive: true }));

  /* ---------- a formula, unfolded ---------- */
  const open = new Set();
  function legendHtml(b) {
    const seen = new Set(), rows = [], silent = [];
    for (const s of F.scan(b.tex)) {
      if (seen.has(s.key)) continue;
      seen.add(s.key);
      const m = lookup(s.key, b.id), said = m ? null : mention(s.key, true, b.id);
      const text = m ? PR.md(m.meaning, { cite: false, xref: false }) + badge(m) : said && said.score >= 2 ? "<q>" + PR.md(said.sentence, { cite: false, xref: false }) + "</q>" : "";
      if (!text) { silent.push(PR.tex(s.tex, false)); continue; }
      rows.push('<li><button type="button" class="lens-row" data-lens="define" data-key="' + PR.esc(s.key) + '"><span class="lens-sym">' + PR.tex(s.tex, false) + '</span><span class="lens-meaning">' + text + "</span></button></li>");
    }
    return (rows.length ? '<ul class="lens-legend">' + rows.join("") + "</ul>" : "") +
      (silent.length ? '<p class="lens-note">' + PR.t("還沒有說明的符號：") + silent.join('<span class="sep"></span>') + "</p>" : "");
  }
  function panelHtml(b) {
    const eq = ((S.symbols || {}).equations || {})[b.id], job = busyFor(b.id), stale = eq && eq.tex !== b.tex;
    const story = eq ? (eq.summary ? '<p class="lens-summary">' + PR.md(eq.summary, { cite: false }) + "</p>" : "") +
      ((eq.steps || []).length ? '<ol class="lens-parts">' + eq.steps.map((s) => "<li>" + PR.md(s, { cite: false }) + "</li>").join("") + "</ol>" : "") : "";
    const action = job ? jobHtml(job) : canRun() && (!eq || stale) ? '<button type="button" class="btn sm accent" data-lens="explain">' + (stale ? PR.t("重新拆解") : PR.t("用 AI 拆解這條公式")) + "</button>" : "";
    return '<div class="lens-top"><b>' + (b.tag ? PR.t("公式 ({tag}) 拆解", { tag: PR.esc(b.tag) }) : PR.t("公式拆解")) + '</b><button type="button" class="btn icon" data-lens="close" aria-label="' + PR.t("收起") + '" title="' + PR.t("收起") + '">×</button></div>' +
      (stale ? '<p class="lens-note">' + PR.t("這條公式的內容後來改過，下面的說明可能對不上。") + "</p>" : "") + story + legendHtml(b) + errorHtml(b.id) + (action ? '<div class="lens-foot">' + action + "</div>" : "");
  }
  /* Replace the content without losing the focused button. When it is gone (a lookup started or finished) the focus
     goes to the cancel button or stays on the box: on the close button it would look like a prompt to close. */
  function fill(box, html) {
    const a = document.activeElement, had = a && box.contains(a) && a.dataset.lens ? [a.dataset.lens, a.dataset.key, a.dataset.at] : null;
    box.innerHTML = html;
    if (!had) return;
    box.tabIndex = -1;
    (PR.$$("[data-lens]", box).find((x) => x.dataset.lens === had[0] && x.dataset.key === had[1] && x.dataset.at === had[2]) || PR.$('[data-lens="cancel"]', box) || box).focus({ preventScroll: true });
  }
  function drawPanel(id) {
    const host = document.getElementById("b-" + id), b = PR.blockById[id];
    if (!host || !b) return;
    let panel = PR.$(".lens-panel", host);
    const toggle = PR.$(".lens-toggle", host), show = open.has(id) && enabled();
    if (toggle) toggle.setAttribute("aria-expanded", String(show));
    if (!show) { if (panel) panel.remove(); return; }
    if (!panel) {
      panel = PR.el("div", { class: "lens-panel", role: "region", "aria-label": PR.t("公式拆解") });
      host.append(panel);
      panel.addEventListener("click", (e) => {
        e.stopPropagation();  // a click here is not a click on the paragraph
        const t = e.target.closest("[data-lens]");
        if (!t) return;
        if (t.dataset.lens === "close") { toggleEquation(id, false); const back = PR.$(".lens-toggle", host); back && back.focus(); }
        else if (t.dataset.lens === "explain") run(id);
        else if (t.dataset.lens === "cancel") cancel(t);
        else if (t.dataset.lens === "define") define(t.dataset.key, id);
      });
      const hint = (e) => { const t = e.target.closest('[data-lens="define"], [data-sym]'); if (!card) light(t ? t.dataset.key || t.dataset.sym : null, id); };
      panel.addEventListener("mouseover", hint);
      panel.addEventListener("focusin", hint);
      panel.addEventListener("mouseleave", () => { if (!card) light(null); });
      panel.addEventListener("focusout", () => { if (!card) light(null); });
    }
    fill(panel, panelHtml(b));
  }
  function toggleEquation(id, force) {
    const show = force != null ? force : !open.has(id);
    if (show) open.add(id); else open.delete(id);
    drawPanel(id);
    PR.layoutMargin();
  }
  /* From a list to the place that explains the symbol */
  function define(key, from) {
    const m = lookup(key, from), said = mention(key, true, from), e = index.get(key);
    visit(key, (m && (m.own ? m.scope : m.entry.anchor)) || (said && said.id) || (e && e.blocks.find((b) => b !== from)) || from);
  }
  async function cancel(button) {
    button.disabled = true;
    try { await PR.api("/api/p/" + PR.pid + "/formula-symbols-cancel", { method: "POST", body: { job: button.dataset.job } }); }
    catch (e) { button.disabled = false; PR.toast(PR.esc(e.message)); }
  }

  function addToggle(host) {
    const row = PR.$(".math-row", host), id = host.dataset.id, b = PR.blockById[id];
    if (!row || !b) return;
    const useful = enabled() && F.scan(b.tex).length > 0, old = PR.$(".lens-toggle", row);
    if (!useful) { if (old) old.remove(); return; }
    if (old) return;
    const label = PR.t("拆解這條公式");
    const button = PR.el("button", { type: "button", class: "lens-toggle", title: label, "aria-label": label, "aria-expanded": "false" }, PR.icon("lens", "sm"));
    button.addEventListener("click", () => toggleEquation(id));
    row.append(button);
  }

  /* ---------- the drawer ---------- */
  function drawerHtml() {
    const data = S.symbols || {}, job = live("paper"), rows = [], silent = [], seen = new Set();
    for (const e of index.values()) {
      const list = senses(e.key), told = list.filter((s) => s.meaning && !s.sibling);
      if (!told.length && lookup(e.key)) continue;  // listed once, under the index the paper defines
      if (!told.length) { if (!seen.has(family(e.key)) && e.tex) { seen.add(family(e.key)); silent.push(e); } continue; }
      for (const m of told) {
        const uses = list.length > 1 ? e.blocks.filter((b) => senseAt(list, b) === m) : e.blocks, id = (!m.own && m.entry.anchor) || m.scope || uses[0];
        const where = ' data-key="' + PR.esc(e.key) + '" data-at="' + PR.esc(m.scope) + '"';
        rows.push('<li><button type="button" class="lens-row" data-lens="define"' + where + '><span class="lens-sym">' + PR.tex(e.tex, false) + '</span><span class="lens-meaning">' + PR.md(m.meaning, { cite: false, xref: false }) + badge(m) +
          "<small>" + PR.esc([(PR.blockById[id] || {}).page ? "p." + PR.blockById[id].page : "", told.length > 1 ? PR.t("{n} 處", { n: uses.length }) : PR.t("全文 {n} 處", { n: uses.length })].filter(Boolean).join(" · ")) + "</small></span></button>" +
          '<button type="button" class="btn icon lens-edit" data-lens="edit"' + where + ' aria-label="' + PR.t("改說明") + '" title="' + PR.t("改說明") + '">' + PR.icon("edit", "sm") + "</button></li>");
      }
    }
    const has = !!data.at, left = unasked().length;
    let html = '<p class="lens-intro">' + PR.t("指著正文公式裡的符號就會出現說明，同一個符號會在全文一起標出來。") + "</p>";
    if (job) html += '<div class="lens-foot">' + jobHtml(job) + "</div>";
    else if (canRun()) html += '<div class="lens-foot">' + (left || !has ? '<button type="button" class="btn sm accent" data-lens="run">' + (has ? PR.t("整理其餘符號") : PR.t("用 AI 整理全文符號")) + "</button>" : "") +
      (has ? '<button type="button" class="btn sm line" data-lens="again">' + PR.t("全部重新整理") + "</button>" : '<span class="lens-note">' + PR.t("會用掉一些模型額度") + "</span>") + "</div>";
    html += errorHtml("");
    if (has) html += '<p class="lens-note">' + PR.esc([data.model, PR.relTime(data.at)].filter(Boolean).join(" · ")) + "</p>";
    if (rows.length) html += '<ul class="lens-legend">' + rows.join("") + "</ul>";
    if (silent.length) html += "<details" + (rows.length ? "" : " open") + "><summary>" + PR.t("還沒有說明的符號（{n}）", { n: silent.length }) + '</summary><div class="lens-chips">' + silent.map((e) => '<button type="button" data-lens="define" data-key="' + PR.esc(e.key) + '" title="' + PR.esc(PR.t("全文 {n} 處", { n: e.blocks.length })) + '">' + PR.tex(e.tex, false) + "</button>").join("") + "</div></details>";
    return html;
  }
  PR.symbolsDrawer = drawerHtml;
  PR.$("#drawer").addEventListener("click", (e) => {
    const t = e.target.closest("[data-lens]");
    if (!t) return;
    const act = t.dataset.lens;
    if (act === "define") { PR.toggleDrawer(false); define(t.dataset.key, t.dataset.at); }
    else if (act === "edit") edit(t.dataset.key, t, t.dataset.at);
    else if (act === "cancel") cancel(t);
    else if (act === "run") run();
    else if (act === "again") {
      PR.confirm({ title: PR.t("全部重新整理？"), body: PR.t("會再用一次模型額度。你自己改過的說明會保留。"), ok: PR.t("重新整理"), at: t }).then((ok) => { if (ok) run("", true); });
    }
  });

  /* ---------- keeping up with the page ---------- */
  function update() {
    open.forEach(drawPanel);
    const box = PR.$(".drawer-body.symbols");
    if (box && document.body.classList.contains("drawer-open")) fill(box, drawerHtml());
    if (open.size) PR.layoutMargin();
  }
  function refresh() {
    if (!S.paper) return;
    survey(S.paper.blocks);
    index = enabled() ? buildIndex(S.paper.blocks) : new Map();
    PR.$('.drawer-tabs [data-tab="symbols"]').hidden = !index.size;
    PR.$$("#paper .blk-math").forEach(addToggle);
    update();
    if (enabled()) warm();
  }
  PR.on("rendered", () => { readings.clear(); refresh(); });
  PR.on("block-rendered", (id) => { const el = document.getElementById("b-" + id); if (el && el.classList.contains("blk-math")) { addToggle(el); drawPanel(id); } });
  PR.on("ui-changed", refresh);
  PR.on("remote", (changed) => { if (changed.includes("symbols")) update(); });
  PR.on("reader", (op) => { if (op && op.op === "symbol_note") update(); });
  /* A lookup started before this page was (re)opened is still worth following */
  PR.resumeFormulaJobs = async function () {
    if (!canRun() || !index.size) return;
    try { (await PR.api("/api/jobs?pid=" + encodeURIComponent(PR.pid))).jobs.filter((j) => mineJob(j) && ["queued", "running"].includes(j.state)).forEach((j) => { track(j); PR.watchJob(j); }); }
    catch (e) { /* only progress display is lost */ }
  };

  PR.formulaLens = { read, buildIndex, family, lookup, senses, sameSense, mention, requestFor, toggle: toggleEquation, available: (b) => enabled() && b.type === "math" && F.scan(b.tex).length > 0, isOpen: (id) => open.has(id) };
})(window.PR);
