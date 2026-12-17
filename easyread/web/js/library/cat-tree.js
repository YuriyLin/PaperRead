/* 分類的層級：分類名稱就是路徑，用「/」隔開，例如「機器學習/Transformer」。論文的 tags 欄位會儲存完整路徑。
   父分類不用單獨存：有“A/B”就有“A”。點父分類時列出它和所有子分類裡的論文。
   這裡只放純函式（不碰頁面），側欄、列表、詳情、批次操作都用它。 */
(function (PR) {
  "use strict";
  const SEP = "/";
  const T = {};

  T.SEP = SEP;
  T.MAX_NAME = 30;   // 每一級名字的長度
  T.MAX_PATH = 120;  // 整條路徑（library-nav.js 校驗 tag 不超過 128）
  T.parts = (c) => String(c).split(SEP);
  T.leaf = (c) => T.parts(c).pop();
  T.parent = (c) => { const p = T.parts(c); p.pop(); return p.join(SEP); };
  T.depth = (c) => T.parts(c).length - 1;
  T.under = (tag, c) => tag === c || String(tag).startsWith(c + SEP);  // tag 是 c 本身或它的子孫
  T.label = (c) => T.parts(c).join(" › ");

  /* 使用者輸入的名字整理成路徑：去掉每級首尾空格、空的級；每級截到 MAX_NAME */
  T.clean = (s) => String(s || "").split(SEP).map((x) => x.trim().slice(0, T.MAX_NAME)).filter(Boolean).join(SEP).slice(0, T.MAX_PATH);

  /* 補齊祖先，並按樹的順序排好：同一層按在 list 裡第一次出現（自己或子孫）的先後，父在前、子緊跟 */
  T.ordered = function (list) {
    const first = new Map();
    list.forEach((c, i) => {
      const p = T.parts(c);
      for (let k = 1; k <= p.length; k++) { const a = p.slice(0, k).join(SEP); if (!first.has(a)) first.set(a, i); }
    });
    const all = Array.from(first.keys());
    const kids = (par) => all.filter((c) => T.parent(c) === par && c !== par).sort((a, b) => first.get(a) - first.get(b));
    const out = [];
    const walk = (par) => kids(par).forEach((c) => { out.push(c); walk(c); });
    walk("");
    return out;
  };
  T.children = (list, c) => list.filter((x) => T.parent(x) === c && x !== c);
  T.hasChildren = (list, c) => list.some((x) => x !== c && T.under(x, c));

  /* 直接放在 c 裡的論文（tags 裡有 c 本身，不運算元分類裡的） */
  T.direct = (items, c) => items.filter((i) => (i.tags || []).includes(c));

  /* 側欄分類樹要畫的行，像資源管理器：展開一個分類，先列子分類，再列直接屬於它的論文。
     cats：T.ordered 排好的全部分類；items：論文（按想顯示的順序）。
     o.open(c) 展開沒有，o.skip(c) 不畫（連子樹），o.limit 每個分類先顯示幾篇，o.full(c) 這個分類顯示全部。
     返回 {type:"cat", c, depth, kids, open} / {type:"paper", item, cat, depth} / {type:"more", cat, n, depth} */
  T.rows = function (cats, items, o) {
    const open = o.open || (() => false), skip = o.skip || (() => false), full = o.full || (() => false);
    const limit = o.limit || Infinity;
    const out = [];
    const walk = (par) => T.children(cats, par).forEach((c) => {
      if (skip(c)) return;
      const depth = T.depth(c), papers = T.direct(items, c);
      const kids = T.hasChildren(cats, c) || papers.length > 0, isOpen = kids && open(c);
      out.push({ type: "cat", c, depth, kids, open: isOpen });
      if (!isOpen) return;
      walk(c);
      const shown = full(c) ? papers : papers.slice(0, limit);
      shown.forEach((item) => out.push({ type: "paper", item, cat: c, depth: depth + 1 }));
      if (shown.length < papers.length) out.push({ type: "more", cat: c, n: papers.length - shown.length, depth: depth + 1 });
    });
    walk("");
    return out;
  };

  /* 把 from 這棵子樹整體換到 to 下面（改名、移動都用它） */
  T.move = (tag, from, to) => (T.under(tag, from) ? to + String(tag).slice(from.length) : tag);

  /* 在 list 裡把 c（連同子孫）挪到前一個 / 後一個兄弟的位置 */
  T.shift = function (list, c, d) {
    const order = T.ordered(list);
    const sibs = T.children(order, T.parent(c));
    const i = sibs.indexOf(c), j = i + d;
    if (i < 0 || j < 0 || j >= sibs.length) return order;
    // 樹序裡相鄰兄弟的子樹是挨著的兩段，對調這兩段
    const a = sibs[Math.min(i, j)], b = sibs[Math.max(i, j)];
    const A = order.filter((x) => T.under(x, a)), B = order.filter((x) => T.under(x, b));
    const at = order.indexOf(a);
    return order.slice(0, at).concat(B, A, order.slice(at + A.length + B.length));
  };

  PR.catTree = T;
})(window.PR);
