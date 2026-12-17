/* Clipboard attachments belong to the current conversation draft. */
(function (PR) {
  "use strict";
  PR.createChatImages = function (st, panel, render, focusInput) {
    let generation = 0;
    Object.assign(st, { images: [], imageError: "", imageLoading: false });
    const imageUrl = (value) => /^chat-media\/[0-9a-f]{32}\.png$/.test(value) ? PR.imageUrl(value) : /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value) ? value : "";
    function imagesHtml(images, draft) {
      if (!images.length) return "";
      return '<div class="ch-images">' + images.map((image, index) => {
        const url = imageUrl(draft ? image.data : image);
        return url ? '<div class="ch-image"><img src="' + PR.esc(url) + '" alt="' + PR.t("提問附圖 {n}", {n:index + 1}) + '">' + (draft ? '<button type="button" data-c="unimage" data-i="' + index + '" aria-label="' + PR.t("移除圖片 {n}", {n:index + 1}) + '">×</button>' : '') + '</div>' : '';
      }).join('') + '</div>';
    }

    panel().addEventListener("paste", async event => {
      if (event.target.id !== "chatInput") return;
      const files = Array.from(event.clipboardData?.items || []).filter(item => item.kind === "file" && item.type.startsWith("image/")).map(item => item.getAsFile()).filter(Boolean);
      if (!files.length) return; // Plain text keeps the browser's normal paste behavior.
      event.preventDefault();
      if (st.imageLoading) return;
      if (st.streaming) { st.imageError = PR.t("請先停止當前回答後再貼上圖片"); render(); return; }
      const ticket = generation;
      st.imageError = ""; st.imageLoading = true; render();
      try {
        if (st.images.length + files.length > 4) throw Error(PR.t("每次最多貼上 4 張圖片"));
        const pending = [];
        for (const file of files) {
          if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) throw Error(PR.t("僅支援 PNG、JPEG 或 WebP 圖片"));
          if (file.size > 8 * 1024 * 1024) throw Error(PR.t("圖片過大，單張最多 8 MB"));
          const data = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(Error(PR.t("圖片讀取失敗，請重新貼上"))); reader.readAsDataURL(file); });
          if (ticket !== generation) return;
          pending.push({data});
        }
        st.images.push(...pending);
      } catch (error) { if (ticket === generation) st.imageError = error.message; }
      finally { if (ticket === generation) { st.imageLoading = false; render(); focusInput(); } }
    });
    return { html: imagesHtml, reset() { generation++; st.images = []; st.imageError = ""; st.imageLoading = false; } };
  };
})(window.PR);
