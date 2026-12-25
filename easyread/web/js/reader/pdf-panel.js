/* 右側面板：原文頁（隨閱讀位置翻頁、框出當前段）。和筆記面板共用右側，一次開一個。 */
(function (PR) {
  "use strict";
  const S = PR.state;
  const body = document.body;
  let pvPage = 1, pvBlock = null;
  const pages = () => (S.paper.meta || {}).pages || [];
  const regionsOf = (loc) => !loc ? [] : loc.regions?.length ? loc.regions :
    (loc.boxes?.length ? loc.boxes : [loc.box]).map(box => ({ page: loc.page, box }));
  const boxesOf = (loc, page) => regionsOf(loc).filter(r => r.page === page).map(r => r.box);

  /* 右側面板開關：pages | notes | null */
  /* 面板滑出的同時正文就讓位：重排只要幾十毫秒（fitWide 不再重量公式），不必等面板滑完再跳一下。 */
  PR.setSideSpace = function (open) {
    if (body.classList.contains("side-open") === open) return;
    const wasColumns = body.classList.contains("bi-columns");
    const anchor = PR.readingBlock && PR.readingBlock();
    const node = anchor && document.getElementById("b-" + anchor);
    const before = node ? node.getBoundingClientRect().top : 0;
    body.classList.toggle("side-open", open);
    if (PR.prefs) PR.syncBiColumns?.();
    PR.fitWide(); PR.renderMargin();
    if (PR.restoreReadingAnchor) PR.restoreReadingAnchor(node, before, wasColumns);
    else if (node) window.scrollBy(0, node.getBoundingClientRect().top - before);  // 重排後還停在剛才讀的地方
  };

  const isPagesOpen = () => (PR.dockVisible ? PR.dockVisible("pages") : PR.side === "pages");

  PR.togglePages = function (force) {
    const open = force != null ? force : !isPagesOpen();
    if (open) { if (PR.openSide) PR.openSide("pages"); else PR.side = "pages"; }
    else { if (PR.closeDockTab) PR.closeDockTab("pages"); else PR.side = null; }
    if (open) PR.syncPage(true); else pair(null);
  };
  PR.openPage = function (page, blockId) {
    if (PR.hasPageImage && !PR.hasPageImage(page)) {
      PR.toast && PR.toast(PR.t("此版本未收錄原頁圖"));
      return;
    }
    pvBlock = blockId || null;
    if (!isPagesOpen()) { if (PR.openSide) PR.openSide("pages"); else PR.side = "pages"; }
    showPage(page, blockId);
  };

  /* 原圖是 2.4 倍渲染（約 1500 畫素寬、幾百 KB），面板用不了那麼大：要一張和麵板一樣寬的，服務端生成一次後快取 */
  function srcOf(n) {
    const p = pages()[n - 1];
    if (!p) return "";
    const base = PR.imageUrl(p.img);
    if (PR.store.mode !== "server") return base;
    const need = (PR.$(".pv-scroll").clientWidth || 480) * (zoom ? zoom.value : 1) * (devicePixelRatio || 1);
    return need <= 1000 ? base + "?w=1000" : need <= 1600 ? base + "?w=1600" : base;  // 1000 寬的服務端已提前生成好
  }
  let pageNodes = [], pageSource = null;
  const scroller = PR.$(".pv-scroll");
  const zoom = PR.initPageZoom ? PR.initPageZoom({
    scroller,
    beforeZoom: () => { panelInput = false; programmaticUntil = Date.now() + 1500; holdUntil = Date.now() + 1500; },
    afterZoom: () => loadNearby(pvPage),
  }) : { value: 1 };
  function loadPage(n) {
    const entry = pageNodes[n - 1];
    if (!entry) return;
    const src = srcOf(n);
    if (entry.img.getAttribute("src") === src) return;
    entry.node.classList.add("loading");
    entry.img.onload = () => entry.node.classList.remove("loading");
    entry.img.setAttribute("src", src);
  }
  function loadNearby(n) {
    for (let i = Math.max(1, n - 2); i <= Math.min(pages().length, n + 2); i++) loadPage(i);
  }
  function ensurePages() {
    if (pageSource === pages()) return;
    pageSource = pages();
    pageNodes = pageSource.map((p, i) => {
      const node = document.createElement("div"), img = document.createElement("img"), hl = document.createElement("div");
      node.className = "pv-page";
      node.dataset.n = String(i + 1);
      node.style.aspectRatio = (p.w || 612) + " / " + (p.h || 792);
      img.alt = "Page " + (i + 1); img.decoding = "async";
      hl.className = "pv-hl";
      node.replaceChildren(img, hl);
      PR.attachPdfText?.(node, img, i + 1);
      node.addEventListener("click", (e) => { if (!PR.pdfTextSelectionIn?.(node)) pickPage(e, i + 1); });
      node.addEventListener("mousemove", (e) => {
        const r = node.getBoundingClientRect();
        node.classList.toggle("pickable", !!blockAt((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, i + 1));
      });
      return { node, img, hl };
    });
    scroller.replaceChildren(...pageNodes.map(p => p.node));
  }
  PR.preloadPage = () => {}; // Images are loaded near the panel viewport.
  function updatePageLabel() {
    PR.$(".pv-label").textContent = PR.t("第 {p} / {n} 頁", { p: pvPage, n: pages().length });
    const pdf = PR.$('[data-pv="pdf"]'), url = PR.pdfUrl(pvPage);
    pdf.style.display = url ? "" : "none";
    if (url) pdf.href = url;
  }
  function pageTop(node) {
    return node.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
  }
  function textMiddle() {
    return (PR.$("#bar").getBoundingClientRect().bottom + window.innerHeight) / 2;
  }
  let panelInput = false, programmaticUntil = 0, followedText = null;
  ["wheel", "pointerdown", "touchstart", "keydown"].forEach(type => scroller.addEventListener(type, () => {
    panelInput = true;
    followedText = null;
    holdUntil = Date.now() + 2000;
  }, { passive: true }));
  scroller.addEventListener("scrollend", () => { programmaticUntil = 0; });
  // Switching back to the text must immediately return control to that pane.
  ["wheel", "pointerdown", "touchstart", "keydown"].forEach(type => document.addEventListener(type, (e) => {
    if (e.target.closest("#pageview")) return;
    panelInput = false;
    holdUntil = 0;
  }, { passive: true, capture: true }));
  function followPanel(entry, middle) {
    if (!PR.$(".pv-follow input").checked) return;
    const r = entry.node.getBoundingClientRect();
    const y = Math.max(0, Math.min(1, (middle - r.top) / r.height));
    let best = null, distance = Infinity, centerDistance = Infinity;
    for (const id in S.layout) {
      const loc = S.layout[id];
      if (!PR.blockById[id]) continue;
      for (const box of boxesOf(loc, pvPage)) {
        if (!box) continue;
        const d = Math.max(box[1] - y, y - box[3], 0);
        const center = Math.abs((box[1] + box[3]) / 2 - y);
        if (d < distance || (d === distance && center < centerDistance)) {
          best = id; distance = d; centerDistance = center;
        }
      }
    }
    // Older imports may have page numbers but no paragraph coordinates.
    if (!best) best = Object.keys(PR.blockById).find(id => PR.blockById[id].page === pvPage);
    const node = best && document.getElementById("b-" + best);
    if (!node) return;
    pvBlock = best;
    highlightBlock(pvPage, best);
    const rect = node.getBoundingClientRect();
    const delta = rect.top + rect.height / 2 - textMiddle();
    if (Math.abs(delta) > 1) window.scrollTo({ top: Math.max(0, window.scrollY + delta), behavior: "instant" });
  }
  scroller.addEventListener("scroll", () => {
    if (!pageNodes.length || !isPagesOpen()) return;
    if (!panelInput && Date.now() < programmaticUntil) return;
    // Native scrollbar drags can emit scroll without a DOM pointerdown.
    if (Date.now() >= programmaticUntil) panelInput = true;
    if (panelInput) { holdUntil = Date.now() + 2000; followedText = null; }
    const middle = scroller.getBoundingClientRect().top + scroller.clientHeight / 2;
    const entry = pageNodes.find(p => p.node.getBoundingClientRect().bottom > middle) || pageNodes[pageNodes.length - 1];
    pvPage = Number(entry.node.dataset.n);
    updatePageLabel(); loadNearby(pvPage);
    if (panelInput) followPanel(entry, middle);
  }, { passive: true });

  function highlightBlock(page, blockId) {
    pageNodes.forEach(p => p.hl.classList.remove("on"));
    const loc = blockId && S.layout[blockId];
    pair(boxesOf(loc, page).length ? blockId : null);
    pageNodes.forEach((entry, i) => {
      const boxes = boxesOf(loc, i + 1), hl = entry.hl;
      if (!boxes.length) return;
      hl.replaceChildren(...boxes.map(([x0, y0, x1, y1]) => {
        const region = document.createElement("div");
        region.className = "pv-region";
        Object.assign(region.style, { left: (x0 * 100 - 0.4) + "%", top: (y0 * 100 - 0.3) + "%", width: ((x1 - x0) * 100 + 0.8) + "%", height: ((y1 - y0) * 100 + 0.6) + "%" });
        return region;
      }));
      hl.classList.add("on");
    });
  }

  function showPage(page, blockId, behavior = "smooth") {
    followedText = null;
    const list = pages();
    if (!list.length) return;
    pvPage = Math.min(list.length, Math.max(1, page));
    ensurePages();
    panelInput = false;
    programmaticUntil = Date.now() + 1500;
    const { node } = pageNodes[pvPage - 1];
    loadNearby(pvPage); updatePageLabel();
    highlightBlock(pvPage, blockId);
    const loc = blockId && S.layout[blockId];
    const boxes = boxesOf(loc, pvPage);
    if (boxes.length) {
      const [, y0, , y1] = boxes[0];
      const center = pageTop(node) + (y0 + y1) / 2 * node.offsetHeight;
      scroller.scrollTo({ top: Math.max(0, center - scroller.clientHeight / 2), behavior });
    } else {
      scroller.scrollTo({ top: Math.max(0, pageTop(node) - 18), behavior });
    }
  }

  /* 譯文裡和原頁框對應的那段也標出來（同一個顏色），一眼看出左右是哪兩段 */
  let paired = null, holdUntil = 0;
  function pair(id) {
    if (paired === id) return;
    const old = paired && document.getElementById("b-" + paired);
    if (old) old.classList.remove("pv-pair");
    paired = id;
    const node = id && document.getElementById("b-" + id);
    if (node) node.classList.add("pv-pair");
  }
  PR.on("block-rendered", (id) => { if (id === paired) { paired = null; pair(id); } });  // 段落重畫後補回標記
  PR.on("rendered", () => { const id = paired; paired = null; pair(id); });
  PR.on("remote", (changed) => { if (isPagesOpen() && changed.includes("layout")) showPage(pvPage, pvBlock); });

  /* 點原頁上的某一段 → 正文跳到那段譯文（排版特殊、看不出語序時，從原文找回去） */
  function blockAt(x, y, page = pvPage) {
    let best = null, area = Infinity;
    for (const id in S.layout) {
      const l = S.layout[id];
      if (!PR.blockById[id]) continue;
      for (const [x0, y0, x1, y1] of boxesOf(l, page)) {
        const a = (x1 - x0) * (y1 - y0);
        if (x >= x0 - 0.01 && x <= x1 + 0.01 && y >= y0 - 0.006 && y <= y1 + 0.006 && a < area) { best = id; area = a; }
      }
    }
    return best;
  }
  function pickPage(e, page) {
    const r = e.currentTarget.getBoundingClientRect();
    const id = blockAt((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, page);
    if (!id) return;
    pvPage = page;
    pvBlock = id;
    holdUntil = Date.now() + 1500;  // 跳過去的滾動會觸發“跟隨閱讀位置”，別讓它把剛點的段換掉
    showPage(pvPage, id);
    PR.jumpTo("b-" + id);
  }

  function followText(id, rect, line) {
    const loc = S.layout[id];
    ensurePages();
    const regions = regionsOf(loc).filter(r => r.box && r.box[3] > r.box[1] && pageNodes[r.page - 1]);
    if (!regions.length || !rect.height || !scroller.clientHeight) return false;
    const heights = regions.map(r => (r.box[3] - r.box[1]) * pageNodes[r.page - 1].node.offsetHeight);
    const fraction = Math.max(0, Math.min(1, (line - rect.top) / rect.height));
    let offset = fraction * heights.reduce((sum, height) => sum + height, 0), i = 0;
    while (i < heights.length - 1 && offset > heights[i]) offset -= heights[i++];
    const { page, box } = regions[i], node = pageNodes[page - 1].node;
    if (pvPage !== page || pvBlock !== id || followedText !== id) {
      pvPage = page; pvBlock = id;
      updatePageLabel(); loadNearby(page); highlightBlock(page, id);
    }
    const height = heights[i];
    if (!height) return false;
    const start = pageTop(node) + box[1] * node.offsetHeight;
    const progress = offset / height;
    const h = scroller.clientHeight;
    const room = h * 0.8 - (height + node.offsetHeight * 0.006 + 4);
    const travel = room >= 0 ? Math.min(height * 0.5, h * 0.24, room) : height - h * 0.2;
    const top = Math.max(0, start + height / 2 - h / 2 + (progress - 0.5) * travel);
    if (Math.abs(top - scroller.scrollTop) >= 1) {
      panelInput = false;
      programmaticUntil = Date.now() + 1500;
      scroller.scrollTo({ top, behavior: "instant" });
    }
    followedText = id;
    return true;
  }

  PR.syncPage = function (force, selected) {
    if (!isPagesOpen()) return;
    if (!force && (!PR.$(".pv-follow input").checked || Date.now() < holdUntil)) return;
    const line = textMiddle();
    const current = pvBlock && document.getElementById("b-" + pvBlock)?.getBoundingClientRect();
    const inside = followedText === pvBlock && current && current.top <= line && line < current.bottom;
    const id = selected || (inside ? pvBlock : PR.readingBlock(line));
    const b = PR.blockById[id];
    if (!b) {  // 還在標題區，不在任何一段上：給第 1 頁，別讓面板空著
      if (force || pvBlock) { pvBlock = null; showPage(1); }
      return;
    }
    if (!force) {
      const rect = id === pvBlock ? current : document.getElementById("b-" + id)?.getBoundingClientRect();
      if (rect && followText(id, rect, line)) return;
      if (id === pvBlock) return;
    }
    pvBlock = id;
    const loc = S.layout[id];
    showPage(loc ? loc.page : b.page, id);
  };

  PR.$(".pv-follow input")?.addEventListener("change", () => {
    if (!PR.$(".pv-follow input").checked) return;
    panelInput = false;
    holdUntil = 0;
    pvBlock = null;
    PR.syncPage(false);
  });

  PR.$("#pageview").addEventListener("click", (e) => {
    const b = e.target.closest("[data-pv]");
    if (!b) return;
    const act = b.dataset.pv;
    if (act === "close") { PR.togglePages(false); pair(null); }
    if (act === "prev") PR.pageStep(-1);
    if (act === "next") PR.pageStep(1);
  });
  PR.refreshPages = () => PR.$(".pv-follow input").checked ? PR.syncPage(true) : showPage(pvPage, pvBlock);
  PR.pageStep = (d) => {
    const next = Math.min(pages().length, Math.max(1, pvPage + d));
    const continued = pvBlock && boxesOf(S.layout[pvBlock], next).length ? pvBlock : null;
    showPage(pvPage + d, continued);
    const entry = pageNodes[pvPage - 1];
    if (!entry) return;
    holdUntil = Date.now() + 2000;
    followPanel(entry, entry.node.getBoundingClientRect().top);
  };
})(window.PR);
