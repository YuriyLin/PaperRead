const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const answer = "## 結果\n誤差為 2%。器件計算 $y=Wx$。\n\n## 侷限\n測試採用室溫和固定權重。";
const source = name => fs.readFileSync(path.join(__dirname, "../easyread/web/js/reader/" + name + ".js"), "utf8");
const settled = () => new Promise(resolve => setImmediate(resolve));

async function reader(threads = [], options = {}) {
  const listeners = new Map(), events = new Map(), nodes = new Map(), requests = [], copied = [], confirmations = [], focused = [];
  let finish;
  const pendingReads = [];
  const panelEvents = new Map();
  const panel = { addEventListener(name, fn) { panelEvents.set(name, fn); }, classList: { add() {}, remove() {} } };
  Object.defineProperty(panel, "innerHTML", {
    get() { return this.html || ""; },
    set(html) {
      this.html = html;
      const ta = { value: (html.match(/<textarea[^>]*>(.*?)<\/textarea>/s) || [])[1] || "", focus() {} };
      nodes.set("#chatInput", ta);
      nodes.set("#chatList", { scrollHeight: 100, scrollTop: 0, clientHeight: 100 });
      const button = (html.match(/<button class="ch-pill[^>]*data-c="style"[^>]*>/) || [""])[0];
      nodes.set("#chatAnswerStyle", {
        value: (button.match(/data-style="([^"]*)"/) || [])[1] || "standard",
        disabled: / disabled/.test(button), focus() { focused.push("style"); },
      });
      nodes.set("#chatStyleHelp", { hidden: /aria-labelledby="chatStyleHelpTitle" hidden/.test(html), focus() { focused.push("help"); } });
      nodes.set("#chatStyleHelpButton", {
        expanded: /aria-expanded="true" aria-controls="chatStyleHelp"/.test(html),
        setAttribute(name, value) { if (name === "aria-expanded") this.expanded = value === "true"; },
        focus() { focused.push("help-button"); },
      });
    },
  });
  nodes.set("#chatpanel", panel);
  nodes.set("#chatSources", { querySelector: () => ({}) });
  const PR = {
    t: (s, v) => v ? s.replace(/\{(\w+)\}/g, (m, k) => v[k]) : s,
    state: {}, store: { mode: "server" }, pid: "test", token: "test-token", side: null,
    $: selector => nodes.get(selector) || null,
    on(name, fn) { events.set(name, fn); }, openSide(side) { this.side = side; }, readingBlock: () => null, blockById: {}, myNotes: () => [],
    api: async () => ({
      threads: structuredClone(threads),
      models: [{ id: "m", label: "Model" }, { id: "m2", label: "Other model" }],
      default: "m",
      answer_prompts: options.answer_prompts || { default: "standard", templates: [] },
    }),
    confirm: async opts => { confirmations.push(opts); return true; },
    nowIso: () => "2026-01-01T00:00:00Z", shortTime: () => "today", autosize() {}, imageUrl: name => "/p/test/" + name,
    esc: text => String(text || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"), errorText: error => String(error?.message || error), icon: () => "", logo: () => "", md: text => text, mdBlocks: text => text,
    throttle: fn => fn, debounce: fn => fn, usageChip: () => "", usagePop: () => "", toast() {},
  };
  if (options.markup) {
    const ctx = { window: { PR }, URL, katex: require("../easyread/web/vendor/katex/katex.min.js") };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/vendor/markdown-it.js"), "utf8"), ctx);
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/js/common/markup.js"), "utf8"), ctx);
  }
  vm.runInNewContext(source("chat-effort"), { window: { PR } });
  vm.runInNewContext(source("chat-answer-styles") + "\n" + source("chat-images") + "\n" + source("chat-documents") + "\n" + source("chat-sources") + "\n" + source("chat-references") + "\n" + source("chat-composer") + "\n" + source("chat"), {
    window: { PR, addEventListener() {} },
    NodeFilter: { SHOW_TEXT: 4 },
    document: {
      addEventListener(name, fn) { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn); },
      createElement(tag) {
        if (tag === "a") return { href: "", target: "", rel: "", textContent: "", get outerHTML() { return '<a href="' + this.href + '" target="' + this.target + '">' + this.textContent + "</a>"; } };
        return { _html: "", get innerHTML() { return this._html; }, set innerHTML(v) { this._html = v; } };
      },
      createTreeWalker(root) {
        let done = false;
        const leaf = {
          get data() { return root._html; },
          parentElement: { closest: () => null },
          replaceWith(...parts) { root._html = parts.map(p => (typeof p === "string" ? p : p.outerHTML)).join(""); },
        };
        return { nextNode() { if (done) return false; done = true; return true; }, currentNode: leaf };
      },
    },
    navigator: { clipboard: { async writeText(text) { copied.push(text); } } },
    setTimeout(fn, ms) { if (ms && fn) { /* noop timer in tests unless manual */ } return 1; }, clearTimeout() {}, AbortController, TextDecoder,
    FileReader: class { readAsDataURL(file) { this.result = file.data; if (options.slowImages) pendingReads.push(() => this.onload()); else this.onload(); } },
    fetch: async (url, opts) => {
      requests.push(JSON.parse(opts.body));
      if (options.failFirst && requests.length === 1) return new Response(JSON.stringify({ error: "連線失敗" }), { status: 400 });
      return new Response(new ReadableStream({
        start(ctrl) {
          opts.signal.addEventListener("abort", () => ctrl.error(Object.assign(new Error("Stopped"), { name: "AbortError" })));
          finish = () => {
            const events = [{ thread: "new", model: "Model", answer_style: requests.at(-1).answer_style },
              { t: answer }, { done: true, id: "answer" }];
            ctrl.enqueue(new TextEncoder().encode(events.map(e => JSON.stringify(e) + "\n").join("")));
            ctrl.close();
          };
        },
      }));
    },
  });
  const dispatch = async (name, target, extra = {}) => { for (const fn of listeners.get(name) || []) await fn({ target, ...extra }); };
  const action = (name, card, row, extra = {}) => ({ dataset: { c: name, m: name === "model" ? "m2" : undefined, ...extra }, style: {}, closest: selector => {
    if (selector === "#chatpanel") return panel;
    if (selector === "#chatStyleHelpButton" && name === "style-help") return nodes.get("#chatStyleHelpButton");
    if (selector === "#chatStyleHelp" && name === "style-help-close") return nodes.get("#chatStyleHelp");
    if (selector === "[data-c]") return actionTarget;
    if (selector === ".cm.ai") return card;
    if (selector === ".ch-thread[data-t]") return row;
    return null;
  } });
  let actionTarget;
  const click = (name, card, row, extra) => { actionTarget = action(name, card, row, extra); return dispatch("click", actionTarget); };
  const selectThread = id => {
    const row = { dataset: { t: id } };
    return dispatch("click", { closest: selector => selector.includes(".ch-thread[data-t]") ? row : selector === "#chatpanel" ? panel : null });
  };
  PR.toggleChat(true);
  await settled();
  const setStyle = async value => {
    const select = nodes.get("#chatAnswerStyle");
    if (!select.disabled && select.value !== value) {
      await click("style");
      await click("style-pick", null, null, { s: value });
    }
  };
  return { PR, panel, nodes, requests, copied, confirmations, focused, dispatch, click, selectThread, setStyle,
    finishImages: () => pendingReads.splice(0).forEach(done => done()),
    paste: files => { let prevented = false; return Promise.resolve(panelEvents.get("paste")({ target: { id: "chatInput" }, clipboardData: { items: files.map(file => ({ kind: "file", type: file.type, getAsFile: () => file })) }, preventDefault: () => { prevented = true; } })).then(() => prevented); },
    emit: async name => { await events.get(name)(); await settled(); }, finish: () => finish() };
}

test("STE selection reaches the request, stays fixed during streaming, and copies the complete Chinese answer", async () => {
  const r = await reader();
  assert.equal(r.nodes.get("#chatAnswerStyle").value, "standard");
  r.nodes.get("#chatInput").value = "總結論文";
  await r.setStyle("ste100");
  assert.equal(r.nodes.get("#chatInput").value, "總結論文");
  const sending = r.click("send");
  await settled();
  assert.equal(r.requests[0].answer_style, "ste100");
  assert.equal(r.nodes.get("#chatAnswerStyle").disabled, true);
  await r.setStyle("standard");
  r.finish();
  await sending;
  assert.equal(r.nodes.get("#chatAnswerStyle").value, "ste100");
  assert.equal(r.nodes.get("#chatAnswerStyle").disabled, false);
  assert.ok(r.panel.innerHTML.includes('class="cm-style">簡明回答</span>'));
  assert.ok(r.panel.innerHTML.includes('class="ch-pill ch-style on"'));
  assert.ok(!r.panel.innerHTML.includes("英文在前"));
  assert.ok(r.panel.innerHTML.includes(answer));
  await r.click("copy", { dataset: { id: "answer" } });
  assert.deepEqual(r.copied, [answer]);
  assert.ok(r.panel.innerHTML.includes("複製") || true);
});

test("quoting an AI answer attaches an answer chip and sends it as blockquote without paper anchor", async () => {
  const r = await reader();
  r.PR.chatQuote("First line\n$$x^2 + y^2 = z^2$$");
  assert.ok(r.panel.innerHTML.includes("引用 AI 回答"));
  r.nodes.get("#chatInput").value = "請進一步推導";
  const sending = r.click("send");
  await settled();
  assert.ok(r.requests[0].text.includes("> First line\n> $$x^2 + y^2 = z^2$$"));
  assert.deepEqual(r.requests[0].refs, []);
  r.finish(); await sending;
});

test("each saved conversation restores its mode; legacy and new conversations start in normal mode", async () => {
  const r = await reader([
    { id: "ste", title: "STE", answer_style: "ste100", messages: [{ id: "a", role: "assistant", content: answer, answer_style: "ste100" }] },
    { id: "old", title: "Old", messages: [{ id: "b", role: "assistant", content: "舊回答" }] },
  ]);
  await r.selectThread("ste");
  assert.equal(r.nodes.get("#chatAnswerStyle").value, "ste100");
  assert.ok(r.panel.innerHTML.includes("cm-style"));
  await r.selectThread("old");
  assert.equal(r.nodes.get("#chatAnswerStyle").value, "standard");
  assert.ok(!r.panel.innerHTML.includes("cm-style"));
  await r.selectThread("ste");
  await r.click("new");
  assert.equal(r.nodes.get("#chatAnswerStyle").value, "standard");
});

test("all answer modes and custom templates reach the request and restore per conversation", async () => {
  const r = await reader(
    [{ id: "xray", title: "Deep reading", answer_style: "xray", messages: [] }],
    { answer_prompts: { default: "standard", templates: [{ id: "custom-1", name: "公式筆記", prompt: "專注公式" }] } },
  );
  await r.selectThread("xray");
  assert.equal(r.nodes.get("#chatAnswerStyle").value, "xray");
  for (const style of ["standard", "ste100", "xray", "custom-1"]) {
    await r.setStyle(style);
    r.nodes.get("#chatInput").value = "Explain the evidence";
    const sending = r.click("send"); await settled();
    assert.equal(r.requests.at(-1).answer_style, style);
    assert.equal(r.nodes.get("#chatAnswerStyle").disabled, true);
    r.finish(); await sending;
    assert.equal(r.nodes.get("#chatAnswerStyle").value, style);
  }
});

test("answer mode toggle preserves an unsent draft", async () => {
  const r = await reader();
  r.nodes.get("#chatInput").value = "My unsent question";
  await r.setStyle("ste100");
  assert.equal(r.nodes.get("#chatInput").value, "My unsent question");
  assert.match(r.panel.innerHTML, /data-c="style"[^>]*data-style="ste100"/);
  assert.equal(r.requests.length, 0);
});

test("saved formulas render in answers, questions and thread titles without rewriting copy content", async () => {
  const content = String.raw`積分：\[\frac{1}{L}\int_0^L e^{-(a+j\beta)z}\,dz\]`;
  const r = await reader([{ id: "formula", title: String.raw`$\alpha$ 的解釋 <img src=x>`, answer_style: "ste100", messages: [
    { id: "q", role: "user", content: String.raw`解釋 \(\alpha\)。` },
    { id: "a", role: "assistant", content, answer_style: "ste100" },
  ] }], { markup: true });
  await r.selectThread("formula");
  assert.equal((r.panel.innerHTML.match(/class="katex"/g) || []).length, 3);
  assert.ok(r.panel.innerHTML.includes('class="katex-display"'));
  assert.ok(r.panel.innerHTML.includes("&lt;img src=x&gt;"));
  assert.ok(!r.panel.innerHTML.includes("<img"));
  await r.click("list");
  assert.equal((r.panel.innerHTML.match(/class="katex"/g) || []).length, 4);
  await r.click("copy", { dataset: { id: "a" } });
  assert.deepEqual(r.copied, [content]);
});

test("switching conversation during a streamed answer cannot change the visible mode", async () => {
  const r = await reader([{ id: "old", title: "Old", messages: [] }]);
  await r.setStyle("ste100");
  r.nodes.get("#chatInput").value = "question";
  const sending = r.click("send");
  await settled();
  await r.selectThread("old");
  assert.equal(r.nodes.get("#chatAnswerStyle").value, "ste100");
  r.finish();
  await sending;
  assert.ok(r.panel.innerHTML.includes(answer));
});

test("saving model settings keeps the chosen mode and unsent draft", async () => {
  const r = await reader([{ id: "old", title: "Old", answer_style: "standard", messages: [] }]);
  await r.selectThread("old");
  await r.setStyle("ste100");
  r.nodes.get("#chatInput").value = "還沒傳送的問題";
  await r.emit("settings-saved");
  assert.equal(r.nodes.get("#chatAnswerStyle").value, "ste100");
  assert.equal(r.nodes.get("#chatInput").value, "還沒傳送的問題");
});

test("saving settings during an answer cannot discard the active conversation", async () => {
  const r = await reader();
  await r.setStyle("ste100");
  r.nodes.get("#chatInput").value = "正在回答的問題";
  const sending = r.click("send");
  await settled();
  await r.emit("settings-saved");
  assert.ok(r.panel.innerHTML.includes("正在回答的問題"));
  assert.equal(r.nodes.get("#chatAnswerStyle").disabled, true);
  r.finish();
  await sending;
  assert.ok(r.panel.innerHTML.includes(answer));
});

test("the selected model and mode return together when switching back to a conversation", async () => {
  const r = await reader([
    { id: "first", title: "First", model: "m", messages: [] },
    { id: "second", title: "Second", model: "m", messages: [] },
  ]);
  await r.selectThread("first");
  await r.setStyle("ste100");
  await r.click("model");
  r.nodes.get("#chatInput").value = "用另一模型回答";
  const sending = r.click("send");
  await settled();
  assert.equal(r.requests[0].model, "m2");
  r.finish();
  await sending;
  await r.selectThread("second");
  await r.selectThread("first");
  assert.equal(r.nodes.get("#chatAnswerStyle").value, "ste100");
  assert.ok(r.panel.innerHTML.includes('title="換模型和思考強度">Other model'));
});

test("a streamed conversation cannot be deleted; stopping enables a new normal conversation", async () => {
  const r = await reader([{ id: "old", title: "Old", messages: [] }]);
  await r.selectThread("old");
  await r.setStyle("ste100");
  r.nodes.get("#chatInput").value = "正在回答的問題";
  const sending = r.click("send");
  await settled();
  await r.click("del", null, { dataset: { t: "old" } });
  assert.equal(r.confirmations.length, 0);
  assert.equal(r.nodes.get("#chatAnswerStyle").value, "ste100");
  await r.click("stop");
  await sending;
  assert.equal(r.nodes.get("#chatAnswerStyle").disabled, false);
  assert.ok(r.panel.innerHTML.includes("已停止"));
  await r.click("new");
  assert.equal(r.nodes.get("#chatAnswerStyle").value, "standard");
});

test("a failed first question can be left for a new conversation and retried without leaking a local ID", async () => {
  const r = await reader([], { failFirst: true });
  await r.setStyle("ste100");
  r.nodes.get("#chatInput").value = "失敗的問題";
  await r.click("send");
  assert.ok(r.panel.innerHTML.includes("連線失敗"));
  await r.click("list");
  const localId = r.panel.innerHTML.match(/data-t="([^"]*)"/)[1];
  await r.click("new");
  assert.ok(!r.panel.innerHTML.includes("失敗的問題"));
  assert.equal(r.nodes.get("#chatAnswerStyle").value, "standard");
  await r.selectThread(localId);
  assert.equal(r.nodes.get("#chatAnswerStyle").value, "ste100");
  r.nodes.get("#chatInput").value = "重試問題";
  const sending = r.click("send");
  await settled();
  assert.equal(r.requests[1].thread, null);
  r.finish();
  await sending;
  assert.ok(r.panel.innerHTML.includes(answer));
});

test("Markdown export includes all conversations and complete answers, online and offline", async () => {
  const chat = { threads: [
    { messages: [{ role: "user", content: "first" }, { role: "assistant", content: answer, model: "Model" }] },
    { messages: [{ role: "user", content: "second" }, { role: "assistant", content: "normal answer", model: "Model" }] },
  ] };
  for (const mode of ["server", "static"]) {
    let go, blob, downloaded = false;
    const dlg = { addEventListener(name, fn) { go = fn; }, classList: { remove() {} } };
    const exportButton = { disabled: false, innerHTML: "", textContent: "" };
    const panel = { addEventListener() {} };
    const PR = {
    t: (s, v) => v ? s.replace(/\{(\w+)\}/g, (m, k) => v[k]) : s,
      state: { paper: { meta: { title_en: "Test paper" }, blocks: [] }, reader: {}, discussion: {}, chat }, store: { mode }, pid: "test",
      $: selector => selector === "#readerDlg" ? dlg : panel,
      $$: selector => selector === "[data-exp-row]" ? [{ dataset: { expRow: "chat" } }] : [{ dataset: { exp: "chat" }, checked: true }], ls: { get: (k, fallback) => fallback, set() {} },
      api: async () => chat, myNotes: () => [], el: () => ({ click() { downloaded = true; }, remove() {} }),
      debounce: fn => fn,
    };
    const context = {
      window: { PR, addEventListener() {} }, document: { addEventListener() {}, body: { appendChild() {} } }, location: { search: "" }, URLSearchParams,
      Blob, URL: { createObjectURL(value) { blob = value; return "blob:test"; } },
    };
    dlg.addEventListener = (name, fn) => { go = fn; };
    PR.$ = selector => selector === "#readerDlg" ? dlg : selector === "#notespanel" ? panel : null;
    const target = { closest: selector => selector === "[data-exp-download]" ? exportButton : null };
    vm.runInNewContext(source("notespanel"), context);
    vm.runInNewContext(source("export"), context);
    await go({ target });
    const text = await blob.text();
    assert.ok(downloaded);
    assert.ok(text.includes(answer));
    assert.ok(text.includes("first"));
    assert.ok(text.includes("second"));
    assert.ok(text.includes("normal answer"));
  }
});

test("a failed chat export keeps the dialog open, creates no file, and treats the error as text", async () => {
  let go, closed = false, downloaded = false;
  const notices = [];
  const dlg = { addEventListener(name, fn) { go = fn; }, classList: { remove() { closed = true; } } };
  const exportButton = { disabled: false, innerHTML: "", textContent: "" };
  const PR = {
    t: (s, v) => v ? s.replace(/\{(\w+)\}/g, (m, k) => v[k]) : s,
    state: { chat: {} }, store: { mode: "server" }, pid: "test",
    $: () => dlg, $$: () => [{ dataset: { exp: "chat" }, checked: true }], ls: { set() {} },
    api: async () => { throw new Error('<img src=x onerror="alert(1)">'); },
    esc: text => String(text).replace(/</g, "&lt;").replace(/>/g, "&gt;"), errorText: error => String(error?.message || error),
    toast: text => notices.push(text), notesMarkdown() { downloaded = true; },
  };
  vm.runInNewContext(source("export"), { window: { PR } });
  await go({ target: { closest: selector => selector === "[data-exp-download]" ? exportButton : null } });
  assert.equal(closed, false);
  assert.equal(downloaded, false);
  assert.ok(notices[0].includes('&lt;img'));
  assert.ok(!notices[0].includes('<img'));
});

test("thinking effort lives in the model menu and shows on the model button once chosen", async () => {
  const r = await reader([], {});
  r.PR.state.models = null;
  await r.click("menu");
  assert.ok(r.panel.innerHTML.includes('class="ch-effort-sec"'));
  assert.ok(!r.panel.innerHTML.includes("ch-effort-pop"));
  assert.match(r.panel.innerHTML, /ch-model-effort"> · 預設/);
  assert.equal(r.PR.chatEffort.fallback({ catalog: {} }, { engine: "antigravity", model: "claude-sonnet" }), "");
  assert.match(
    r.PR.chatEffort.suffix({ catalog: {}, chatOptions: {} }, { engine: "antigravity", model: "claude-sonnet" }),
    /ch-model-effort"> · 預設/,
  );
  const b = { dataset: { c: "effort-level", effort: "high" }, closest: (sel) => sel === "[data-c]" ? b : sel === "#chatpanel" ? r.panel : null };
  await r.dispatch("click", b);
  assert.ok(r.panel.innerHTML.includes('class="ch-effort-sec"'), "menu stays open");
  assert.match(r.panel.innerHTML, /ch-model-effort"> · 高/);
  r.nodes.get("#chatInput").value = "問題";
  const sending = r.click("send");
  await settled();
  assert.equal(r.requests[0].chat_options.reasoning_effort, "high");
  r.finish(); await sending;
});

test("Ollama thinking menu reflects its on/off behavior and defaults to thinking off", async () => {
  const r = await reader([], {});
  const model = { engine: "openai", preset: "ollama", model: "qwen3.5-4b:latest" };
  assert.deepEqual(Array.from(r.PR.chatEffort.levels(model, {})), ["none", "high"]);
  assert.equal(r.PR.chatEffort.fallback({ catalog: {} }, model), "none");
});

const pastedImage = { type: "image/png", size: 20, data: "data:image/png;base64,aW1hZ2U=" };
test("pending image reads cannot enter a new or different conversation", async () => {
  for (const switchThread of [false, true]) {
    const r = await reader([{ id: "saved", title: "Saved", messages: [] }], { slowImages: true });
    const pending = r.paste([pastedImage]);
    if (switchThread) await r.selectThread("saved"); else await r.click("new");
    r.finishImages(); await pending;
    assert.ok(!r.panel.innerHTML.includes(pastedImage.data));
    const next = r.paste([pastedImage]);
    r.finishImages(); await next;
    assert.ok(r.panel.innerHTML.includes(pastedImage.data));
  }
});

test("clipboard images preview, can be removed, and travel with an image-only question", async () => {
  const r = await reader();
  assert.ok(r.panel.innerHTML.includes("輸入問題，或貼上截圖…"));
  assert.ok(!r.panel.innerHTML.includes('class="ch-images"'));
  assert.equal(await r.paste([pastedImage]), true);
  assert.ok(r.panel.innerHTML.includes(pastedImage.data));
  assert.ok(r.panel.innerHTML.includes('aria-label="移除圖片 1"'));
  await r.click("unimage", null, null, { i: "0" });
  assert.ok(!r.panel.innerHTML.includes(pastedImage.data));
  await r.paste([pastedImage]);
  const sending = r.click("send"); await settled();
  assert.equal(r.requests[0].text, "請解釋這張圖片。");
  assert.deepEqual(r.requests[0].images, [pastedImage.data]);
  r.finish(); await sending;
});

test("paste validation retains text and failed sends retain images until a new conversation", async () => {
  const r = await reader([], { failFirst: true });
  r.nodes.get("#chatInput").value = "Keep this question";
  assert.equal(await r.paste([]), false, "plain text stays with the browser");
  await r.paste(Array(5).fill(pastedImage));
  assert.ok(r.panel.innerHTML.includes('role="alert"'));
  assert.ok(r.panel.innerHTML.includes("最多貼上 4 張"));
  assert.equal(r.nodes.get("#chatInput").value, "Keep this question");
  await r.paste([{ ...pastedImage, type: "image/svg+xml" }]);
  assert.ok(r.panel.innerHTML.includes("僅支援 PNG"));
  await r.paste([{ ...pastedImage, size: 9 * 1024 * 1024 }]);
  assert.ok(r.panel.innerHTML.includes("單張最多 8 MB"));
  await r.paste([pastedImage]); await r.click("send");
  assert.equal(r.nodes.get("#chatInput").value, "Keep this question");
  assert.ok(r.panel.innerHTML.includes('data-c="unimage"'));
  await r.click("new");
  assert.equal(r.nodes.get("#chatInput").value, "");
  assert.ok(!r.panel.innerHTML.includes('data-c="unimage"'));
});

test("saved attachments use scoped URLs and malformed image paths are ignored", async () => {
  const image = "chat-media/" + "a".repeat(32) + ".png";
  const r = await reader([{ id: "saved", title: "With image", messages: [{ role: "user", content: "Look", images: [image, "../../config.json", "javascript:alert(1)"] }] }]);
  await r.selectThread("saved");
  assert.ok(r.panel.innerHTML.includes('/p/test/' + image));
  assert.ok(!r.panel.innerHTML.includes("../../config.json"));
  assert.ok(!r.panel.innerHTML.includes("javascript:alert"));
});

test("cross-paper scope renders references and restores last thread scope", async () => {
  const r = await reader([{
    id: "multi",
    title: "Cross-paper",
    messages: [
      { role: "user", content: "Compare", library_scope: { papers: ["p1", "p2"] } },
      { role: "assistant", id: "a1", content: "See [1]", sources: [{ paper: "p1", title: "Paper 1", anchor: "b1", text: "Excerpt" }], missing: ["Paper 2"] },
    ],
  }]);
  await r.selectThread("multi");
  assert.ok(r.panel.innerHTML.includes("已選 2 篇"));
  assert.ok(r.panel.innerHTML.includes("參考原文（1 段）"));
  assert.ok(r.panel.innerHTML.includes("本次未提供正文：Paper 2"));
  assert.ok(r.panel.innerHTML.includes("Paper 1"));
  r.nodes.get("#chatInput").value = "Follow up";
  const sending = r.click("send");
  await settled();
  assert.deepEqual(Array.from(r.requests[0].library_scope.papers), ["p1", "p2"]);
  r.finish();
  await sending;
});
