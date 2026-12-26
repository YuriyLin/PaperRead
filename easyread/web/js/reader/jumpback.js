/* 跳轉後能回去：點引用 [n]、「公式 (4)」、目錄、筆記卡片這類跳到遠處時，記下原來的位置，
   左下角出現「返回剛才讀的地方」；瀏覽器的後退（Alt+←、滑鼠側鍵、手機返回手勢）也能回去。跳了幾次就能回幾次。 */
(function (PR) {
  "use strict";
  const stack = [], forward = [];
  let position = history.state?.easyreadBack || 0;
  let btn = null;
  let goBtn = null;
  let hit = null;  // 剛才點的是哪一段（點了這段裡的 [n]、「公式 (4)」），回來時醒目提示的就是它
  document.addEventListener("pointerdown", (e) => {
    const b = e.target.closest && e.target.closest('#paper [id^="b-"]');
    hit = b ? { el: b, t: Date.now() } : null;
  }, true);

  /* 在跳轉前呼叫：目標就在眼前（一屏以內）就不記；有記下才回傳 true */
  PR.rememberSpot = function (target, origin) {
    const r = target.getBoundingClientRect();
    if (r.top > -innerHeight * 0.5 && r.bottom < innerHeight * 1.5) return false;
    const from = (origin?.closest?.('#paper [id^="b-"]') ||
      (hit && Date.now() - hit.t < 3000 && hit.el.isConnected ? hit.el : null));  // 從目錄、筆記卡片跳的就沒有
    hit = null;
    const id = from ? from.id.slice(2) : PR.readingBlock();
    const el = document.getElementById("b-" + id) || document.getElementById("b-head");
    forward.length = 0;
    stack.push({ id, targetId: target.id || "", off: el ? el.getBoundingClientRect().top : 0, y: scrollY, exact: !!from, origin: origin || null });
    if (stack.length > 30) stack.shift();
    try {
      // 由閱讀器定位，避免瀏覽器在 popstate 後用舊的捲動位置覆蓋目標。
      history.scrollRestoration = "manual";
      history.pushState({ easyreadBack: position + 1 }, "", location.href);
      position++;
    } catch (e) { /* file:// 下可能不讓改歷史 */ }
    show();
    return true;
  };

  function label() {
    const s = stack[stack.length - 1];
    const sec = s && PR.blockById[s.id] && PR.sectionOf ? PR.sectionOf(s.id) : "";
    return sec ? PR.t("返回剛才讀的地方：{sec}", { sec }) : PR.t("返回剛才讀的地方");
  }
  function dismiss() {
    stack.length = 0;
    forward.length = 0;
    if (btn) btn.hidden = true;
  }
  PR.dismissJumpBack = dismiss;
  function show() {
    if (!btn) {
      btn = PR.el("div", { class: "jump-back", role: "group" });
      goBtn = PR.el("button", { class: "jb-go", type: "button", title: PR.t("回到跳轉前的位置（瀏覽器後退也可以）") });
      goBtn.onclick = () => (history.state && history.state.easyreadBack ? history.back() : goBack());
      const closeBtn = PR.el("button", { class: "jb-close", type: "button", "aria-label": PR.t("關閉返回提示"), title: PR.t("關閉") });
      closeBtn.innerHTML = PR.icon("x", "sm");
      closeBtn.onclick = (e) => { e.stopPropagation(); dismiss(); };
      btn.appendChild(goBtn);
      btn.appendChild(closeBtn);
      document.body.appendChild(btn);
    }
    goBtn.innerHTML = PR.icon("back", "sm") + "<span>" + PR.esc(label()) + "</span>" + (stack.length > 1 ? "<em>" + stack.length + "</em>" : "");
    btn.hidden = false;
  }
  function goBack() {
    const s = stack.pop();
    if (!s) return;
    forward.push(s);
    const el = document.getElementById("b-" + s.id);
    if (el && s.exact) {  // 知道是從哪段跳走的：把剛點的引用或該段放回螢幕中間並醒目提示
      const targetEl = s.origin?.isConnected && s.origin.getClientRects?.().length ? s.origin : el;
      PR.centerOn(targetEl);
      el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash");
    } else if (el) PR.centerOn(el, false, s.off);
    else window.scrollTo({ top: s.y, behavior: PR.jumpBehavior ? PR.jumpBehavior() : "smooth" });
    if (stack.length) show(); else btn.hidden = true;
  }
  window.addEventListener("popstate", (e) => {
    const next = e.state?.easyreadBack || 0;
    const delta = next - position;
    position = next;
    if (delta < 0 && stack.length) {
      for (let i = 1; i < -delta && stack.length > 1; i++) forward.push(stack.pop());
      goBack();
    } else if (delta > 0 && forward.length) {
      let s;
      for (let i = 0; i < delta && forward.length; i++) stack.push(s = forward.pop());
      let target = "";
      try { target = decodeURIComponent(location.hash.slice(1)); } catch { /* ignore malformed hash */ }
      target = target || s?.targetId || "";
      if (target && PR.jumpTo) PR.jumpTo(target, { noBack: true });
      show();
    }
  });

  /* 自己滾回原處了，按鈕就收起來 */
  window.addEventListener("scroll", PR.debounce(() => {
    const s = stack[stack.length - 1];
    if (!s || s.origin || !btn || btn.hidden) return;
    const el = document.getElementById("b-" + s.id);
    if (el && Math.abs(el.getBoundingClientRect().top - s.off) < innerHeight * 0.4) btn.hidden = true;
  }, 300), { passive: true });
})(window.PR);
