/* 右側“問 AI”面板：邊讀邊和模型實時對話，回答逐字流出來。
   - 多個對話：頂部點標題展開對話列表，可以新建、切換、改名、刪除（存在論文目錄的 chat.json）。
   - 模型：輸入框左下角切換，名單在“設定 → 模型”裡配（預設 Claude Opus 5.5 / Sonnet 5.5 / GPT）。
   - 上下文：預設帶上你正在讀的段落；可以引用多段——選中文字點“問 AI”、段落操作條的“問 AI”，
     或者把選中的文字直接拖進輸入框，每段一個小標籤，可以逐個去掉。
   - 你的劃線、筆記、問題不會每次都帶；問到“標紅的”“劃線”“我的筆記”時，後臺才把對應顏色的標記找出來。
   - 頁邊筆記裡的問題也從這裡回答，答案同時寫成那條筆記的回覆。 */
(function (PR) {
  "use strict";
  const S = PR.state;
  const panel = () => PR.$("#chatpanel");
  const st = { loaded: false, threads: [], cur: null, localSeq: 0, models: [], def: "", model: "", answerStyle: "standard", scope: null, listOpen: false, menuOpen: false, styleOpen: false, usageOpen: false, limits: null, refs: [], auto: null, noAuto: false, streaming: null, draft: "" };
  const styles = PR.chatStyles;
  const styleOfThread = (t) => styles.resolve(t && t.answer_style);
  let defaultStyle = "standard", pickedStyle = false;
  Object.assign(st, { chatOptions: {}, effortOpen: false, catalog: null });
  const imageDraft = PR.createChatImages(st, panel, render, () => focusInput());
  const imagesHtml = imageDraft.html;
  const fileDraft = PR.createChatDocuments(st, panel, render);
  const references = PR.createChatReferences(st, panel, render, () => focusInput(), (files) => fileDraft.add(files));
  const addRef = references.add;
  const composer = PR.createChatComposer(st, (text) => send(text));
  function resetAttachments() { imageDraft.reset(); fileDraft.reset(); }

  PR.canChat = () => PR.store.mode === "server";
  /* 線上演示 / 離線版：帶著對話記錄時可以看，不能問 */
  PR.chatView = () => PR.canChat() || !!(S.chat && (S.chat.threads || []).length);
  PR.chatOpen = () => (PR.dockVisible ? PR.dockVisible("chat") : PR.side === "chat");
  PR.toggleChat = function (force) {
    const open = force != null ? force : !PR.chatOpen();
    if (open) PR.openSide("chat");
    else if (PR.closeDockTab) PR.closeDockTab("chat");
    else PR.openSide(null);
    if (open) { autoContext(); load().then(() => { render(); focusInput(); }); render(); }
  };
  const focusInput = () => setTimeout(() => composer.focus(), 300);

  function autoContext() {
    const id = (PR.currentBlock && PR.currentBlock()) || PR.readingBlock();
    st.auto = PR.blockById[id] ? { anchor: id, quote: "" } : null;
  }
  /* 這次提問帶哪幾段：手動引用的；沒有就用正在讀的那段 */
  const sendRefs = () => (st.refs.length ? st.refs.slice() : st.auto && !st.noAuto ? [st.auto] : []);

  /* 外部入口：段落操作條、選中文字（都是“加一段引用”），筆記卡片（直接問這一條） */
  PR.chatAsk = function (opts) {
    if (PR.side !== "chat") { PR.openSide("chat"); autoContext(); }
    load().then(() => {
      if (opts.text) return send(opts.text, opts.note, [{ anchor: opts.anchor, quote: opts.quote || "" }]);
      const added = addRef(opts.anchor, opts.quote);
      if (opts.draft) st.draft = opts.draft;
      render(); focusInput();
      if (added && st.refs.length > 1) PR.toast(PR.t("已引用 {n} 段", { n: st.refs.length }), null, 1000);
    });
  };

  let initialLoad;
  function load(force, modelsOnly) {
    if (force) return loadChat(modelsOnly);
    if (st.loaded) return Promise.resolve();
    if (!initialLoad) initialLoad = loadChat(false).finally(() => { initialLoad = null; });
    return initialLoad;
  }
  async function loadChat(modelsOnly) {
    if (!PR.canChat()) {
      st.threads = (S.chat && S.chat.threads) || []; st.cur = st.cur || (st.threads[0] || {}).id || null; st.loaded = true;
      st.answerStyle = styleOfThread(thread());
      return;
    }
    try {
      const d = await PR.api("/api/p/" + PR.pid + "/chat");
      // 設定變更只重新整理模型，不能覆蓋尚未傳送的模式或正在流式回答的對話。
      if (!modelsOnly) st.threads = d.threads || [];
      defaultStyle = styles.configure(d.answer_prompts);
      st.answerStyle = !st.cur && !pickedStyle ? defaultStyle : styles.resolve(st.answerStyle);
      st.models = d.models || []; st.def = d.default; st.limits = d.limits || null;
      if (!st.catalog) st.catalog = ((await PR.api("/api/engines").catch(() => ({}))).models || {});
      if (!st.model || !st.models.some((m) => m.id === st.model)) st.model = st.def;
      if (!modelsOnly) {
        if (st.cur && !st.threads.some((t) => t.id === st.cur)) st.cur = null;
        if (st.cur) { st.scope = lastScope(thread()); st.answerStyle = styleOfThread(thread()); st.chatOptions = { ...(thread().chat_options || {}) }; }
      }
      st.loaded = true;
    } catch (e) { PR.toast(PR.t("讀不到對話記錄：{msg}", { msg: PR.esc(e.message) })); }
  }
  const reloadSettings = () => { if (st.loaded) load(true, true).then(render); };
  PR.on("settings-saved", reloadSettings);
  if (typeof window !== "undefined" && window.addEventListener) {
    window.addEventListener("storage", (e) => { if (e.key === "easyread-answer-prompts-changed") reloadSettings(); });
  }

  function lastScope(t) {
    const messages = (t && t.messages) || [];
    const at = messages.findLastIndex((m) => m.role === "user");
    const scope = messages[at]?.library_scope;
    if (!scope || Array.isArray(scope.papers)) return scope || null;
    const papers = [...new Set((messages[at + 1]?.sources || []).map((s) => s.paper))];
    return papers.length ? { papers } : null;
  }

  const thread = () => st.threads.find((t) => t.id === st.cur) || null;
  const modelOf = (id) => st.models.find((m) => m.id === id) || st.models[0] || { label: PR.t("模型") };

  function plainTex(t) {
    return (t || "").replace(/\$\$?([^$]*)\$\$?/g, (m, x) => x.replace(/\\([a-zA-Z]+)\s*/g, (y, name) => ({ mu: "μ", sigma: "σ", epsilon: "ε", alpha: "α", beta: "β", theta: "θ", pi: "π", sum: "Σ", mid: "|", succ: "≻", log: "log ", exp: "exp " })[name] || "").replace(/[{}\\^_]/g, ""));
  }
  function ctxLabel(c) {
    if (!c || !PR.blockById[c.anchor]) return "";
    const b = PR.blockById[c.anchor];
    if (b.type === "math" && !c.quote) return (PR.sectionOf ? PR.sectionOf(c.anchor) + " · " : "") + (b.tag ? PR.t("公式 ({tag})", { tag: b.tag }) : PR.t("一個公式"));
    const text = plainTex(c.quote || PR.textFor(PR.blockKeys(b)[0] || b.id) || b.caption_zh || b.tex || "").replace(/\*\*|`/g, "");  // 先去公式記號再去粗體，不然 $ 已被 PR.plain 去掉、TeX 原樣露出來
    const sec = PR.sectionOf ? PR.sectionOf(c.anchor) : "";
    return (sec ? sec + " · " : "") + PR.t("「{q}」", { q: text.slice(0, 18) + (text.length > 18 ? "…" : "") });
  }
  function refChip(r, i, auto) {
    const label = ctxLabel(r);
    const tip = (auto ? PR.t("會帶上你正在讀的這段：") : PR.t("引用：")) + label + "\n" + PR.t("想一起問幾段：把正文裡選中的文字拖進來，或點段落上的“問 AI”");
    return '<span class="chip-ctx' + (auto ? " auto" : "") + '" title="' + PR.esc(tip) + '">' + PR.icon(auto ? "book" : "link", "sm") + "<span>" + PR.esc(label) +
      '</span><button data-c="' + (auto ? "noauto" : "unref") + '" data-i="' + i + '" title="' + PR.t("不帶這段") + '">×</button></span>';
  }
  function markCounts() {
    const out = {};
    PR.myNotes().forEach((n) => { if (n.quote) out[n.color || "yellow"] = (out[n.color || "yellow"] || 0) + 1; });
    return out;
  }
  const colorName = (c) => (PR.HL_COLORS.find(([k]) => k === c) || [c, c])[1];
  const when = (iso) => (iso ? PR.shortTime(iso) : "");

  /* ---------- 畫面 ---------- */
  function headHtml() {
    const t = thread();
    return '<div class="ch-head"><button class="ch-title" data-c="list" title="' + PR.t("全部對話") + '">' + PR.icon("menu", "sm") + "<span>" + PR.md(t ? t.title : PR.t("新對話"), { cite: false, xref: false }) + "</span>" + PR.icon("chevron", "sm") + "</button>" +
      '<span class="grow"></span><button class="btn icon" data-c="new" title="' + PR.t("新對話") + '">' + PR.icon("plus", "sm") + '</button><button class="btn icon" data-c="close" title="' + PR.t("關閉") + '">×</button></div>' +
      (st.listOpen ? listHtml() : "");
  }
  function listHtml() {
    const rows = st.threads.map((t) => '<div class="ch-thread' + (t.id === st.cur ? " on" : "") + '" data-t="' + PR.esc(t.id) + '"><div class="tt">' + PR.md(t.title, { cite: false, xref: false }) + "</div>" +
      '<div class="tm">' + PR.t("{n} 問", { n: Math.round((t.messages || []).length / 2) }) + " · " + PR.esc(when(t.updated)) + "</div>" +
      '<button class="tx" data-c="rename" title="' + (st.streaming ? PR.t("請先停止當前回答") : PR.t("改名")) + '"' + (st.streaming ? ' disabled' : '') + '>' + PR.icon("edit", "sm") + '</button><button class="tx" data-c="del" title="' + (st.streaming ? PR.t("請先停止當前回答") : PR.t("刪除")) + '"' + (st.streaming ? ' disabled' : '') + '>' + PR.icon("trash", "sm") + "</button></div>").join("");
    return '<div class="ch-list"><button class="ch-thread newt" data-c="new">' + PR.icon("plus", "sm") + PR.t("新對話") + "</button>" + (rows || '<div class="hint" style="padding:10px 12px">' + PR.t("還沒有對話。") + "</div>") + "</div>";
  }
  const copyLabel = () => PR.icon("copy", "sm") + PR.t("複製");
  async function copyAnswer(button, content) {
    if (button.copyTimer) clearTimeout(button.copyTimer);
    const reset = () => {
      delete button.dataset.copied;
      button.innerHTML = copyLabel();
    };
    try {
      await navigator.clipboard.writeText(content);
    } catch {
      reset();
      return PR.toast(PR.t("複製失敗，請手動選中"));
    }
    button.dataset.copied = "true";
    button.innerHTML = PR.icon("check", "sm") + PR.t("複製成功");
    button.copyTimer = setTimeout(reset, 1800);
  }
  function msgHtml(m) {
    if (m.role === "user") {
      return '<div class="cm user"><div class="bubble">' + PR.md(m.content, { cite: false, xref: false }) + "</div>" + (m.library_scope ? '<small class="hint">' + PR.esc(PR.chatSources.scopeName(m.library_scope)) + "</small>" : "") + imagesHtml(m.images || [], false) + fileDraft.html(m.documents || [], false) +
        ((m.refs && m.refs.length ? m.refs : m.anchor ? [m] : []).filter((r) => PR.blockById[r.anchor])
          .map((r) => '<button class="cm-ctx" data-c="go" data-anchor="' + PR.esc(r.anchor) + '">' + PR.icon("link", "sm") + "<span>" + PR.esc(references.label(r)) + "</span></button>").join("")) + "</div>";
    }
    const live = st.streaming && st.streaming.msg === m;
    const styleName = m.answer_style_name || (m.answer_style !== "standard" && styles.name(m.answer_style));
    return '<div class="cm ai' + (m.error ? " err" : "") + '" data-id="' + PR.esc(m.id || "") + '"><div class="who"><span class="av">' + PR.icon("sparkle", "sm") + "</span>" + PR.esc(m.model || "AI") +
      (styleName ? '<span class="cm-style">' + PR.esc(styleName) + "</span>" : "") + (live ? ' <span class="spin"></span>' : "") + "</div>" +
      '<div class="body">' + (m.error ? PR.esc(m.error) : m.content ? PR.chatSources.body(m) : '<p class="thinking"><i></i><i></i><i></i></p>') + "</div>" +
      PR.chatSources.references(m) +
      (!live && !m.error && m.id ? '<div class="acts"><button data-c="copy" aria-live="polite">' + copyLabel() + "</button>" + (PR.canChat() ? '<button data-c="pin" title="' + PR.t("作為 AI 討論放到這段旁邊") + '">' + PR.icon("note", "sm") + PR.t("放到頁邊") + "</button>" : "") +
        '<button data-c="export-md" title="' + PR.t("下載 Markdown 檔案") + '">' + PR.icon("download", "sm") + PR.t("下載") + '</button>' +
        '<button data-c="export-obsidian" title="' + PR.t("匯出至 Obsidian Vault") + '">' + PR.icon("book", "sm") + PR.t("匯出 Obsidian") + '</button>' +
        (m.usage && m.usage.calls ? '<span class="cm-usage" title="' + PR.t("輸入 {input}（快取命中 {cached}），輸出 {output}", { input: PR.fmtTokens(m.usage.input), cached: PR.fmtTokens(m.usage.cached), output: PR.fmtTokens(m.usage.output) }) + '">' + PR.fmtTokens(m.usage.input + m.usage.output) + " token</span>" : "") + "</div>" : "") + "</div>";
  }
  function emptyHtml() {
    const counts = markCounts();
    const colors = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
    const sug = [PR.t("這段的重點是什麼？可以用比較白話的方式說明嗎？"), PR.t("公式中每個符號各代表什麼？作者如何推匯出這個公式？"), PR.t("作者提出這個結論的依據是什麼？有哪些前提或限制？")];
    if (colors.length) sug.unshift(PR.t("我標記的 {color} 色內容彼此有什麼關聯？", { color: colorName(colors[0]) }), PR.t("請依我畫記的段落，整理這篇論文的核心論點。"));
    return '<div class="ch-empty">' + PR.logo("hero") + "<b>" + PR.t("邊讀邊問") + "</b><p>" + PR.t("預設帶上你正在讀的段落；把正文裡選中的文字拖到輸入框，可以引用多段一起問。") + (colors.length ? PR.t("問到“標{color}的”“劃線”時，會自動找出你的 {n} 處標記。", { color: colorName(colors[0]), n: Object.values(counts).reduce((a, b) => a + b, 0) }) : "") + "</p>" +
      '<div class="chips">' + sug.map((q) => '<button data-c="suggest">' + PR.esc(q) + "</button>").join("") + "</div></div>";
  }
  function composerHtml() {
    if (!PR.canChat()) {
      const repo = (S.demo && S.demo.repo) || "https://github.com/Edwardxlai/easyread";
      return '<div class="ch-compose ch-readonly"><b>' + PR.t("這是演示裡的對話記錄，這裡不能提問") + "</b><span>" + PR.t("裝到自己電腦上之後，邊讀邊問 Claude、GPT 或免費模型；可以引用多段，問“我標紅的那些”也能找到。") + "</span>" +
        '<a class="btn sm accent" href="' + repo + '" target="_blank" rel="noopener">' + PR.t("去 GitHub 安裝 ↗") + "</a></div>";
    }
    const m = modelOf(st.model);
    const chips = st.refs.length ? st.refs.map((r, i) => references.chip(r, i)).join("") : st.auto && !st.noAuto ? references.chip(st.auto, 0, true) : "";
    const menu = st.menuOpen ? '<div class="ch-menu">' + st.models.map((x) => '<button data-c="model" data-m="' + PR.esc(x.id) + '" class="' + (x.id === st.model ? "on" : "") + '"' + (x.ready === false ? ' disabled title="' + PR.esc(x.hint) + '"' : "") + ">" +
      "<b>" + PR.esc(x.label) + (x.id === st.model ? '<span class="ch-model-check">✓</span>' : '') + "</b><small>" + PR.esc(x.ready === false ? x.hint : [x.source, x.id === st.def ? PR.t("預設") : ""].filter(Boolean).join(" · ")) + "</small></button>").join("") +
      PR.chatEffort.section(st, m) + '<hr><button data-c="manage">' + PR.icon("gear", "sm") + PR.t("管理模型…") + "</button></div>" : "";
    const imageStatus = st.imageError || (st.imageLoading ? PR.t("正在讀取圖片…") : "");
    const fileStatus = st.fileError || (st.fileLoading ? PR.t("正在讀取檔案…") : "");
    const attach = '<input id="chatFileInput" type="file" accept=".pdf,.txt,.md" multiple hidden>' +
      '<button type="button" class="ch-pill ch-pill-icon" data-c="attach" title="' + PR.t("新增 PDF 或文字附件") + '" aria-label="' + PR.t("新增 PDF 或文字附件") + '"' +
      (st.streaming || st.fileLoading ? ' disabled' : '') + '>' + PR.icon("paperclip", "sm") + '</button>';
    const ph = st.images.length ? PR.t("補充問題，或直接傳送圖片…") : PR.t("輸入問題，或貼上截圖…");
    return '<div class="ch-compose">' + (chips ? '<div class="ch-chips">' + chips + "</div>" : "") +
      fileDraft.html(st.documents, true) + (fileStatus ? '<div class="ch-attach-status" role="status">' + PR.esc(fileStatus) + '</div>' : '') +
      imagesHtml(st.images, true) + (imageStatus ? '<div class="ch-attach-status" role="' + (st.imageError ? 'alert' : 'status') + '">' + PR.esc(imageStatus) + '</div>' : '') +
      '<button class="ch-pill ch-scope" type="button" data-c="scope" aria-haspopup="dialog"' + (st.streaming ? " disabled" : "") + ">" +
      PR.t("參考範圍") + " · " + PR.esc(PR.chatSources.scopeName(st.scope)) + PR.icon("chevron", "sm") + "</button>" +
      composer.html(ph) +
      '<div class="ch-bar"><button class="ch-model" data-c="menu" title="' + PR.t("換模型和思考強度") + '"' + (st.streaming ? ' disabled' : '') + '>' + PR.esc(m.label) + PR.chatEffort.suffix(st, m) + PR.icon("chevron", "sm") + "</button>" + styles.picker(st) + attach + menu +
      '<span class="grow"></span>' + PR.usageChip(st.limits, thread() && thread().messages, st.usageOpen) +
      (st.usageOpen ? PR.usagePop(st.limits, thread() && thread().messages) : "") + (st.streaming ? '<button class="ch-send stop" data-c="stop" title="' + PR.t("停止") + '">' + PR.icon("stop", "sm") + "</button>"
        : '<button class="ch-send" data-c="send" title="' + PR.t("傳送（Enter）；換行用 Shift+Enter") + '">' + PR.icon("arrowUp", "sm") + "</button>") + "</div></div>";
  }
  function render() {
    const el = panel();
    if (!el) return;
    st.draft = composer.read();
    const t = thread();
    const msgs = t ? t.messages || [] : [];
    el.innerHTML = headHtml() + '<div class="ch-scroll" id="chatList">' + (msgs.length ? msgs.map(msgHtml).join("") : st.loaded ? emptyHtml() : '<p class="hint" style="padding:20px">' + PR.t("載入中…") + "</p>") + "</div>" + composerHtml();
    composer.mount(PR.$("#chatInputHost"));
    const box = PR.$("#chatList");
    box.scrollTop = box.scrollHeight;
    const styleMenu = PR.$(".ch-style-menu");
    if (styleMenu?.offsetParent) {
      const trigger = PR.$('[data-c="style"]');
      const rightLimit = styleMenu.offsetParent.clientWidth - styleMenu.offsetWidth - 8;
      styleMenu.style.left = Math.max(8, Math.min(trigger.offsetLeft, rightLimit)) + "px";
    }
    const input = PR.$("#chatInput");
    if (input && "value" in input) PR.autosize(input);
  }
  function renderLive() {
    const node = st.streaming && PR.$("#chatList .cm.ai:last-child .body");
    if (!node) return;
    node.innerHTML = st.streaming.msg.content ? PR.chatSources.body(st.streaming.msg) : '<p class="thinking"><i></i><i></i><i></i></p>';
    const box = PR.$("#chatList");
    if (box.scrollHeight - box.scrollTop - box.clientHeight < 160) box.scrollTop = box.scrollHeight;
  }
  const renderLiveSoon = PR.throttle(renderLive, 60);



  /* ---------- 傳送 ---------- */
  async function send(text, noteId, only) {
    text = (text || "").trim();
    if (st.imageLoading || st.fileLoading || st.streaming || (!text && !st.images.length && !st.documents.length)) return;
    const documents = only ? [] : st.documents.slice();
    if (!text && documents.length) text = PR.t("請解釋附件的內容。");
    const images = only ? [] : st.images.map(image => image.data);
    if (!text && images.length) text = PR.t("請解釋這張圖片。");
    const rawRefs = only || sendRefs();
    const prepared = references.request(text, rawRefs);
    text = prepared.text;
    const refs = prepared.refs;
    const c = refs[0] || null;
    const answerStyle = st.answerStyle;
    const modelId = st.model;
    const chatOptions = { ...st.chatOptions };
    let t = thread();
    if (!t) { t = { id: null, title: text.slice(0, 22), messages: [], updated: PR.nowIso() }; st.threads.unshift(t); }
    t.answer_style = answerStyle;
    t.model = modelId;
    t.chat_options = chatOptions;
    const sourceScope = only ? null : st.scope;
    const contextScope = (only || st.refs.length) ? "selection" : "paper";
    const user = { role: "user", library_scope: sourceScope, content: text, anchor: c ? c.anchor : null, quote: c ? c.quote : "", note: noteId || null, refs, answer_style: answerStyle, images, documents };
    const msg = { role: "assistant", content: "", model: modelOf(modelId).label, answer_style: answerStyle };
    t.messages.push(user, msg);
    const ctrl = new AbortController();
    st.streaming = { ctrl, msg };
    if (!only) { st.images = []; st.imageError = ""; st.documents = []; st.fileError = ""; }
    st.draft = ""; st.listOpen = false; st.menuOpen = false; st.effortOpen = false; st.helpOpen = false;
    composer.write("");
    if (noteId) { PR.asking.add(noteId); PR.renderMargin(); }
    render();
    try {
      const res = await fetch("/api/p/" + PR.pid + "/chat", {
        method: "POST", signal: ctrl.signal, headers: { "Content-Type": "application/json", "X-Token": PR.token || "" },
        body: JSON.stringify({ library_scope: sourceScope, context_scope: contextScope, thread: t.local ? null : t.id, text, anchor: user.anchor, quote: user.quote, refs, note: noteId || null, model: modelId, answer_style: answerStyle, chat_options: chatOptions, images, documents }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "HTTP " + res.status);
      const reader = res.body.getReader(), dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          if (!line.trim()) continue;
          const ev = JSON.parse(line);
          if (ev.thread && (!t.id || t.local)) { t.id = ev.thread; delete t.local; st.cur = ev.thread; }
          if (ev.documents) user.documents = ev.documents;
          if (ev.model) msg.model = ev.model;
          if (ev.answer_style) msg.answer_style = t.answer_style = ev.answer_style;
          if (ev.answer_style_name) msg.answer_style_name = ev.answer_style_name;
          if (ev.sources) { msg.sources = ev.sources; msg.missing = ev.missing || []; render(); }
          if (ev.t) { msg.content += ev.t; renderLiveSoon(); }
          if (ev.done) { msg.id = ev.id; if (ev.usage) msg.usage = ev.usage; if (ev.usage && ev.usage.limits) st.limits = { limits: ev.usage.limits, at: Date.now() / 1000 }; }
          if (ev.error) msg.error = ev.error;
        }
      }
    } catch (e) {
      if (e.name === "AbortError") msg.content += "\n\n" + PR.t("（已停止）");
      else msg.error = PR.t("沒能回答：{msg}", { msg: PR.errorText(e) });
    }
    st.streaming = null;
    if (msg.error && !only) {
      st.documents = documents;
      st.images = images.map(data => ({data})).concat(st.images).slice(0, 4);
      st.draft = composer.read() || text;
      composer.write(st.draft);
    }
    // 首次提問在服務端分配 ID 前失敗，也應能切到新對話或重試。
    if (!t.id) { t.id = "local-" + (++st.localSeq); t.local = true; st.cur = t.id; }
    t.updated = PR.nowIso();
    if (noteId) { PR.asking.delete(noteId); setTimeout(() => PR.poll && PR.poll(), 300); }
    if (!only) { st.refs = []; st.noAuto = false; autoContext(); }  // 問完清掉引用，回到“正在讀”
    render();
  }

  /* ---------- 事件 ---------- */
  document.addEventListener("click", async (e) => {
    if (!e.target.closest("#chatpanel")) return;
    const b = e.target.closest("[data-c]");
    if (!b) { if ((st.menuOpen && !e.target.closest(".ch-menu")) || (st.styleOpen && !e.target.closest(".ch-style-menu")) || (st.usageOpen && !e.target.closest(".us-pop"))) { st.menuOpen = st.styleOpen = st.usageOpen = false; render(); } return; }
    const c = b.dataset.c;
    const row = b.closest(".ch-thread[data-t]");
    if (c === "close") return PR.toggleChat(false);
    if (c === "attach") return PR.$("#chatFileInput")?.click();
    if (c === "unfile") { st.documents.splice(Number(b.dataset.i), 1); st.fileError = ""; return render(); }
    if (c === "unimage") { st.images.splice(Number(b.dataset.i), 1); st.imageError = ""; render(); return focusInput(); }
    if (c === "list") { st.listOpen = !st.listOpen; st.menuOpen = st.styleOpen = false; return render(); }
    if (c === "scope" && !st.streaming) return PR.chatSources.open(st.scope, (value) => { st.scope = value; render(); focusInput(); });
    if (c === "new") { if (st.streaming) return; st.chatOptions = {}; st.scope = null; st.effortOpen = false; st.cur = null; st.listOpen = false; st.model = st.def; st.answerStyle = defaultStyle; pickedStyle = false; st.styleOpen = false; st.refs = []; st.noAuto = false; resetAttachments(); st.draft = ""; composer.write(""); autoContext(); render(); return focusInput(); }
    if (c === "manage-templates" && !st.streaming) {
      st.styleOpen = false;
      render();
      return styles.manage(st.answerStyle, defaultStyle, () => {
        st.answerStyle = styles.resolve(st.answerStyle);
        render();
      });
    }
    if (c === "style") { if (st.streaming) return; st.styleOpen = !st.styleOpen; st.menuOpen = st.listOpen = st.usageOpen = false; return render(); }
    if (c === "style-pick") {
      if (st.streaming) return;
      st.answerStyle = styles.resolve(b.dataset.s); pickedStyle = true;
      st.styleOpen = false;
      const t = thread();
      if (t) t.answer_style = st.answerStyle;
      return render();
    }
    if (c === "effort-level") { if (st.streaming) return; const m = modelOf(st.model); st.chatOptions.reasoning_effort = b.dataset.effort === PR.chatEffort.fallback(st, m) && !m.reasoning_effort ? "" : b.dataset.effort; return render(); }  // 選單不關；點的就是預設檔就不傳，跟著 CLI
    if (c === "menu") { st.menuOpen = !st.menuOpen; st.listOpen = st.styleOpen = st.usageOpen = false; return render(); }
    if (c === "usage") { st.usageOpen = !st.usageOpen; st.listOpen = st.menuOpen = st.styleOpen = false; return render(); }
    if (c === "model") { if (st.streaming) return; st.chatOptions = {}; st.model = b.dataset.m; st.menuOpen = false; return render(); }
    if (c === "manage") { st.menuOpen = false; render(); return PR.openSettings("chat"); }
    if (c === "send") return send(composer.read());
    if (c === "stop" && st.streaming) return st.streaming.ctrl.abort();
    if (c === "suggest") return send(b.textContent);
    if (c === "unref") { st.refs.splice(+b.dataset.i, 1); return render(); }
    if (c === "noauto") { st.noAuto = true; return render(); }
    if (c === "go") return PR.jumpTo("b-" + b.dataset.anchor);
    if ((c === "rename" || c === "del") && st.streaming) return PR.toast(PR.t("請先停止當前回答，再修改對話"));
    if (c === "rename" && row) {
      const t = st.threads.find((x) => x.id === row.dataset.t);
      if (!t) return;
      const title = await PR.promptText({ title: PR.t("對話改名"), value: t.title, ok: PR.t("改名"), at: row });
      if (title) { t.title = title; if (!t.local) await PR.api("/api/p/" + PR.pid + "/chat/rename", { method: "POST", body: { thread: t.id, title: t.title } }); render(); }
      return;
    }
    if (c === "del" && row) {
      const t = st.threads.find((x) => x.id === row.dataset.t);
      if (!t) return;
      if (!(await PR.confirm({ title: PR.t("刪除這個對話？"), body: PR.t("「{title}」。已經放到頁邊的討論不受影響。", { title: t.title }), ok: PR.t("刪除"), danger: true, at: row }))) return;
      if (!t.local) await PR.api("/api/p/" + PR.pid + "/chat/delete", { method: "POST", body: { thread: t.id } });
      st.threads = st.threads.filter((x) => x !== t);
      if (st.cur === t.id) { resetAttachments(); st.cur = null; st.scope = null; st.answerStyle = defaultStyle; pickedStyle = false; }
      return render();
    }
    const card = b.closest(".cm.ai");
    if (!card) return;
    const mid = card.dataset.id;
    let t = thread();
    let m = t && (t.messages || []).find((x) => x.id === mid);
    if (!m) {
      t = st.threads.find((th) => (th.messages || []).some((x) => x.id === mid)) || t;
      m = t && (t.messages || []).find((x) => x.id === mid);
    }
    const tid = (t && t.id) || st.cur;
    if (c === "export-md" && m) return PR.exportChatMarkdown(tid, m.id, b);
    if (c === "export-obsidian" && m) return PR.exportChatObsidian(tid, m.id, b);
    if (c === "copy" && m) return copyAnswer(b, m.content);
    if (c === "pin" && m) {
      try {
        await PR.api("/api/p/" + PR.pid + "/chat/pin", { method: "POST", body: { thread: tid, id: m.id } });
        PR.toast(PR.t("已放到頁邊")); setTimeout(() => PR.poll && PR.poll(), 200);
      } catch (err) { PR.toast(PR.t("沒放成：{msg}", { msg: PR.esc(err.message) })); }
    }
  });
  document.addEventListener("click", (e) => {  // 點對話列表裡的一行：切過去
    const row = e.target.closest("#chatpanel .ch-thread[data-t]");
    if (!row || e.target.closest("[data-c]") || st.streaming) return;
    if (st.cur !== row.dataset.t) resetAttachments();
    st.cur = row.dataset.t; st.listOpen = false;
    const t = thread();
    if (t && t.model && st.models.some((m) => m.id === t.model)) st.model = t.model;
    st.scope = lastScope(t);
    st.answerStyle = styleOfThread(t);
    st.chatOptions = { ...((t && t.chat_options) || {}) }; st.effortOpen = false; st.styleOpen = false;
    render();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && (st.effortOpen || st.menuOpen || st.styleOpen)) { st.effortOpen = st.menuOpen = st.styleOpen = false; render(); return; }
    if (e.target.id !== "chatInput") return;
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(e.target.value); }
    if (e.key === "Escape") e.target.blur();
  });
  document.addEventListener("input", (e) => { if (e.target.id === "chatInput" && "value" in e.target) PR.autosize(e.target); });
  /* 讀到別處時，上下文跟著換成當前段（手動指定的不動） */
  window.addEventListener("scroll", PR.debounce(() => {
    if (!PR.chatOpen() || st.streaming) return;
    const before = st.auto && st.auto.anchor;
    autoContext();
    if ((st.auto && st.auto.anchor) === before || st.refs.length || st.noAuto) return;
    const el = PR.$(".chip-ctx.auto > span");
    if (el && st.auto) { el.textContent = references.label(st.auto); el.parentElement.title = PR.t("會帶上你正在讀的這段：") + references.label(st.auto); } else render();
  }, 400), { passive: true });
})(window.PR);
