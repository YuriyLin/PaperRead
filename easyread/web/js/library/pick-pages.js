/* 選頁翻譯（#55）：文獻庫詳情裡點“選頁翻譯…”，列出還沒譯的頁，點幾個頁碼再點“翻譯”。
   只列沒譯的頁：已經譯好的不會被誤點重譯（要整篇重來用“全部重新翻譯”）。
   i.todo 是服務端給的 "3-5,9"。Esc 或點外面關掉。 */
(function (PR) {
  "use strict";
  let cur = null;

  function pages(spec) { // "3-5,9" → [3,4,5,9]
    const out = [];
    String(spec || "").split(",").forEach((part) => {
      const [a, b] = part.split("-").map(Number);
      if (a) for (let n = a; n <= (b || a); n++) out.push(n);
    });
    return out;
  }

  function formatRange(nums) {
    const sorted = [...new Set(nums)].sort((a, b) => a - b);
    const out = [];
    for (const n of sorted) {
      const last = out[out.length - 1];
      if (last && n === last[1] + 1) last[1] = n;
      else out.push([n, n]);
    }
    return out.map(([a, b]) => (a === b ? String(a) : a + "-" + b)).join(",");
  }

  function parseRangeInput(raw, maxPage) {
    const cleaned = String(raw || "")
      .replace(/[–—~～]/g, "-")
      .replace(/[，、;]/g, ",")
      .trim();
    if (!cleaned) return { ok: true, pages: [] };
    const picked = new Set();
    for (const part of cleaned.split(",")) {
      const token = part.trim();
      if (!token) continue;
      const m = /^(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(token);
      if (!m) return { ok: false, error: PR.t("頁碼格式不正確，請輸入例如 12-14 或 3, 5-7") };
      const a = Number(m[1]);
      const b = m[2] != null ? Number(m[2]) : a;
      if (a < 1 || b < 1 || a > b || (maxPage > 0 && b > maxPage)) {
        return { ok: false, error: PR.t("請輸入 1 到 {max} 之間的有效頁碼範圍", { max: maxPage }) };
      }
      for (let n = a; n <= b; n++) picked.add(n);
    }
    return { ok: true, pages: [...picked].sort((x, y) => x - y) };
  }

  function positionPopover(box, at) {
    const r = at && at.getBoundingClientRect ? at.getBoundingClientRect() : null;
    const w = box.offsetWidth, h = box.offsetHeight;
    box.style.left = Math.max(8, Math.min(innerWidth - w - 8, r ? r.left : (innerWidth - w) / 2)) + "px";
    box.style.top = (r ? (r.bottom + 6 + h > innerHeight - 8 ? Math.max(8, r.top - h - 6) : r.bottom + 6) : Math.max(8, innerHeight * 0.2)) + "px";
    requestAnimationFrame(() => box.classList.add("open"));
  }

  function close() {
    if (!cur) return;
    document.removeEventListener("keydown", cur.onKey, true);
    document.removeEventListener("mousedown", cur.onDown, true);
    cur.box.remove();
    cur = null;
  }

  PR.pickPages = function (i, at) {
    close();
    const todo = pages(i.todo), picked = new Set();
    const box = PR.el("div", { class: "popover confirm pick-pages", role: "dialog" },
      '<div class="cf-title">' + PR.t("選幾頁翻譯") + "</div>" +
      '<div class="cf-body">' + PR.t("這裡只列還沒譯的 {n} 頁，點頁碼選中。", { n: todo.length }) + "</div>" +
      '<div class="pp-grid">' + todo.map((n) => '<button class="pp-page" data-pp="' + n + '">' + n + "</button>").join("") + "</div>" +
      '<div class="cf-acts"><button class="btn sm pp-all" data-pp-all>' + PR.t("全選") + '</button><span class="pp-gap"></span>' +
      '<button class="btn sm" data-pp-cancel>' + PR.t("取消") + '</button><button class="btn sm accent" data-pp-go disabled></button></div>');
    document.body.appendChild(box);
    const go = box.querySelector("[data-pp-go]"), all = box.querySelector("[data-pp-all]");
    const sync = () => {
      box.querySelectorAll("[data-pp]").forEach((b) => b.classList.toggle("on", picked.has(+b.dataset.pp)));
      go.disabled = !picked.size;
      go.textContent = picked.size ? PR.t("翻譯這 {n} 頁", { n: picked.size }) : PR.t("翻譯");
      all.textContent = picked.size === todo.length ? PR.t("全不選") : PR.t("全選");
    };
    sync();
    box.addEventListener("click", async (e) => {
      const b = e.target.closest("[data-pp]");
      if (b) { const n = +b.dataset.pp; picked.has(n) ? picked.delete(n) : picked.add(n); return sync(); }
      if (e.target.closest("[data-pp-all]")) { if (picked.size === todo.length) picked.clear(); else todo.forEach((n) => picked.add(n)); return sync(); }
      if (e.target.closest("[data-pp-cancel]")) return close();
      if (e.target.closest("[data-pp-go]") && picked.size) {
        const spec = [...picked].sort((a, b) => a - b).join(",");
        close();
        try {
          await PR.api("/api/p/" + i.id + "/translate", { method: "POST", body: { pages: spec } });
          PR.toast(PR.t("已開始翻譯")); PR.lib.load();
        } catch (err) { PR.toast(PR.esc(err.message)); }
      }
    });
    positionPopover(box, at);
    const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } };
    const onDown = (e) => { if (!box.contains(e.target)) close(); };
    cur = { box, onKey, onDown };
    document.addEventListener("keydown", onKey, true);
    setTimeout(() => document.addEventListener("mousedown", onDown, true), 0);
  };

  PR.retranslatePages = function (opts, at) {
    close();
    const total = Math.max(0, Number(opts && opts.pages) || 0);
    if (!opts || !opts.id || !total) return;
    const allPages = Array.from({ length: total }, (_, idx) => idx + 1);
    const init = parseRangeInput(opts.defaultRange || "", total);
    const picked = new Set(init.ok ? init.pages : []);
    let lastAnchor = picked.size ? [...picked][picked.size - 1] : null;
    let invalidMsg = init.ok ? "" : init.error;

    const box = PR.el("div", { class: "popover confirm pick-pages", role: "dialog" },
      '<div class="cf-title">' + PR.t("指定頁碼重新翻譯") + "</div>" +
      '<div class="cf-body">' + PR.t("輸入頁碼或連續範圍（如 12-14），將重新判讀段落與跨頁銜接；其他頁面譯文與既有標註均會保留。") + "</div>" +
      '<div class="pp-input-row"><input class="input pp-range" type="text" placeholder="12-14" aria-label="' + PR.esc(PR.t("指定頁碼重新翻譯")) + '" value="' + PR.esc(opts.defaultRange || "") + '"></div>' +
      '<div class="pp-err" role="status" hidden></div>' +
      '<div class="pp-grid">' + allPages.map((n) => '<button type="button" class="pp-page" data-pp="' + n + '">' + n + "</button>").join("") + "</div>" +
      '<div class="cf-acts"><span class="pp-gap"></span>' +
      '<button type="button" class="btn sm" data-pp-cancel>' + PR.t("取消") + '</button>' +
      '<button type="button" class="btn sm accent" data-pp-go disabled></button></div>');
    document.body.appendChild(box);

    const rangeInput = box.querySelector(".pp-range");
    const errEl = box.querySelector(".pp-err");
    const go = box.querySelector("[data-pp-go]");

    const sync = (updateInput = false) => {
      box.querySelectorAll("[data-pp]").forEach((b) => b.classList.toggle("on", picked.has(+b.dataset.pp)));
      if (updateInput) rangeInput.value = formatRange([...picked]);
      errEl.textContent = invalidMsg;
      errEl.hidden = !invalidMsg;
      go.disabled = Boolean(invalidMsg) || !picked.size;
      go.textContent = picked.size ? PR.t("重新翻譯這 {n} 頁", { n: picked.size }) : PR.t("重新翻譯");
    };
    sync(false);

    rangeInput.addEventListener("input", () => {
      const parsed = parseRangeInput(rangeInput.value, total);
      picked.clear();
      if (parsed.ok) {
        parsed.pages.forEach((n) => picked.add(n));
        invalidMsg = "";
      } else {
        invalidMsg = parsed.error;
      }
      sync(false);
    });

    async function submit() {
      if (invalidMsg || !picked.size) return;
      const spec = formatRange([...picked]);
      close();
      if (PR.confirmMineruCloudUpload && !(await PR.confirmMineruCloudUpload())) return;
      try {
        await PR.api("/api/p/" + opts.id + "/translate", { method: "POST", body: { pages: spec } });
        PR.toast(PR.t("已開始重新翻譯第 {pages} 頁，其他頁面與標註將保留", { pages: spec }));
        if (opts.onDone) opts.onDone(spec);
      } catch (err) { PR.toast(PR.esc(err.message)); }
    }

    rangeInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); submit(); }
    });

    box.addEventListener("click", (e) => {
      const b = e.target.closest("[data-pp]");
      if (b) {
        const n = +b.dataset.pp;
        invalidMsg = "";
        if (e.shiftKey && lastAnchor != null) {
          const [lo, hi] = lastAnchor <= n ? [lastAnchor, n] : [n, lastAnchor];
          for (let k = lo; k <= hi; k++) picked.add(k);
        } else {
          picked.has(n) ? picked.delete(n) : picked.add(n);
          lastAnchor = n;
        }
        return sync(true);
      }
      if (e.target.closest("[data-pp-cancel]")) return close();
      if (e.target.closest("[data-pp-go]")) submit();
    });

    positionPopover(box, at);
    rangeInput.focus();
    const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } };
    const onDown = (e) => { if (!box.contains(e.target)) close(); };
    cur = { box, onKey, onDown };
    document.addEventListener("keydown", onKey, true);
    setTimeout(() => document.addEventListener("mousedown", onDown, true), 0);
  };

  PR._formatPageRange = formatRange;
  PR._parsePageRangeInput = parseRangeInput;
})(window.PR);
