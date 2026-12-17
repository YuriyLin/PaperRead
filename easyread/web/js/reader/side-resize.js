/* 右側面板（PDF 原頁 / 筆記 / 問 AI）寬度：拖面板左邊緣調整，雙擊恢復預設，記在本機。
   把手單獨掛在 body 上，面板內容重繪不會把它沖掉。 */
(function (PR) {
  "use strict";
  const body = document.body;
  const root = document.documentElement;
  const KEY = "easyread-panel-w";
  const clamp = (w) => Math.round(Math.min(root.clientWidth, Math.max(320, w)));
  const setW = (w) => w ? root.style.setProperty("--side-w", clamp(w) + "px") : root.style.removeProperty("--side-w");
  let saved = PR.ls.get(KEY, 0);
  setW(saved);
  const left = () => body.classList.contains("dock-left");

  /* 寬度變了：正文重排並停在剛才讀的段，原頁按新寬度換合適清晰度的圖 */
  function anchorPosition() {
    const anchor = PR.readingBlock && PR.readingBlock();
    const node = anchor && document.getElementById("b-" + anchor);
    const before = node ? node.getBoundingClientRect().top : 0;
    return { node, before };
  }
  function relayout({ node, before }) {
    PR.fitWide(); PR.renderMargin();
    if (node) window.scrollBy(0, node.getBoundingClientRect().top - before);
    if (PR.dockVisible?.("pages") && PR.refreshPages) PR.refreshPages();
  }

  const grip = PR.el("div", { class: "panel-grip", title: PR.t("拖動調整面板寬度（雙擊恢復）"),
    role: "separator", tabindex: "0", "aria-label": PR.t("調整側欄寬度"), "aria-orientation": "vertical" });
  function describeWidth() {
    grip.setAttribute("aria-valuemin", "320"); grip.setAttribute("aria-valuemax", String(root.clientWidth));
    const dock = PR.$("#readerDock");
    if (dock) grip.setAttribute("aria-valuenow", String(Math.round(dock.getBoundingClientRect().width)));
  }
  body.appendChild(grip);
  grip.addEventListener("focus", describeWidth);
  grip.addEventListener("keydown", e => {
    const dock = PR.$("#readerDock");
    const width = dock ? dock.getBoundingClientRect().width : 420;
    const widths = { ArrowLeft: left() ? width - 32 : width + 32, ArrowRight: left() ? width + 32 : width - 32, Home: 320, End: root.clientWidth };
    if (!(e.key in widths)) return;
    e.preventDefault();
    const position = anchorPosition();
    saved = clamp(widths[e.key]); setW(saved); PR.ls.set(KEY, saved);
    describeWidth(); relayout(position);
  });
  let anchor;
  grip.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    anchor = anchorPosition();
    grip.setPointerCapture(e.pointerId);
    body.classList.add("resizing");
  });
  grip.addEventListener("pointermove", e => {
    if (!grip.hasPointerCapture(e.pointerId)) return;
    const w = left() ? (e.clientX > root.clientWidth - 6 ? root.clientWidth : e.clientX) : root.clientWidth - (e.clientX < 6 ? 0 : e.clientX);
    saved = clamp(w);
    setW(saved);
  });
  grip.addEventListener("lostpointercapture", () => {
    body.classList.remove("resizing");
    PR.ls.set(KEY, saved);
    describeWidth();
    relayout(anchor);
  });
  grip.addEventListener("dblclick", () => {
    const position = anchorPosition();
    saved = 0; setW(0); PR.ls.set(KEY, 0); relayout(position);
  });
  window.addEventListener("resize", () => { if (saved) setW(saved); });
})(window.PR);
