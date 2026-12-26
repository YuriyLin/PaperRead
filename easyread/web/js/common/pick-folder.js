/* 選一個資料夾：桌面版用系統視窗；瀏覽器版讓後端彈系統視窗，彈不出來才讓人填路徑。
   PR.pickFolder({title, body}) → Promise<路徑 | null> */
(function (PR) {
  "use strict";
  PR.pickFolder = async function (o = {}) {
    const desktop = window.easyreadDesktop;
    if (desktop && desktop.pickFolder) return (await desktop.pickFolder()) || null;
    const r = await PR.api("/api/library/pick-folder", { method: "POST", body: { title: o.title || "" } }).catch(() => ({ supported: false }));
    if (r.supported) return r.path || null;
    return PR.promptText({ title: o.title || "", body: o.body || PR.t("請輸入資料夾的完整路徑。"), max: 4096, center: true });
  };
})(window.PR);
