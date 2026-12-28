/* 共用小工具。所有指令碼共用全域性 PR 名稱空間（不打包、不用構建，也能內聯成單檔案離線版）。 */
window.PR = window.PR || {};
(function (PR) {
  "use strict";

  PR.$ = (sel, root) => (root || document).querySelector(sel);
  PR.$$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  PR.el = function (tag, attrs, html) {
    const e = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k === "text") e.textContent = v;
      else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? "" : v);
    }
    if (html != null) e.innerHTML = html;
    return e;
  };

  /* 譯文語言的名字跟著介面語言寫：中文介面「日語」，英文介面「Japanese」 */
  PR.TARGETS = [["zh-TW", PR.t("繁體中文（臺灣）")], ["zh", PR.t("簡體中文")], ["ja", PR.t("日語")], ["ko", PR.t("韓語")], ["es", PR.t("西班牙語")], ["fr", PR.t("法語")], ["de", PR.t("德語")], ["pt-BR", PR.t("葡萄牙語（巴西）")]];
  PR.targetName = (code) => (PR.TARGETS.find(([k]) => k === code) || PR.TARGETS[0])[1];

  function splitShort(text, isZh) {
    if (!text) return "";
    let inMath = false;
    for (let i = 0; i < text.length - 1; i++) {
      if (text[i] === "$" && (i === 0 || text[i - 1] !== "\\")) {
        inMath = !inMath;
      } else if (!inMath) {
        if (isZh && (text[i] === "：" || (text[i] === ":" && /\s/.test(text[i + 1])))) { // i18n-ok: punctuation parsing
          return text.slice(0, i).trim();
        }
        if (!isZh && text[i] === ":" && /\s/.test(text[i + 1])) {
          return text.slice(0, i).trim();
        }
      }
    }
    return isZh ? text.split(/[：:]/)[0].trim() : (text.split(/:\s/)[0] || "").trim();
  }

  PR.deriveShortTitle = function (title, isZh) {
    if (!title) return "";
    const maxLen = isZh ? 16 : 36;
    const s = splitShort(title, isZh);
    if (s && s !== title && s.length <= maxLen) return s;
    const parts = title.split(/[？?！!———–\-]/);
    if (parts.length > 1) {
      const p2 = parts[1].trim();
      if (p2 && p2.length >= 2 && p2.length <= maxLen) return p2;
      const p1 = parts[0].trim();
      if (p1 && p1.length >= 2 && p1.length <= maxLen) return p1;
    }
    if (title.length <= maxLen) return title;
    return title.slice(0, maxLen - 1) + "…";
  };

  /* 論文標題哪個當主標題：譯文語言和介面語言一樣時用譯文標題（中文介面看中文譯文），
     否則用英文原標題，譯文標題放第二行。short 是側欄用的短標題 */
  PR.titles = function (i) {
    const tr = i.title_zh || "", en = i.title_en || "", lang = i.target || "zh";
    const shortZh = (i.meta_override && i.meta_override.title_zh && !i.meta_override.short_zh)
      ? PR.deriveShortTitle(tr, true)
      : (i.short_zh || splitShort(tr, true));
    if (tr && (PR.lang === lang || !en)) return { main: tr, sub: en, subLang: "en", short: shortZh };
    return { main: en || PR.t("（未命名）"), sub: tr, subLang: lang, short: splitShort(en, false) || PR.t("（未命名）") };
  };

  PR.esc = (s) => String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  PR.escAttr = (s) => PR.esc(s).replace(/'/g, "&#39;");

  /* 和 Python store.text_hash 一致：FNV-1a 32 位，按 UTF-16 碼元 */
  PR.hashText = function (s) {
    let h = 0x811c9dc5;
    s = s || "";
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return ("0000000" + h.toString(16)).slice(-8);
  };

  PR.nowIso = function () {
    const d = new Date();
    const off = -d.getTimezoneOffset();
    const pad = (n) => String(Math.floor(Math.abs(n))).padStart(2, "0");
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T" + pad(d.getHours()) + ":" +
      pad(d.getMinutes()) + ":" + pad(d.getSeconds()) + "." + String(d.getMilliseconds()).padStart(3, "0") +
      (off >= 0 ? "+" : "-") + pad(off / 60) + ":" + pad(off % 60);
  };

  PR.shortTime = function (iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (isNaN(d)) return "";
    const pad = (n) => String(n).padStart(2, "0");
    return PR.t("{m}月{d}日 {time}", { m: d.getMonth() + 1, d: d.getDate(), time: pad(d.getHours()) + ":" + pad(d.getMinutes()) });
  };
  PR.relTime = function (iso) {
    if (!iso) return "";
    const s = (Date.now() - new Date(iso)) / 1000;
    if (s < 60) return PR.t("剛剛");
    if (s < 3600) return PR.t("{n} 分鐘前", { n: Math.floor(s / 60) });
    if (s < 86400) return PR.t("{n} 小時前", { n: Math.floor(s / 3600) });
    if (s < 86400 * 30) return PR.t("{n} 天前", { n: Math.floor(s / 86400) });
    return new Date(iso).toLocaleDateString(PR.localeTag ? PR.localeTag() : (PR.lang === "en" ? "en-US" : PR.lang === "pt-BR" ? "pt-BR" : "zh-TW"));
  };

  PR.uid = (p) => (p || "n") + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  PR.debounce = function (fn, ms) {
    let t;
    const f = function () { clearTimeout(t); t = setTimeout(() => fn.apply(this, arguments), ms); };
    f.flush = () => { clearTimeout(t); fn(); };
    f.cancel = () => clearTimeout(t);
    return f;
  };
  PR.throttle = function (fn, ms) {
    let last = 0, t;
    return function () {
      const now = Date.now(), wait = ms - (now - last);
      clearTimeout(t);
      if (wait <= 0) { last = now; fn(); } else t = setTimeout(() => { last = Date.now(); fn(); }, wait);
    };
  };

  PR.ls = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } },
  };
  try { // 改名前（coread-*）存的偏好搬過來
    Object.keys(localStorage).filter((k) => k.startsWith("coread-")).forEach((k) => {
      const nk = "easyread-" + k.slice(7);
      if (localStorage.getItem(nk) == null) localStorage.setItem(nk, localStorage.getItem(k));
      localStorage.removeItem(k);
    });
  } catch (e) { /* ignore */ }

  /* 偏好存到本機資料目錄的 prefs.json（換瀏覽器、清快取都還在）；localStorage 只當快取。離線單檔案版沒有服務，只用快取。 */
  let prefQueue = {}, prefT = null;
  PR.savePrefs = function (section, obj) {
    prefQueue[section] = Object.assign(prefQueue[section] || {}, obj);
    clearTimeout(prefT);
    prefT = setTimeout(flushPrefs, 700);
  };
  function flushPrefs(leaving) {
    clearTimeout(prefT);
    if (!PR.token || location.protocol === "file:" || !Object.keys(prefQueue).length) return;
    const body = prefQueue; prefQueue = {};
    if (leaving) {  // 關頁面、重新整理時：keepalive 讓請求在頁面走掉後也能發完
      fetch("/api/prefs", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json", "X-Token": PR.token }, body: JSON.stringify(body) }).catch(() => {});
    } else PR.api("/api/prefs", { method: "POST", body }).catch(() => { /* 下次改動再存 */ });
  }
  window.addEventListener("pagehide", () => flushPrefs(true));
  /* 桌面版退出前會來問一句：把偏好和補存寫回去再停後端（見 electron/main.cjs） */
  if (window.easyreadDesktop && window.easyreadDesktop.onBeforeQuit) {
    window.easyreadDesktop.onBeforeQuit(() => Promise.all([flushPrefs(true), PR.flushProgress?.()]));
  }
  PR.loadPrefs = async function () {
    if (location.protocol === "file:") return {};
    try {
      const p = await PR.api("/api/prefs");
      if (p.reader) PR.ls.set("easyread-prefs", Object.assign(PR.ls.get("easyread-prefs", {}), p.reader));
      if (p.keys) PR.ls.set("easyread-keys", Object.fromEntries(Object.entries(p.keys).filter(([, v]) => v !== null)));
      return p;
    } catch (e) { return {}; }
  };

  PR.autosize = function (ta) { ta.style.height = "auto"; ta.style.height = ta.scrollHeight + 2 + "px"; };

  /* 圖示：線性 20×20 */
  const P = {
    menu: "M3 5.5h14M3 10h14M3 14.5h9",
    expand: "M12 3.5h4.5V8M16.5 3.5l-5 5M8 16.5H3.5V12M3.5 16.5l5-5",
    eye: "M2.5 10c1.3-2.6 4.3-5 7.5-5s6.2 2.4 7.5 5c-1.3 2.6-4.3 5-7.5 5s-6.2-2.4-7.5-5zM10 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
    eyeOff: "M3 3l14 14M8.6 8.6a2 2 0 0 0 2.8 2.8M6.3 6.3C4.6 7.3 3.2 8.6 2.5 10c1.3 2.6 4.3 5 7.5 5 1.4 0 2.7-.4 3.8-1.1M8.8 5.1c.4-.1.8-.1 1.2-.1 3.2 0 6.2 2.4 7.5 5-.4.9-1 1.7-1.8 2.5",
    sun: "M10 13.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM10 2v1.6M10 16.4V18M2 10h1.6M16.4 10H18M4.3 4.3l1.2 1.2M14.5 14.5l1.2 1.2M15.7 4.3l-1.2 1.2M5.5 14.5l-1.2 1.2",
    moon: "M16.5 12.3A7 7 0 0 1 7.7 3.5a7 7 0 1 0 8.8 8.8z",
    back: "M12.5 4.5L7 10l5.5 5.5",
    search: "M9 15a6 6 0 1 0 0-12 6 6 0 0 0 0 12zM13.5 13.5L17 17",
    plus: "M10 4v12M4 10h12",
    gear: "M12.22 2h-4.44l-.53 2.13a6.9 6.9 0 0 0-1.52.88L3.7 4.43 1.48 8.27l1.7 1.54a6.9 6.9 0 0 0 0 1.76l-1.7 1.54 2.22 3.84 2.03-.58c.47.36.98.65 1.52.88l.53 2.13h4.44l.53-2.13c.54-.23 1.05-.52 1.52-.88l2.03.58 2.22-3.84-1.7-1.54a6.9 6.9 0 0 0 0-1.76l1.7-1.54-2.22-3.84-2.03.58a6.9 6.9 0 0 0-1.52-.88zM10 12.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2z",
    settings: "M12.22 2h-4.44l-.53 2.13a6.9 6.9 0 0 0-1.52.88L3.7 4.43 1.48 8.27l1.7 1.54a6.9 6.9 0 0 0 0 1.76l-1.7 1.54 2.22 3.84 2.03-.58c.47.36.98.65 1.52.88l.53 2.13h4.44l.53-2.13c.54-.23 1.05-.52 1.52-.88l2.03.58 2.22-3.84-1.7-1.54a6.9 6.9 0 0 0 0-1.76l1.7-1.54-2.22-3.84-2.03.58a6.9 6.9 0 0 0-1.52-.88zM10 12.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2z",
    star: "M10 3l2.1 4.4 4.8.6-3.5 3.3.9 4.7L10 13.7 5.7 16l.9-4.7L3.1 8l4.8-.6z",
    note: "M4 4.5h12v8.5H9l-3.5 3v-3H4z",
    edit: "M13 3.5l3.5 3.5L7.5 16 3.5 16.5 4 12.5z",
    en: "M8.5 5h-5v10h5M3.5 10h4.5M12 9v6M12 11c.6-1.3 1.5-2 2.7-2 1.1 0 1.8.8 1.8 2.1V15",
    page: "M5 2.5h6.5L15 6v11.5H5zM11 2.5V6h4",
    redo: "M15.5 8.5A6 6 0 1 0 16 12M16 4v4.5h-4.5",
    sync: "M16 8.5A6.2 6.2 0 0 0 5.5 5.6L4 7M4 3.5V7h3.5M4 11.5A6.2 6.2 0 0 0 14.5 14.4L16 13M16 16.5V13h-3.5",
    copy: "M7 7h9v9H7zM4 13V4h9",
    trash: "M4 6h12M8 6V4h4v2M5.5 6l.8 10h7.4l.8-10",
    archive: "M3 4h14v3.5H3zM4.5 7.5h11V16h-11zM7.5 10.5h5",
    pdf: "M5 2.5h6.5L15 6v11.5H5zM7.5 10h5M7.5 13h5",
    book: "M3.5 4.5c2.5-.8 4.8-.5 6.5.8 1.7-1.3 4-1.6 6.5-.8v11c-2.5-.8-4.8-.5-6.5.8-1.7-1.3-4-1.6-6.5-.8zM10 5.3v11",
    panel: "M3.5 4h13v12h-13zM12 4v12",
    splitRows: "M3.5 4h13v12h-13zM3.5 10h13",
    upload: "M10 13V4M6.5 7.5L10 4l3.5 3.5M4 13.5V16h12v-2.5",
    x: "M5 5l10 10M15 5L5 15",
    folder: "M2.5 5.5v10h15V7.5H9.5l-2-2z",
    cloud: "M6 15.5h8.5a3.5 3.5 0 0 0 .4-6.97A5 5 0 0 0 5.3 9.6 3 3 0 0 0 6 15.5z",
    marker: "M11.5 3.5l4 4-6.5 6.5H5v-4zM4 17h12",
    chevron: "M6 8l4 4 4-4",
    arrowUp: "M10 15.5V4.5M5.5 9L10 4.5 14.5 9",
    stop: "M6.5 6.5h7v7h-7z",
    underline: "M6 3.5v5.5a4 4 0 0 0 8 0V3.5M4.5 16.5h11",
    more: "M5 10h.01M10 10h.01M15 10h.01",
    download: "M10 4v9M6.5 9.5L10 13l3.5-3.5M4 16h12",
    log: "M5 5h10M5 8.5h10M5 12h7M5 15.5h5",
    check: "M4.5 10.5l3.5 3.5 7.5-8",
    tag: "M3.5 3.5h6l7 7-6 6-7-7zM7 7h.01",
    pin: "M7.5 3.5h5l-.7 4.3 2.7 2.7v1.2h-9v-1.2l2.7-2.7zM10 11.7v4.8",
    link: "M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2l-1 1M11.5 8.5a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l1-1",
    sparkle: "M10 3v4M10 13v4M3 10h4M13 10h4M5.5 5.5l2 2M12.5 12.5l2 2M14.5 5.5l-2 2M7.5 12.5l-2 2",
    question: "M7.5 7.5a2.5 2.5 0 1 1 3.4 2.3c-.6.3-.9.8-.9 1.4v.8M10 14.5v.01M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16z",
    paperclip: "M17.9 9.2l-7.7 7.7a5 5 0 0 1-7.1-7.1l7.1-7.1a3.3 3.3 0 0 1 4.7 4.7l-7.2 7.1a1.7 1.7 0 0 1-2.4-2.4l7.1-7.1",
    table: "M3.5 5h13v10h-13zM3.5 9h13M9 9v6",
    lens: "M14.5 6V4H5l5.5 6L5 16h9.5v-2",
  };
  PR.HL_COLORS = [["yellow", PR.t("黃")], ["green", PR.t("綠")], ["blue", PR.t("藍")], ["pink", PR.t("紅")]];  // pink 歷史上叫粉，現在畫成紅
  // The page icon is the same picture; an exported page has it embedded, where /web/ does not exist
  const markSrc = () => { const icon = document.querySelector('link[rel="icon"]'); return (icon && icon.getAttribute && icon.getAttribute("href")) || "/web/paperread-mark.png"; };
  PR.logo = (cls) => '<img class="mark' + (cls ? " " + cls : "") + '" src="' + markSrc() + '" width="26" height="26" alt="">';
  PR.icon = (name, cls) => '<svg class="i' + (cls ? " " + cls : "") + '" viewBox="0 0 20 20" aria-hidden="true"><path d="' + (P[name] || "") + '"/></svg>';
  PR.icons = { menu: PR.icon("menu"), edit: PR.icon("edit", "sm"), note: PR.icon("note", "sm") };

  PR.formatJobMessage = function (jobOrMsg) {
    if (!jobOrMsg) return "";
    const raw = typeof jobOrMsg === "string" ? jobOrMsg : (jobOrMsg.message || "");
    const read = typeof jobOrMsg === "object" && jobOrMsg ? !!jobOrMsg.read : false;
    const isEn = PR.lang === "en", isPt = PR.lang === "pt-BR";
    if (!raw) {
      if (typeof jobOrMsg === "object" && jobOrMsg && jobOrMsg.state === "queued") return PR.t("排隊中");
      return PR.t("處理中");
    }
    const trimmed = raw.trim();
    const direct = PR.t(trimmed);
    if (direct !== trimmed) return direct;

    const pageMatch = trimmed.match(/^(正在(?:翻譯|翻譯)|正在整理原文|Translating|Processing original|Traduzindo|Processando original)\s*(.*)$/);
    if (pageMatch) {
      const verbRaw = pageMatch[1];
      const rest = pageMatch[2].trim();
      const isRead = read || verbRaw.includes("整理") || verbRaw.includes("original"); // i18n-ok: message keyword parsing
      const verb = isEn ? (isRead ? "Processing original" : "Translating") : isPt ? (isRead ? "Processando original" : "Traduzindo") : (isRead ? PR.t("正在整理原文") : PR.t("正在翻譯"));
      if (!rest) return verb;

      const ranges = [];
      const rangeRegex = /(\d+)(?:\s*[–—-]\s*(\d+))?/g;
      let m;
      while ((m = rangeRegex.exec(rest)) !== null) {
        if (m[2]) ranges.push({ a: m[1], b: m[2] });
        else ranges.push({ a: m[1] });
      }

      if (ranges.length > 0) {
        if (isEn) {
          const formattedRanges = ranges.map(r => r.b ? `${r.a}–${r.b}` : `${r.a}`).join(", ");
          const pageWord = ranges.length > 1 || ranges.some(r => r.b) ? "pages" : "page";
          return `${verb} ${pageWord} ${formattedRanges}`;
        } else if (isPt) {
          const formattedRanges = ranges.map(r => r.b ? `${r.a}–${r.b}` : `${r.a}`).join(", ");
          const pageWord = ranges.length > 1 || ranges.some(r => r.b) ? "páginas" : "página";
          return `${verb}${isRead ? " — " : " "}${pageWord} ${formattedRanges}`;
        } else {
          const formattedRanges = ranges.map(r => r.b ? PR.t("第 {a}–{b} 頁", { a: r.a, b: r.b }) : PR.t("第 {page} 頁", { page: r.a })).join(PR.t("、"));
          return verb + formattedRanges;
        }
      }
      return (isEn || isPt) ? `${verb} ${rest}` : `${verb}${rest}`;
    }

    return trimmed;
  };

  PR.toast = function (html, action, ms) {
    let t = PR.$("#toast");
    if (!t) { t = PR.el("div", { id: "toast", role: "status" }); document.body.appendChild(t); }
    const translatedHtml = typeof html === "string" && !html.includes("<") ? PR.t(html) : html;
    t.innerHTML = "<span>" + translatedHtml + "</span>";
    if (action) {
      const actLabel = action.label ? PR.t(action.label) : "";
      const b = PR.el("button", { text: actLabel });
      b.onclick = () => { t.classList.remove("open"); action.fn(); };
      t.appendChild(b);
    }
    t.classList.add("open");
    if (PR.translateDom) PR.translateDom(t);
    clearTimeout(PR._toastT);
    PR._toastT = setTimeout(() => t.classList.remove("open"), ms || 4200);
  };

  /* Browser fetch errors are usually English and give no useful next step. */
  PR.errorText = function (error) {
    const message = error && error.message != null ? String(error.message) : String(error || "");
    if (error instanceof TypeError && /^(failed to fetch|networkerror when attempting to fetch resource\.?|load failed|network request failed)$/i.test(message.trim()))
      return PR.t("無法連線至 PaperRead 本機服務。請確認 PaperRead 仍在執行，再重試。");
    return message;
  };

  /* 服務介面：寫操作帶頁面載入時拿到的令牌 */
  PR.api = async function (path, opts) {
    opts = opts || {};
    const headers = Object.assign({}, opts.headers || {});
    let body = opts.body;
    if (body != null && !(body instanceof Blob) && !(body instanceof ArrayBuffer)) { body = JSON.stringify(body); headers["Content-Type"] = "application/json"; }
    if (opts.method && opts.method !== "GET") headers["X-Token"] = PR.token || "";
    let r;
    try { r = await fetch(path, { method: opts.method || "GET", headers, body, cache: "no-store" }); }
    catch (error) { throw new Error(PR.errorText(error)); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (r.status === 403 && data.error === "bad token" && !opts._retry) {
        try {
          const lib = await (await fetch("/api/library", { cache: "no-store" })).json();
          if (lib && lib.token) {
            PR.token = lib.token;
            return await PR.api(path, Object.assign({}, opts, { _retry: true }));
          }
        } catch (_) {}
      }
      throw new Error(data.error || PR.t("請求失敗（HTTP {status}）。", { status: r.status }));
    }
    return data;
  };

  /* 主題：文獻庫和閱讀頁共用 */
  PR.applyTheme = function (theme) {
    const dark = theme === "dark" || (theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  };

  /* 簡單事件匯流排 */
  const subs = {};
  PR.on = (ev, fn) => (subs[ev] = subs[ev] || []).push(fn);
  PR.emit = (ev, data) => (subs[ev] || []).forEach((fn) => { try { fn(data); } catch (e) { console.error(e); } });

  /* 通用下拉選單：items = [{label, icon, kbd, fn} | "-"] */
  PR.menu = function (anchorOrPoint, items) {
    let m = PR.$("#ctxmenu");
    if (!m) { m = PR.el("div", { id: "ctxmenu", class: "menu" }); document.body.appendChild(m); }
    m.innerHTML = '<div class="menu-list">' + items.map((it, i) => it === "-" ? "<hr>" :
      '<button data-i="' + i + '"' + (it.disabled ? " disabled" : "") + (it.danger ? ' class="danger"' : "") + ">" + (it.icon ? PR.icon(it.icon, "sm") : "") + "<span>" + PR.esc(it.label) + "</span>" +
      (it.kbd ? '<span class="kbd">' + PR.esc(it.kbd) + "</span>" : "") + "</button>").join("") + "</div>";
    m.onclick = (e) => {
      const b = e.target.closest("[data-i]"); if (!b) return;
      const r = m.getBoundingClientRect();
      PR.lastMenuAt = { x: r.left, y: r.top };  // 選單項要確認時，確認框就出在選單原來的位置
      PR.closeMenu(); items[+b.dataset.i].fn();
      setTimeout(() => (PR.lastMenuAt = null), 0);
    };
    m.classList.add("open");
    const r = anchorOrPoint.getBoundingClientRect ? anchorOrPoint.getBoundingClientRect() : { left: anchorOrPoint.x, right: anchorOrPoint.x, top: anchorOrPoint.y, bottom: anchorOrPoint.y };
    const w = m.offsetWidth, h = m.offsetHeight;
    let x = anchorOrPoint.getBoundingClientRect ? r.right - w : r.left;
    let y = r.bottom + 4;
    if (y + h > innerHeight - 8) y = Math.max(8, r.top - h - 4);
    m.style.left = Math.max(8, Math.min(innerWidth - w - 8, x)) + "px";
    m.style.top = y + "px";
  };
  PR.closeMenu = () => { const m = PR.$("#ctxmenu"); m && m.classList.remove("open"); };
  document.addEventListener("mousedown", (e) => { if (!e.target.closest("#ctxmenu")) PR.closeMenu(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") PR.closeMenu(); });
})(window.PR);
