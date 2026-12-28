/* 介面語言。代碼裡只寫中文：PR.t("已匯入 {n} 篇", { n })；中文原文就是鍵，英文在 web/i18n/en.json。
   後端回傳頁面時依系統語言（或設定裡選的）寫好 <html lang>，英文時把字典塞進 #pr-i18n。 */
window.PR = window.PR || {};
(function (PR) {
  "use strict";

  let dict = {};
  try { dict = JSON.parse((document.getElementById("pr-i18n") || {}).textContent || "{}"); } catch (e) { dict = {}; }
  const rawLang = (document.documentElement.lang || "").toLowerCase();
  PR.lang = rawLang === "en" ? "en" : (rawLang === "pt-br" || rawLang === "pt") ? "pt-BR" : "zh-TW";
  PR.langChoice = document.documentElement.dataset.langChoice || "zh-TW";
  PR.target = document.documentElement.dataset.target || "zh-TW";  // 譯文語言（論文翻成什麼），名字表在 util.js
  PR.isLatin = () => PR.lang === "en" || PR.lang === "pt-BR";
  PR.localeTag = () => PR.lang === "en" ? "en-US" : PR.lang === "pt-BR" ? "pt-BR" : "zh-TW";

  const fill = (s, vars) => vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m)) : s;
  PR.t = (zh, vars) => fill(PR.isLatin() ? dict[zh] || zh : zh, vars);

  /* 寫死在 HTML 裡的中文：按原文整句對照替換，HTML 不用改 */
  const CJK = /[一-鿿]/;
  const ATTRS = ["placeholder", "title", "aria-label", "alt"];
  const USER_CONTENT = "[data-no-i18n], #paper .blk, #paper .paper-head h1, #paper .paper-head .kicker, #paper .paper-head .title-en, #paper .paper-head .byline, #paper .demo-credit, .rw-paper h3, .rw-paper .meta, .rw-paper .abstract, .rw-path-card h3, .rw-path-card .meta, .rw-path-card > div > p:not(.rw-source), .rp-node, .markdown-body";
  const isUserContent = (el) => el && el.closest && el.closest(USER_CONTENT);
  PR.translateDom = function (root) {
    if (!PR.isLatin()) return;
    root = root || document.body;
    if (root.nodeType === Node.TEXT_NODE) {
      if (isUserContent(root.parentElement)) return;
      const raw = root.nodeValue, key = raw.trim();
      if (key && CJK.test(key)) {
        const translated = dict[key];
        if (translated && translated !== key) root.nodeValue = raw.replace(key, translated);
      }
      return;
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (isUserContent(n.parentElement)) continue;
      const raw = n.nodeValue, key = raw.trim();
      if (key && CJK.test(key)) {
        const translated = dict[key];
        if (translated && translated !== key) n.nodeValue = raw.replace(key, translated);
      }
    }
    const elements = root.nodeType === Node.ELEMENT_NODE ? [root, ...root.querySelectorAll("*")] : root.querySelectorAll("*");
    elements.forEach((el) => { if (isUserContent(el)) return; ATTRS.forEach((a) => {
      const v = el.getAttribute(a);
      if (v && CJK.test(v)) {
        const translated = dict[v.trim()];
        // zh-TW 字條常刻意將繁體標籤對映到自身。
        // 設定相同屬性仍會發出 MutationObserver 記錄，會讓 DOM 翻譯器無休止地自我觀察。
        if (translated && translated !== v) el.setAttribute(a, translated);
      }
    }); });
  };
  if (PR.isLatin()) {
    const translatedTitle = dict[document.title];
    if (translatedTitle) document.title = translatedTitle;
    const watchDom = () => {
      PR.translateDom(document.body);
      if (!window.MutationObserver) return;
      const observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          if (mutation.type === "attributes") PR.translateDom(mutation.target);
          else mutation.addedNodes.forEach((node) => PR.translateDom(node));
        }
      });
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ATTRS });
    };
    if (document.body) watchDom();
    else document.addEventListener("DOMContentLoaded", watchDom, { once: true });
  }
})(window.PR);
