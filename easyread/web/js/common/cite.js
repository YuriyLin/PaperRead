/* 引用只使用已有後設資料，格式化與批次排序都不訪問網路。 */
(function (PR) {
  "use strict";
  const text = (v) => v == null ? "" : String(v).trim();
  const authors = (i) => text(i.authors).split(/,|\s+and\s+/i).map(text).filter(Boolean);
  const title = (i) => text(i.title_en) || text(i.title_zh);
  const chinese = (s) => /\p{Script=Han}/u.test(s);
  const surname = (name) => chinese(name) ? name : name.split(/\s+/).pop();
  const arxiv = (i) => text(i.arxiv).replace(/^arxiv:\s*/i, "").split(/\s/)[0];
  const source = (i) => text(i.venue) || (arxiv(i) ? "arXiv:" + arxiv(i) : "");
  const sentence = (s) => s ? s + (/[.!?]$/.test(s) ? "" : ".") : "";
  PR.normalizeDoi = (value) => text(value).replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, "");

  PR.citeType = function (i) {
    const venue = text(i.venue);
    if (/^(arxiv|openreview|biorxiv|medrxiv|corr)\b/i.test(venue)) return "preprint";
    if (/\b(conference|proceedings|workshop|symposium|neurips|icml|iclr|acl|emnlp|naacl|cvpr|iccv|eccv|aaai|ijcai|kdd|sigir|www|chi)\b/i.test(venue)) return "conference";
    return !venue && arxiv(i) ? "preprint" : "journal";
  };

  function citeKey(i) {
    const latin = (s) => s.normalize("NFKD").replace(/[^A-Za-z]/g, "").toLowerCase();
    const last = latin(surname(authors(i)[0] || "anon")) || "anon";
    const word = title(i).split(/\s+/).find((w) => w.length > 3 && latin(w)) || "paper";
    return last + text(i.year).replace(/[^0-9A-Za-z]/g, "") + latin(word);
  }

  function authorName(name, apa) {
    if (chinese(name)) return name;
    const parts = name.split(/\s+/), last = parts.pop();
    const initials = parts.map((p) => p.replace(/\./g, "").split("-").filter(Boolean).map((s) => s[0].toUpperCase() + (apa ? "." : "")).join("-")).join(" ");
    return (apa ? last : last.toUpperCase()) + (initials ? (apa ? ", " : " ") + initials : "");
  }

  // 同時轉義欄位中的花括號與反斜線，避免後設資料破壞 BibTeX 結構。
  function bibEscape(value) {
    const escapes = { "\\": "\\textbackslash{}", "^": "\\textasciicircum{}", "~": "\\textasciitilde{}" };
    return text(value).replace(/[\\&%$#_{}^~]/g, (c) => escapes[c] || "\\" + c);
  }

  function bibtex(i, key) {
    const type = PR.citeType(i), fields = [
      "title = {{" + bibEscape(title(i)) + "}}",
      "author = {" + authors(i).map(bibEscape).join(" and ") + "}",
      "year = {" + bibEscape(i.year) + "}",
    ];
    if (text(i.venue) && type !== "preprint") fields.push((type === "conference" ? "booktitle" : "journal") + " = {" + bibEscape(i.venue) + "}");
    if (type === "preprint") {
      if (arxiv(i)) fields.push("eprint = {" + bibEscape(arxiv(i)) + "}", "archivePrefix = {arXiv}", "eprinttype = {arxiv}");
      else if (text(i.venue)) fields.push("howpublished = {" + bibEscape(i.venue) + "}");
    }
    // DOI 和 URL 是識別符號，不是 TeX 正文；轉義會改變匯入後的真實值。只去掉會破壞條目結構的花括號和換行。
    const ident = (s) => text(s).replace(/[{}\r\n]/g, "");
    if (ident(i.doi)) fields.push("doi = {" + ident(PR.normalizeDoi(i.doi)) + "}");
    if (ident(i.url)) fields.push("url = {" + ident(i.url) + "}");
    return "@" + ({ journal: "article", conference: "inproceedings", preprint: "misc" }[type]) + "{" + key + ",\n  " + fields.join(",\n  ") + "\n}";
  }

  const ABNT_SUFFIX = /^(?:j[úu]nior|jr|filho|neto|sobrinho|segundo|terceiro)$/i;

  function abntSplit(name) {
    if (chinese(name)) return { family: name, given: "" };
    const clean = text(name);
    if (clean.includes(",")) {
      const [last, ...rest] = clean.split(",");
      return { family: text(last), given: text(rest.join(",")) };
    }
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length >= 3 && ABNT_SUFFIX.test(parts[parts.length - 1].replace(/\./g, ""))) {
      return { family: parts.slice(-2).join(" "), given: parts.slice(0, -2).join(" ") };
    }
    return { family: parts[parts.length - 1] || "", given: parts.slice(0, -1).join(" ") };
  }

  function abntAuthor(name) {
    if (chinese(name)) return name;
    const { family, given } = abntSplit(name);
    return family.toLocaleUpperCase("pt-BR") + (given ? ", " + given : "");
  }

  PR.cite = function (i, style) {
    if (style === "bibtex") return bibtex(i, citeKey(i));
    const names = authors(i);
    if (style === "apa") {
      const formatted = names.map((n) => authorName(n, true));
      const who = names.length > 20 ? formatted.slice(0, 19).join(", ") + ", … " + formatted[formatted.length - 1] :
        formatted.length > 1 ? formatted.slice(0, -1).join(", ") + ", & " + formatted[formatted.length - 1] : formatted[0] || "";
      return [who, "(" + (text(i.year) || "n.d.") + ").", sentence(title(i)), source(i) + (text(i.url) ? (source(i) ? ". " : "") + text(i.url) : "")].filter(Boolean).join(" ");
    }
    if (style === "abnt") {
      const who = names.length > 3 ? abntAuthor(names[0]) + " et al." : names.map(abntAuthor).join("; ");
      const doi = PR.normalizeDoi(i.doi);
      const pub = sentence([source(i), text(i.year)].filter(Boolean).join(", "));
      const access = doi ? "DOI: https://doi.org/" + doi + "." : (text(i.url) ? "Disponível em: " + text(i.url) + "." : "");
      return [sentence(who), sentence(title(i)), pub, access].filter(Boolean).join(" ");
    }
    const who = names.slice(0, 3).map((n) => authorName(n, false)).join(", ") +
      (names.length > 3 ? (names.some(chinese) ? ", 等" : ", et al.") : ""); // i18n-ok：引用按作者語言生成，不跟隨介面語言
    const marker = { journal: "J", conference: "C", preprint: "EB/OL" }[PR.citeType(i)];
    return [sentence(who), title(i) + "[" + marker + "].", sentence([source(i), text(i.year)].filter(Boolean).join(", ")), sentence(text(i.url))].filter(Boolean).join(" ");
  };

  PR.citeMissing = function (i, style) {
    const missing = [];
    if (!authors(i).length) missing.push(PR.t("作者"));
    if (!text(i.year)) missing.push(PR.t("年份"));
    if (!title(i)) missing.push(PR.t("題名"));
    if (style !== "bibtex" && style !== "zotero" && !source(i)) missing.push(PR.t("出處"));
    return missing;
  };

  function compareAuthor(a, b, style) {
    const first = style === "abnt" ? abntSplit(authors(a)[0] || "").family : surname(authors(a)[0] || "");
    const second = style === "abnt" ? abntSplit(authors(b)[0] || "").family : surname(authors(b)[0] || "");
    if (style === "gb" && !!first !== !!second) return first ? -1 : 1;
    if (style === "gb" && chinese(first) !== chinese(second)) return chinese(first) ? 1 : -1;
    if (style === "abnt") {
      return first.localeCompare(second, "pt-BR", { sensitivity: "base" }) || title(a).localeCompare(title(b), "pt-BR");
    }
    return first.localeCompare(second, chinese(first) && chinese(second) ? "zh-CN-u-co-pinyin" : "en", { sensitivity: "base" }) || title(a).localeCompare(title(b), "en");
  }

  function suffix(n) {
    let out = "";
    do { out = String.fromCharCode(97 + n % 26) + out; n = Math.floor(n / 26) - 1; } while (n >= 0);
    return out;
  }

  /* 按第一作者排序（著者-出版年制的順序）；匯出框裡選了別的順序時傳 order = "keep" 原樣輸出 */
  PR.citeSort = (items, style) => items.slice().sort((a, b) => compareAuthor(a, b, style));
  PR.citeBatch = function (items, style, order) {
    if (style === "zotero") return PR.citeZotero(items);
    if (style !== "bibtex") return (order === "keep" ? items.slice() : PR.citeSort(items, style))
      .map((i, n) => (style === "gb" ? "[" + (n + 1) + "] " : "") + PR.cite(i, style)).join("\n\n");
    const keys = items.map(citeKey), counts = new Map(), used = new Set(keys), next = new Map();
    keys.forEach((key) => counts.set(key, (counts.get(key) || 0) + 1));
    return items.map((i, n) => {
      const base = keys[n];
      let key = base;
      if (counts.get(base) > 1) {
        let index = next.get(base) || 0;
        do { key = base + suffix(index++); } while (used.has(key));
        next.set(base, index); used.add(key);
      }
      return bibtex(i, key);
    }).join("\n\n");
  };
})(window.PR);
