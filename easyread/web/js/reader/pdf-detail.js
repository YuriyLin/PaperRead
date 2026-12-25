/* Keep the original WebP as the layout and fallback. Paint just the visible
   part of an enlarged page underneath PaperRead's selection and mark layers. */
(function (PR) {
  "use strict";
  const assets = "/web/vendor/pdfjs-6.5.438/";
  const visible = new Set(), states = new WeakMap();
  let pdf, timer, retryAfter = 0;

  PR.openSourcePdf = async function () {
    const lib = await import(assets + "pdf.min.js");
    lib.GlobalWorkerOptions.workerSrc = assets + "pdf.worker.min.js";
    const loading = lib.getDocument({
      url: PR.imageUrl("source.pdf"),
      cMapUrl: assets + "cmaps/", cMapPacked: true,
      standardFontDataUrl: assets + "standard_fonts/",
      wasmUrl: assets + "wasm/", iccUrl: assets + "iccs/",
      stopAtErrors: true,
    });
    try {
      return await loading.promise;
    } catch (error) {
      await loading.destroy();
      throw error;
    }
  };

  // Use CSS coordinates relative to the image. Browser pinch zoom changes the
  // visual viewport without necessarily changing the layout or pixel ratio.
  function region(image) {
    const box = image.getBoundingClientRect();
    const { width, height } = box;
    const view = window.visualViewport;
    const ratio = (window.devicePixelRatio || 1) * (view?.scale || 1);
    if (!image.naturalWidth || !height || width * ratio <= image.naturalWidth + 1) return null;
    const x = view?.offsetLeft || 0, y = view?.offsetTop || 0;
    const clip = image.closest(".pv-scroll, .figure-viewer-scroll")?.getBoundingClientRect();
    const left = Math.max(box.left, x, clip?.left ?? x) - box.left;
    const top = Math.max(box.top, y, clip?.top ?? y) - box.top;
    const right = Math.min(box.right, x + (view?.width || innerWidth), clip?.right ?? Infinity) - box.left;
    const bottom = Math.min(box.bottom, y + (view?.height || innerHeight), clip?.bottom ?? Infinity) - box.top;
    if (left >= right || top >= bottom) return null;
    return { width, height, ratio, left, top, right, bottom };
  }

  function covers(tile, view) {
    return tile && tile.width === view.width && tile.height === view.height && tile.ratio === view.ratio &&
      tile.left <= view.left && tile.top <= view.top && tile.right >= view.right && tile.bottom >= view.bottom;
  }

  function padded(view) {
    // Extra pixels let a short pan reuse the previous render.
    const pad = 128;
    return { ...view, left: Math.max(0, view.left - pad), top: Math.max(0, view.top - pad),
      right: Math.min(view.width, view.right + pad), bottom: Math.min(view.height, view.bottom + pad) };
  }

  function cancel(state) {
    state.pending?.task?.cancel();
    state.pending = null;
  }

  function clear(state) {
    cancel(state);
    state.canvas?.remove();
    state.canvas = state.tile = null;
  }

  async function paint(state, tile) {
    const { image, number } = state;
    const request = { tile };
    state.pending = request;
    let page;
    try {
      // Share the worker and document between panes. Avoid fetching a missing
      // or password-protected PDF again on every scroll event.
      pdf ||= PR.openSourcePdf().catch(error => {
        pdf = null;
        retryAfter = Date.now() + 30000;
        throw error;
      });
      const doc = await pdf;
      if (state.pending !== request) return;
      page = await doc.getPage(number);
      if (state.pending !== request) return;

      const { left, top, right, bottom, width, height, ratio } = tile;
      const w = right - left, h = bottom - top;
      // Bound the backing store even on large displays or extreme pinch zoom.
      const density = Math.min(ratio, Math.sqrt(10000000 / (w * h)), 8192 / Math.max(w, h));
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(w * density);
      canvas.height = Math.ceil(h * density);
      canvas.className = "pdf-detail";
      canvas.setAttribute("aria-hidden", "true");
      Object.assign(canvas.style, {
        left: left / width * 100 + "%", top: top / height * 100 + "%",
        width: w / width * 100 + "%", height: h / height * 100 + "%",
      });
      const sx = canvas.width / w, sy = canvas.height / h;
      const viewport = page.getViewport({ scale: 1 });
      request.task = page.render({
        canvas, viewport,
        transform: [sx * width / viewport.width, 0, 0, sy * height / viewport.height, -sx * left, -sy * top],
      });
      await request.task.promise;
      if (state.pending !== request || !image.isConnected) return;
      state.canvas?.remove();
      image.after(canvas);
      state.canvas = canvas;
      state.tile = tile;
    } catch (error) {
      // A missing, encrypted or unsupported source must leave the preview usable.
      if (state.pending === request) {
        console.warn("PDF detail unavailable", error);
        state.retryAfter = Date.now() + 30000;  // a page that cannot be drawn is not retried on every scroll
      }
    } finally {
      if (state.pending === request) state.pending = null;
      page?.cleanup();
    }
  }

  function refresh() {
    for (const state of visible) {
      const view = region(state.image);
      if (!view) { clear(state); continue; }
      if (covers(state.pending?.tile, view)) continue;
      cancel(state);
      if (!covers(state.tile, view) && Date.now() >= Math.max(retryAfter, state.retryAfter || 0)) paint(state, padded(view));
    }
  }
  function schedule() {
    if (!visible.size) return;
    clearTimeout(timer);
    timer = setTimeout(refresh, 90);
  }
  const resize = new ResizeObserver(schedule);
  const observer = new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      const state = states.get(target);
      if (!state) continue;
      if (isIntersecting && target.isConnected) {
        visible.add(state);
        resize.observe(target);
      } else {
        visible.delete(state);
        resize.unobserve(target);
        clear(state);
        if (!target.isConnected) observer.unobserve(target);
      }
    }
    schedule();
  });
  PR.watchPdfPage = function (image, number) {
    if (PR.store.mode !== "server" || !number) return;
    const state = { image, number };
    states.set(image, state);
    observer.observe(image);
    image.addEventListener("load", schedule);
    return () => {
      observer.unobserve(image);
      resize.unobserve(image);
      image.removeEventListener("load", schedule);
      visible.delete(state);
      states.delete(image);
      clear(state);
    };
  };
  window.addEventListener("scroll", schedule, true);
  window.addEventListener("resize", schedule);
  window.visualViewport?.addEventListener("resize", schedule);
  window.visualViewport?.addEventListener("scroll", schedule);
})(window.PR);
