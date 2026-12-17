/* 複製顯示的圖片，或將完整表格複製為 TSV／匯出為標準 CSV。 */
(function (PR) {
  "use strict";
  async function png(image) {
    if (typeof image.decode === "function") await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    canvas.getContext("2d").drawImage(image, 0, 0);
    return new Promise((resolve, reject) => canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error(PR.t("圖片未能載入，請檢視原頁")));
    }, "image/png"));
  }

  function sanitizeCell(value) {
    const text = String(value ?? "").replace(/\u00a0/g, " ").replace(/[\t\r\n]+/g, " ");
    // 避免試算表開啟時誤將論文內的「= / + / - / @」開頭文字當成公式執行。
    return /^\s*[=+@-]/.test(text) && !/^\s*[+-]?\d+(?:[.,Ee+-]\d+)*%?\s*$/.test(text) ? "'" + text : text;
  }

  function tableTsv(block) {
    const { head, rows } = PR.tableParts(block);
    return [...head, ...rows].map((row) => row.map(sanitizeCell).join("\t")).join("\r\n");
  }

  function tableCsv(block) {
    const { head, rows } = PR.tableParts(block);
    const csvCell = (value) => {
      const safe = sanitizeCell(value);
      return /[",\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
    };
    return [...head, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
  }

  async function downloadBlob(blob, filename) {
    if (window.easyreadDesktop && typeof window.easyreadDesktop.saveFile === "function") {
      const buf = await blob.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      const ext = (filename.split(".").pop() || "bin").toLowerCase();
      await window.easyreadDesktop.saveFile({
        filename,
        contentBase64: btoa(bin),
        filters: [{ name: ext.toUpperCase(), extensions: [ext], mime: blob.type || "application/octet-stream" }],
      });
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = PR.el("a", { href: url, download: filename });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL && URL.revokeObjectURL(url), 1500);
  }

  PR.mediaExportItems = function (block, host, target) {
    if (!host || !block || !["figure", "table"].includes(block.type)) return [];
    const figure = block.type === "figure";
    const image = (target && target.closest && target.closest("img")) || [...host.querySelectorAll(".figure-media img, .media-image img")]
      .find((img) => (!img.getClientRects || img.getClientRects().length) && !img.hidden);
    if (figure && !image) return [];
    const filename = (block.type + "-" + (block.num || block.id)).replace(/[^\w.-]+/g, "_") + (figure ? ".png" : ".csv");
    const label = figure ? PR.t("儲存圖片") : PR.t("儲存表格");
    const saveFn = async () => {
      try {
        const blob = figure ? await png(image) : new Blob(["\ufeff", tableCsv(block)], { type: "text/csv;charset=utf-8" });
        if (typeof PR.openExportDialog === "function") {
          PR.openExportDialog({ title: label, filename, prepare: () => blob });
        } else {
          await downloadBlob(blob, filename);
        }
      } catch (err) {
        PR.toast(PR.t("匯出失敗：{message}", { message: PR.esc(err?.message || String(err)) }));
      }
    };
    return [
      { label: figure ? PR.t("複製圖片") : PR.t("複製表格"), icon: "copy", fn: async () => {
        try {
          if (figure) await navigator.clipboard.write([new ClipboardItem({ "image/png": png(image) })]);
          else await navigator.clipboard.writeText(tableTsv(block));
          PR.toast(PR.t("已複製"));
        } catch { PR.toast(PR.t("複製失敗，可用右鍵選單儲存檔案")); }
      } },
      { label, icon: "download", fn: saveFn },
    ];
  };

  document.addEventListener("contextmenu", (event) => {
    const preview = event.target.closest && event.target.closest(".media-preview[data-media-block]");
    if (!preview || (typeof getSelection === "function" && getSelection().toString())) return;
    const items = PR.mediaExportItems(PR.blockById && PR.blockById[preview.dataset.mediaBlock], preview, event.target);
    if (!items.length) return;
    event.preventDefault();
    PR.menu({ x: event.clientX, y: event.clientY }, items);
  });
})(window.PR);
