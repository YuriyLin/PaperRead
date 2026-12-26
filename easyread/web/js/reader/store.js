/* 閱讀頁的資料與儲存。
   - paper / discussion / layout / job 來自翻譯方，只讀；
   - reader（我的修改、筆記、手寫、論文筆記、進度）只透過「操作」改：先進瀏覽器裡的待存佇列，再發給本機服務，
     服務確認寫進 reader.json 後才從佇列刪。斷網、服務沒開、頁面崩了，佇列都還在，下次自動補發。
   - 離線版（匯出的單檔案）沒有服務，佇列本身就是儲存，可匯出後並回。 */
(function (PR) {
  "use strict";
  const S = (PR.state = { paper: null, discussion: { entries: [] }, reader: {}, layout: {}, item: {}, job: {}, symbols: {}, images: {}, versions: {}, engine: "none" });
  let mode = "server";
  let serverReader = null;
  let outbox = [];
  let outboxKey = "";
  let flushing = false, retryMs = 1500, retryT = null, flushT = null;
  const client = PR.uid("c");
  PR.pid = decodeURIComponent((location.pathname.match(/\/read\/([^/]+)/) || [])[1] || "");
  const base = () => "/api/p/" + PR.pid;

  PR.store = { get mode() { return mode; }, get pending() { return outbox.length; } };

  /* ---------- 和 Python store.apply_ops 同一套規則 ---------- */
  function applyOps(reader, ops) {
    reader.edits = reader.edits || {};
    reader.notes = reader.notes || {};
    reader.ai_annotations = reader.ai_annotations || {};
    reader.ink = reader.ink || {};
    reader.stickers = reader.stickers || {};
    reader.progress = reader.progress || {};
    for (const op of ops) {
      const at = op.at || PR.nowIso();
      if (op.op === "edit") {
        const cur = reader.edits[op.block];
        if (cur && (cur.at || "") > at) continue;
        if (op.zh == null) { if (cur) reader.edits[op.block] = { reverted: true, prev: cur.zh, at }; }
        else {
          const e = { zh: op.zh, base: op.base || "", at };
          if (cur && cur.zh && cur.zh !== op.zh) e.prev = cur.zh;
          reader.edits[op.block] = e;
        }
      } else if (op.op === "note") {
        const cur = reader.notes[op.note.id];
        if (cur && (cur.updated || "") > (op.note.updated || "")) continue;
        reader.notes[op.note.id] = JSON.parse(JSON.stringify(op.note));
      } else if (op.op === "note_del") {
        const cur = reader.notes[op.id];
        if (!cur || at >= (cur.updated || "")) reader.notes[op.id] = { ...(cur || { id: op.id }), deleted: true, updated: at };
      } else if (op.op === "ai_annotation") {
        const annotation = op.annotation || {};
        const id = annotation.annotation_id || annotation.id;
        const cur = id && reader.ai_annotations[id];
        if (id && (!cur || (annotation.updated_at || at) >= (cur.updated_at || ""))) reader.ai_annotations[id] = { ...annotation, annotation_id: id };
      } else if (op.op === "ink" || op.op === "ink_del") {
        const stroke = op.op === "ink" ? op.stroke : { id: op.id };
        const id = stroke && String(stroke.id || "");
        const cur = id && reader.ink[id];
        if (id && (!cur || at >= (cur.updated || ""))) reader.ink[id] = op.op === "ink"
          ? { ...stroke, updated: at }
          : { ...(cur || { id }), deleted: true, updated: at };
      } else if (op.op === "sticker" || op.op === "sticker_del") {
        const sticker = op.op === "sticker" ? op.sticker : { id: op.id };
        const id = sticker && String(sticker.id || "");
        const cur = id && reader.stickers[id];
        if (id && (!cur || at >= (cur.updated || ""))) reader.stickers[id] = op.op === "sticker"
          ? { ...sticker, updated: at }
          : { ...(cur || { id }), deleted: true, updated: at };
      } else if (op.op === "symbol_note") {
        const own = (reader.symbol_notes = reader.symbol_notes || {});
        if (op.key && at >= ((own[op.key] || {}).at || "")) own[op.key] = { text: String(op.text || "").trim().slice(0, 400), at };
      } else if (op.op === "paper_note") {
        const cur = reader.paper_note || {};
        if (at >= (cur.at || "")) reader.paper_note = { body: op.body || "", at };
      } else if (op.op === "progress") {
        if (at >= (reader.progress.at || "")) {
          Object.assign(reader.progress, { block: op.block, at });
          delete reader.progress.off;
          for (const key of ["ratio", "off"]) if (op[key] != null) reader.progress[key] = op[key];
        }
      }
    }
    return reader;
  }

  function rebuildReader() { S.reader = applyOps(JSON.parse(JSON.stringify(serverReader || {})), outbox); }
  function saveOutbox() { if (!PR.ls.set(outboxKey, outbox)) setStatus("error", PR.t("瀏覽器儲存空間已滿，修改只暫存在記憶體中，請儘快匯出")); }
  function setStatus(s, text) { PR.store.status = s; PR.emit("status", { s, text, pending: outbox.length }); }
  function statusIdle() {
    if (mode === "static") setStatus("local", outbox.length ? PR.t("儲存在此瀏覽器") : PR.t("離線版"));
    else setStatus("saved", PR.t("已儲存"));
  }

  /* 頁面呼叫這個提交修改 */
  PR.commit = function (op) {
    op.at = op.at || PR.nowIso();
    // 同一目標還沒發出去的舊操作合併掉，避免佇列無限長
    if (op.op === "note") outbox = outbox.filter((o) => !(o.op === "note" && o.note.id === op.note.id));
    if (op.op === "ink" || op.op === "ink_del") {
      const id = op.op === "ink" ? op.stroke.id : op.id;
      const current = S.reader.ink && S.reader.ink[id];
      if (current && (current.updated || "") > op.at) return;
      outbox = outbox.filter(o => !(o.op === op.op && (op.op === "ink" ? o.stroke.id : o.id) === id));
    }
    if (op.op === "sticker" || op.op === "sticker_del") {
      const id = op.op === "sticker" ? op.sticker.id : op.id;
      const current = S.reader.stickers && S.reader.stickers[id];
      if (current && (current.updated || "") > op.at) return;
      outbox = outbox.filter(o => !(o.op === op.op && (op.op === "sticker" ? o.sticker.id : o.id) === id));
    }
    if (op.op === "edit") outbox = outbox.filter((o) => !(o.op === "edit" && o.block === op.block));
    if (op.op === "symbol_note") outbox = outbox.filter((o) => !(o.op === "symbol_note" && o.key === op.key));
    if (op.op === "progress" || op.op === "paper_note") outbox = outbox.filter((o) => o.op !== op.op);
    outbox.push(op);
    saveOutbox();
    rebuildReader();
    PR.emit("reader", op);
    if (mode === "server") { if (op.op !== "progress") setStatus("saving", PR.t("儲存中")); scheduleFlush(op.op === "progress" ? 3000 : 250); }
    else statusIdle();
  };

  function scheduleFlush(ms) { clearTimeout(flushT); flushT = setTimeout(flush, ms); }

  let flushPromise = null;
  function flush(opts) {
    if (flushPromise) return flushPromise;
    if (mode !== "server" || !outbox.length) return Promise.resolve(true);
    flushPromise = sendBatch(opts).finally(() => { flushPromise = null; });
    return flushPromise;
  }

  async function sendBatch(opts) {
    flushing = true;
    const batch = outbox.slice();
    try {
      const r = await fetch(base() + "/ops", {
        method: "POST", headers: { "Content-Type": "application/json", "X-Token": PR.token || "" },
        body: JSON.stringify({ ops: batch, client }),
        keepalive: !!(opts && opts.keepalive) || batch.every(o => o.op === "progress"),
      });
      if (r.status === 403) { await reloadToken(); throw new Error("token"); }
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.status);
      const res = await r.json();
      outbox = outbox.filter((o) => !batch.includes(o));   // 已寫入磁碟的刪掉，期間新加的保留
      saveOutbox();
      serverReader = applyOps(JSON.parse(JSON.stringify(serverReader || {})), batch);
      serverReader.rev = res.rev;
      // 只認 reader 的新版本：paper / layout 等要由輪詢去取內容，這裡提前記上版本號，輪詢就以為沒變、不再重畫
      if (res.versions && res.versions.reader) S.versions.reader = res.versions.reader;
      rebuildReader();
      retryMs = 1500;
      if (outbox.length) scheduleFlush(50); else statusIdle();
      return true;
    } catch (e) {
      setStatus("offline", PR.t("未連上本機服務，{n} 筆修改暫存在瀏覽器", { n: outbox.length }));
      clearTimeout(retryT);
      retryT = setTimeout(flush, retryMs);
      retryMs = Math.min(retryMs * 2, 15000);
      return false;
    } finally {
      flushing = false;
    }
  }
  PR.flush = flush;
  /* 待發的操作立刻發出去（關頁面、退出軟體前用） */
  PR.flushPending = async (opts = {}) => {
    if (mode !== "server") return true;
    clearTimeout(flushT);
    if (opts.leaving && flushing && outbox.length) {
      // A closing document cannot wait to start its final request. Operations
      // are idempotent; retain the local queue for a safe replay on next open.
      return fetch(base() + "/ops", {
        method: "POST", keepalive: true,
        headers: { "Content-Type": "application/json", "X-Token": PR.token || "" },
        body: JSON.stringify({ ops: outbox.slice(), client }),
      }).then(r => r.ok).catch(() => false);
    }
    if (flushPromise && !await flushPromise) return false;
    while (outbox.length) if (!await flush({ keepalive: true })) return false;
    return true;
  };

  async function reloadToken() {
    try { PR.token = (await (await fetch(base() + "/state", { cache: "no-store" })).json()).token; } catch (e) { /* 下次重試 */ }
  }

  /* ---------- 載入 ---------- */
  PR.load = async function () {
    const embedded = document.getElementById("pr-data");
    if (embedded) {
      const d = JSON.parse(embedded.textContent);
      mode = "static";
      Object.assign(S, { paper: d.paper, discussion: d.discussion || { entries: [] }, layout: d.layout || {}, images: d.images || {}, item: d.item || {}, symbols: d.symbols || {}, chat: d.chat || null, demo: d.demo || null, stickerAssets: d.stickerAssets || [] });
      serverReader = d.reader || {};
      PR.pid = PR.pid || (S.paper.meta.source_sha256 || "paper").slice(0, 12);
    } else {
      if (!PR.pid) throw new Error(PR.t("網址中缺少論文 ID"));
      const r = await fetch(base() + "/state", { cache: "no-store" });
      if (!r.ok) throw new Error(r.status === 404 ? PR.t("文獻庫裡沒有這篇論文") : PR.t("讀取資料失敗（HTTP {status}）。", { status: r.status }));
      const d = await r.json();
      PR.token = d.token;
      Object.assign(S, { paper: d.paper, discussion: d.discussion, layout: d.layout || {}, item: d.item || {}, job: d.job || {}, symbols: d.symbols || {}, versions: d.versions, engine: d.engine });
      serverReader = d.reader || {};
    }
    const ov = (S.item || {}).meta_override || {};
    for (const [k, v] of Object.entries(ov)) if (v) S.paper.meta[k] = v;
    if (ov.title_zh && !ov.short_zh) {
      S.paper.meta.short_zh = PR.deriveShortTitle ? PR.deriveShortTitle(ov.title_zh, true) : ov.title_zh;
    }
    outboxKey = "pr-outbox-" + PR.pid + (mode === "static" ? "-static" : "");
    PR.paperKey = PR.pid;
    outbox = PR.ls.get(outboxKey, []);
    rebuildReader();
    if (mode === "server" && outbox.length) { setStatus("saving", PR.t("補存上次未儲存的 {n} 筆修改", { n: outbox.length })); scheduleFlush(300); }
    else statusIdle();
  };

  PR.imageUrl = (rel) => (mode === "static" ? S.images[rel] || "" : "/p/" + PR.pid + "/" + rel);
  PR.pdfUrl = (page) => (mode === "static" ? "" : "/p/" + PR.pid + "/source.pdf#page=" + page);
  PR.canAsk = () => mode === "server" && S.engine && S.engine !== "none";

  /* ---------- 輪詢：翻譯方追加討論/譯文、背景翻譯進度、另一個分頁改了筆記 ---------- */
  async function poll() {
    if (mode !== "server" || document.hidden) return;
    let v;
    try {
      v = await (await fetch(base() + "/versions", { cache: "no-store" })).json();
      if (PR.store.status === "offline") flush();
    } catch (e) {
      if (!outbox.length) setStatus("offline", PR.t("未連上本機服務（唯讀）"));
      return;
    }
    const candidates = [];
    for (const name of ["paper", "discussion", "layout", "reader", "job", "item", "symbols"]) if (v[name] && v[name] !== S.versions[name]) candidates.push(name);
    if (!candidates.length) return;
    const changed = [];
    S.readerEditsChanged = false;
    for (const name of candidates) {
      if (name === "reader" && (flushing || outbox.length)) continue; // 自己正在寫，等寫完
      const resp = await fetch(base() + "/part/" + name, { cache: "no-store" });
      if (!resp.ok) continue;
      const d = await resp.json();
      if (!d || d.version == null) continue;
      S.versions[name] = d.version;
      if (name === "reader") {
        const prevEdits = JSON.stringify((serverReader && serverReader.edits) || {});
        serverReader = d.data || {};
        S.readerEditsChanged = prevEdits !== JSON.stringify(serverReader.edits || {});
        rebuildReader();
      } else S[name] = d.data || {};
      changed.push(name);
    }
    if (!changed.length) return;
    if (changed.includes("paper") || changed.includes("item")) {
      const ov = (S.item || {}).meta_override || {};
      for (const [k, val] of Object.entries(ov)) if (val) S.paper.meta[k] = val;
      if (ov.title_zh && !ov.short_zh) {
        S.paper.meta.short_zh = PR.deriveShortTitle ? PR.deriveShortTitle(ov.title_zh, true) : ov.title_zh;
      }
    }
    PR.emit("remote", changed);
  }
  PR.poll = poll;
  PR.startPolling = function () {
    if (mode !== "server") return;
    setInterval(poll, 2500);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(); });
    window.addEventListener("focus", poll);
    window.addEventListener("online", flush);
  };

  window.addEventListener("beforeunload", (e) => {
    if (PR.captureProgress) PR.captureProgress();
    if (mode !== "server" || !outbox.length) return;
    if (outbox.some((o) => o.op !== "progress")) { flush(); e.preventDefault(); e.returnValue = ""; return; }
    flush({ keepalive: true });  // 只有讀到哪兒沒存：不攔著人走，但別丟
  });

  /* 讓模型做事（回答問題、重譯一段）：交給服務的小任務佇列 */
  PR.ask = async function (kind, body) {
    const job = await PR.api(base() + "/" + kind, { method: "POST", body });
    PR.emit("job-started", job);
    PR.watchJob(job);
    return job;
  };
  /* Follow a small job until it ends */
  PR.watchJob = function (job) {
    const check = async () => {
      let j;
      try { j = (await PR.api("/api/jobs?pid=" + encodeURIComponent(PR.pid))).jobs.find((x) => x.id === job.id); }
      catch (e) { setTimeout(check, 4000); return; }  // the service is restarting or offline: keep waiting
      if (j && !["done", "error", "cancelled"].includes(j.state)) { PR.emit("job-progress", j); setTimeout(check, 2000); return; }
      await poll().catch(() => {});
      // Small jobs live in the service's memory: gone means it was restarted before the job ended
      PR.emit("job-finished", j || { ...job, state: "error", message: PR.t("本機服務重新啟動過，這個任務沒有做完，請再試一次") });
    };
    setTimeout(check, 2000);
  };

  /* ---------- 匯出 ---------- */
  PR.exportOps = function () {
    const ops = [];
    for (const [block, e] of Object.entries(S.reader.edits || {})) if (e.zh != null) ops.push({ op: "edit", block, zh: e.zh, base: e.base, at: e.at });
    for (const n of Object.values(S.reader.notes || {})) ops.push({ op: "note", note: n, at: n.updated });
    for (const stroke of Object.values(S.reader.ink || {})) ops.push(stroke.deleted
      ? { op: "ink_del", id: stroke.id, at: stroke.updated }
      : { op: "ink", stroke, at: stroke.updated });
    for (const sticker of Object.values(S.reader.stickers || {})) ops.push(sticker.deleted
      ? { op: "sticker_del", id: sticker.id, at: sticker.updated }
      : { op: "sticker", sticker, at: sticker.updated });
    for (const [key, n] of Object.entries(S.reader.symbol_notes || {})) ops.push({ op: "symbol_note", key, text: n.text, at: n.at });
    if ((S.reader.paper_note || {}).body) ops.push({ op: "paper_note", body: S.reader.paper_note.body, at: S.reader.paper_note.at });
    return { paper: PR.paperKey, exported: PR.nowIso(), ops };
  };
})(window.PR);
