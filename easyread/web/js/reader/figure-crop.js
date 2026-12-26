/* Manual crop on the rendered PDF page; saves a normalized rectangle. */
(function (PR) {
  "use strict";
  PR.cropFigure = function (id) {
    const block = PR.blockById[id], pages = PR.state.paper.meta.pages || [];
    if (!block || !pages.length) return;
    if (["queued", "running"].includes((PR.state.job || {}).state)) return PR.toast(PR.t("請等本篇翻譯完成後再裁圖"));
    const focus = document.activeElement;
    const wrap = document.createElement("div");
    wrap.className = "dialog-backdrop open crop-backdrop";
    wrap.innerHTML = '<div class="dialog crop-dialog" role="dialog" aria-modal="true" aria-labelledby="cropTitle">' +
      '<h2 id="cropTitle">' + PR.t("重新擷取圖片") + '</h2><p class="hint">' + PR.t("在原頁上拖曳出圖片範圍，儲存後會取代目前圖片；圖說保持不變。") + '</p>' +
      '<label class="field"><span>' + PR.t("原文頁碼") + '</span><select class="input" id="cropPage">' + pages.map(p => '<option value="' + p.n + '"' + (p.n === block.page ? ' selected' : '') + '>' + p.n + '</option>').join("") + '</select></label>' +
      '<div class="crop-scroll"><div class="crop-stage"><img draggable="false" alt="' + PR.t("在原頁上拖曳選擇截圖範圍") + '"><div class="crop-box"></div></div></div>' +
      '<p class="hint crop-status" role="status"></p><div class="actions">' + (block.manual_crop ? '<button class="btn" data-crop="reset">' + PR.t("還原自動截圖") + '</button>' : '') +
      '<button class="btn" data-crop="close">' + PR.t("取消") + '</button><button class="btn primary" data-crop="save">' + PR.t("儲存截圖") + '</button></div></div>';
    document.body.append(wrap);
    const img = wrap.querySelector("img"), stage = wrap.querySelector(".crop-stage"), mark = wrap.querySelector(".crop-box");
    const select = wrap.querySelector("select"), status = wrap.querySelector(".crop-status"), save = wrap.querySelector('[data-crop="save"]');
    let box = block.abox || block.box || null, start = null, busy = false, loaded = false;
    const draw = () => {
      mark.hidden = !box;
      if (box) Object.assign(mark.style, {left: box[0]*100+'%', top: box[1]*100+'%', width: (box[2]-box[0])*100+'%', height: (box[3]-box[1])*100+'%'});
      save.disabled = busy || !loaded || !box || box[2]-box[0] < .02 || box[3]-box[1] < .02;
    };
    const load = () => {
      loaded = false; draw(); status.textContent = PR.t("正在載入原頁…");
      img.src = PR.imageUrl(pages.find(p => p.n === +select.value).img);
    };
    img.onload = () => { loaded = true; status.textContent = PR.t("可以重新拖曳選擇範圍"); draw(); };
    img.onerror = () => { loaded = false; status.textContent = PR.t("原頁載入失敗，請稍後重試"); draw(); };
    select.onchange = () => { box = null; load(); };
    const point = e => { const r = stage.getBoundingClientRect(); return [Math.max(0, Math.min(1, (e.clientX-r.left)/r.width)), Math.max(0, Math.min(1, (e.clientY-r.top)/r.height))]; };
    stage.onpointerdown = e => { if (busy || !loaded || e.button !== 0) return; e.preventDefault(); start = point(e); stage.setPointerCapture(e.pointerId); box = [...start, ...start]; draw(); };
    stage.onpointermove = e => { if (!start) return; const end = point(e); box = [Math.min(start[0],end[0]),Math.min(start[1],end[1]),Math.max(start[0],end[0]),Math.max(start[1],end[1])]; draw(); };
    stage.onpointerup = stage.onpointercancel = () => { start = null; };
    const close = () => { if (busy) return; wrap.remove(); document.removeEventListener("keydown", key, true); focus?.focus(); };
    const key = e => {
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); close(); }
      if (e.key === "Tab") {
        const list = [...wrap.querySelectorAll('button:not(:disabled),select:not(:disabled)')];
        const next = list[(list.indexOf(document.activeElement) + (e.shiftKey ? -1 : 1) + list.length) % list.length];
        if (next) { e.preventDefault(); next.focus(); }
      }
    };
    document.addEventListener("keydown", key, true);
    wrap.onclick = async e => {
      const action = e.target.closest("[data-crop]")?.dataset.crop;
      if (action === "close") return close();
      if (!action || busy || (action === "save" && save.disabled)) return;
      busy = true; draw(); select.disabled = true; status.textContent = PR.t("正在儲存…");
      try {
        await PR.api('/api/p/' + PR.pid + '/figure-crop', {method:'POST', body:{id, page:+select.value, box, reset:action === 'reset'}});
        busy = false; close(); await PR.poll(); PR.toast(PR.t("截圖已更新"));
      } catch (err) { busy = false; select.disabled = false; draw(); status.textContent = err.message; }
    };
    load(); select.focus();
  };
})(window.PR);
