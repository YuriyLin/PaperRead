/* Find the symbols inside a TeX formula and tell which rendered glyphs belong to each one.
   Pure logic, no DOM. The interface that uses it is formula-lens.js.
   - A symbol is a letter (optionally styled or accented) plus the scripts that name it: \mathcal{L}_{CE}, W^{Q}, \hat{y}.
     Exponents and computed indices (x^2, x^{n-1}, a_{i+1}) are not part of the name, and the d of dt is no symbol.
   - Glyphs are matched by rendering a second copy in which every symbol carries a marker color. Color never changes
     KaTeX's glyph order, so the n-th glyph of the copy is the n-th glyph of the formula on the page, whose own
     markup stays untouched. */
(function (PR) {
  "use strict";
  const words = (s) => new Set(s.split(" "));
  const LETTERS = words("alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa varkappa lambda mu nu xi pi varpi rho varrho sigma varsigma tau upsilon phi varphi chi psi omega " +
    "Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega ell hbar imath jmath aleph Re Im");
  const STYLES = { mathbf: "mathbf", textbf: "mathbf", boldsymbol: "boldsymbol", bm: "boldsymbol", pmb: "boldsymbol", mathcal: "mathcal", mathscr: "mathscr", mathbb: "mathbb", mathfrak: "mathfrak",
    mathsf: "mathsf", textsf: "mathsf", mathtt: "mathtt", texttt: "mathtt", mathit: "mathit", textit: "mathit", mathnormal: "mathit",
    mathrm: "mathrm", text: "mathrm", textrm: "mathrm", textnormal: "mathrm", operatorname: "mathrm", "operatorname*": "mathrm" };
  const ACCENTS = { hat: "hat", widehat: "hat", bar: "bar", overline: "bar", tilde: "tilde", widetilde: "tilde", vec: "vec", dot: "dot", ddot: "ddot", breve: "breve", check: "check", mathring: "mathring" };
  // Commands whose first argument is not math
  const SKIP_ARG = words("begin end label tag ref eqref hspace hspace* vspace vspace* color textcolor phantom hphantom vphantom");
  // Upright words that are ordinary functions or prose, never something a paper defines
  const PLAIN = words("d e T if otherwise where for and or with else then is are s.t. such that all in of to from by on exp log ln max min arg argmax argmin sup inf lim det dim ker sin cos tan tanh sgn tr rank diag sign mean std var");
  const NAME_MAX = 60;

  function tokenize(tex) {
    const out = [];
    const re = /\\(?:[a-zA-Z]+\*?|[\s\S])|\s+|[\s\S]/g;
    for (let m; (m = re.exec(tex));) out.push({ t: m[0], s: m.index, e: m.index + m[0].length, space: /^\s/.test(m[0]) });
    return out;
  }
  const cmd = (tok) => (tok && /^\\[a-zA-Z]/.test(tok.t) ? tok.t.slice(1) : "");
  const isLetter = (tok) => !!tok && /^[A-Za-z]$/.test(tok.t);
  const skipSpace = (T, i) => { while (T[i] && T[i].space) i++; return i; };

  /* The argument starting at i: { from, to } is its content, next is the token after it */
  function argument(T, i) {
    i = skipSpace(T, i);
    if (!T[i] || T[i].t === "}") return null;
    if (T[i].t !== "{") {
      const name = cmd(T[i]);
      if (STYLES[name] || ACCENTS[name]) {
        const inner = argument(T, i + 1);
        return inner && { from: i, to: inner.next, next: inner.next };
      }
      return { from: i, to: i + 1, next: i + 1 };
    }
    let depth = 0;
    for (let j = i; j < T.length; j++) {
      if (T[j].t === "{") depth++;
      else if (T[j].t === "}" && !--depth) return { from: i + 1, to: j, next: j + 1 };
    }
    return null;
  }
  const startsLetter = (T, i) => isLetter(T[i]) || LETTERS.has(cmd(T[i])) || !!STYLES[cmd(T[i])] || !!ACCENTS[cmd(T[i])];

  /* What the whole formula tells about single letters:
     - inner: where the d of a derivative is, in \frac{dx}{dt} and dx/dt
     - integral: from which token on a d in front of a letter belongs to dx
     - alone: letters that stand by themselves or in a pair, so that PBK next to PA and B is a product and not a name */
  function context(T) {
    const inner = new Set(), alone = new Set();
    let integral = Infinity;
    const isD = (i, to) => i < to && T[i] && T[i].t === "d";
    const operator = (i, to) => {  // the d of dx
      const next = skipSpace(T, i + 1);
      return isD(i, to) && next < to && startsLetter(T, next);
    };
    const derivative = (n, nTo, m, mTo) => {
      n = skipSpace(T, n); m = skipSpace(T, m);
      if (!operator(m, mTo) || !isD(n, nTo)) return;
      const next = skipSpace(T, n + 1);
      if (next >= nTo || T[next].t === "^" || startsLetter(T, next)) { inner.add(n); inner.add(m); }
    };
    for (let i = 0; i < T.length; i++) {
      const name = cmd(T[i]);
      if (/^(?:i{0,3}|o)int$/.test(name)) integral = Math.min(integral, i);
      else if (/^[dt]?frac$/.test(name)) {
        const over = argument(T, i + 1), under = over && argument(T, over.next);
        if (under) derivative(over.from, over.to, under.from, under.to);
      } else if (T[i].t === "/") {
        let n = i;  // back to the start of what is divided
        while (n > 0 && !/^(?:[=+\-,;&(\[{]|\\[,;:!]|\\\\)$/.test(T[n - 1].t)) {
          if (T[n - 1].t === ")") { while (n > 1 && T[n - 1].t !== "(") n--; }
          n--;
        }
        derivative(n, i, i + 1, T.length);
      } else if (isD(i, T.length)) {
        // dx = f dt + g dW: once dt is there, the other differentials are too
        const t = skipSpace(T, i + 1), after = skipSpace(T, t + 1);
        if (T[t] && T[t].t === "t" && !(T[after] && (T[after].t === "_" || isLetter(T[after])))) integral = 0;
      }
    }
    for (let i = 0; i < T.length; i++) {
      const run = [];
      for (; isLetter(T[i]); i = skipSpace(T, i + 1)) run.push(T[i].t);
      if (run.length < 3) run.forEach((c) => alone.add(c));
    }
    T.differential = (i, to) => inner.has(i) || (i >= integral && operator(i, to));
    T.integral = integral;
    T.alone = alone;
  }
  /* Whether neighbouring letters are one name (lrate, FFN) rather than a product (PBK) or an integrand (udt) */
  function isName(T, i, text, spaced) {
    const letters = text.replace(/\\_/g, "");
    if (letters.length < 3 || (letters.length === 3 && spaced)) return false;
    if (letters !== text) return true;
    // OCR puts spaces into names (l r a t e), but P B K x with spaces is a product
    if (spaced && letters.length < 6 && !/^[A-Z]?[a-z]+$/.test(text)) return false;
    if (/^[A-Za-z]{0,2}(?:d[a-z])*dt$/.test(text) || (i >= T.integral && /^[A-Za-z]?(?:d[a-ce-z])+$/.test(text))) return false;
    return letters.length > 4 || [...new Set(letters)].filter((c) => T.alone && T.alone.has(c)).length < 2;
  }
  const source = (T, from, to) => (to > from ? T.slice(from, to).map((x) => (x.space ? " " : x.t)).join("").trim() : "");

  /* One spelling for the many ways of writing the same script: no spaces, no upright wrapper */
  function scriptKey(T, from, to) {
    let out = "";
    for (let i = from; i < to; i++) {
      const tok = T[i], name = cmd(tok);
      if (tok.space) continue;
      if (STYLES[name]) {
        const arg = argument(T, i + 1);
        if (!arg || arg.next > to) return "";
        const inner = scriptKey(T, arg.from, arg.to), style = STYLES[name];
        out += style === "mathrm" ? inner : "\\" + style + "{" + inner + "}";
        i = arg.next - 1;
      } else if (name) out += (ACCENTS[name] ? "\\" + ACCENTS[name] : tok.t) + (/^[A-Za-z]/.test((T[i + 1] || {}).t || "") ? " " : "");
      else out += tok.t;
    }
    // a_{{x}} and a_{x} are the same
    return out.replace(/^\{([^{}]*)\}$/, "$1");
  }
  /* Whether a script names the symbol, rather than being computed from something */
  function names(T, from, to) {
    if (source(T, from, to).length > NAME_MAX || to <= from) return false;
    for (let i = from; i < to; i++) {
      const tok = T[i], name = cmd(tok);
      if (tok.space || /^[A-Za-z0-9,_^*'(){}]$/.test(tok.t) || LETTERS.has(name) || ACCENTS[name] || name === "prime" || name === "ast" || name === "star") continue;
      if (STYLES[name]) {
        const arg = argument(T, i + 1);
        if (!arg) return false;
        i = arg.next - 1;
        continue;
      }
      return false;
    }
    return true;
  }
  /* A^T: the transpose mark is an operation, not a symbol to look up */
  const transpose = (T, arg) => /^(?:T|\\top|\\intercal)$/.test(source(T, arg.from, arg.to));
  function namesAsSuperscript(T, from, to) {
    const raw = source(T, from, to);
    if (raw === "+" || raw === "-") return true;
    // x^2, x^{0.5}, x^n and A^T are powers and transposes
    if (!raw || /^[\d.\s]+$/.test(raw) || /^[a-z]$/.test(raw) || raw === "T" || raw === "\\top") return false;
    return names(T, from, to);
  }

  /* The letter part at i: { key, tex, next } or null; skip: tokens that must not be read as letters */
  function nucleus(T, i) {
    const tok = T[i], name = cmd(tok);
    if (isLetter(tok)) {
      // Letters in a row are one name when they spell a word: lrate, FFN; also "l r a t e" from OCR
      let j = i, last = i, text = "", spaced = false;
      for (; T[j]; j++) {
        if (T[j].space) { spaced = true; continue; }
        if (!isLetter(T[j]) && !(T[j].t === "\\_" && text)) break;
        text += T[j].t === "\\_" ? "\\_" : T[j].t;
        last = j;
      }
      if (isName(T, i, text, spaced)) return { key: "\\mathrm{" + text + "}", tex: "\\mathit{" + text + "}", next: last + 1 };
      return { key: tok.t, tex: tok.t, next: i + 1 };
    }
    if (LETTERS.has(name)) return { key: tok.t, tex: tok.t, next: i + 1 };
    if (!STYLES[name] && !ACCENTS[name]) return null;
    const arg = argument(T, i + 1);
    if (!arg) return null;
    const raw = source(T, arg.from, arg.to), upright = STYLES[name] === "mathrm";
    if (ACCENTS[name]) {
      const first = skipSpace(T, arg.from), inner = T[first] && first < arg.to && nucleus(T, first);
      if (!inner || skipSpace(T, inner.next) < arg.to) return null;
      return { key: "\\" + ACCENTS[name] + "{" + inner.key + "}", tex: "\\" + name + "{" + inner.tex + "}", next: arg.next };
    }
    const text = raw.replace(/\\text\{-\}/g, "-");
    const flat = /^\\(?:text|math)/.test(tok.t) && !/^\\text/.test(tok.t) || name === "bm" || name === "boldsymbol" || name === "pmb" || name.startsWith("operatorname") ? text.replace(/\s+/g, "") : text;
    if (upright && (/\s/.test(flat) || PLAIN.has(flat) || PLAIN.has(flat.toLowerCase()) && flat.length > 1)) return { skip: arg.next };
    if (LETTERS.has(flat.slice(1)) && flat[0] === "\\" || /^[A-Za-z0-9][A-Za-z0-9-]*$/.test(flat)) {
      if (upright && /^\d/.test(flat)) return { skip: arg.next };
      return { key: "\\" + STYLES[name] + "{" + flat + "}", tex: source(T, i, arg.next), next: arg.next };
    }
    return tok.t.startsWith("\\text") ? { skip: arg.next } : null;
  }

  /* All symbols of a formula in source order: { key, tex, base, pieces: [[start, end], …] } */
  function scan(tex) {
    const T = tokenize(String(tex || "")), out = [];
    context(T);
    function walk(from, to) {
      for (let i = from; i < to;) {
        const tok = T[i], name = cmd(tok);
        if (SKIP_ARG.has(name)) {
          const arg = argument(T, i + 1);
          i = arg ? arg.next : i + 1;
          // \begin{array}{ccc}: the column spec is not math either
          if (arg && name === "begin" && /^(?:array|tabular|alignedat)/.test(source(T, arg.from, arg.to))) { const spec = argument(T, i); if (spec) i = spec.next; }
          continue;
        }
        if (tok.t === "\\\\") {  // \\[4pt]
          i = skipSpace(T, i + 1);
          if (T[i] && T[i].t === "[") while (i < to && T[i].t !== "]") i++;
          continue;
        }
        if (tok.t === "^") {  // (AB)^T
          const arg = argument(T, i + 1);
          if (arg && transpose(T, arg)) { i = arg.next; continue; }
        }
        const n = nucleus(T, i);
        if (!n) { i++; continue; }
        if (n.key === "d" && T.differential(i, to)) { i++; continue; }  // dt: an operation on t
        if (n.skip) { i = n.skip; continue; }
        let j = n.next, primes = "", sub = null, sup = null;
        for (;;) {
          const at = skipSpace(T, j);
          if (at >= to || !T[at]) break;
          if (T[at].t === "'") { primes += "'"; j = at + 1; continue; }
          const which = T[at].t;
          if ((which === "_" && !sub) || (which === "^" && !sup)) {
            const arg = argument(T, at + 1);
            if (!arg || arg.next > to) break;
            if (which === "_") sub = arg; else sup = arg;
            j = arg.next;
            continue;
          }
          break;
        }
        const pieces = [[T[i].s, T[n.next - 1].e]], rest = [];
        const symbol = { key: n.key + primes, tex: n.tex + primes, base: n.key + primes, pieces };
        const add = (arg, mark, ok) => {
          if (!ok) { rest.push(arg); return; }
          const text = scriptKey(T, arg.from, arg.to);
          if (!text) { rest.push(arg); return; }
          symbol.key += mark + "{" + text + "}";
          symbol.tex += mark + "{" + source(T, arg.from, arg.to) + "}";
          pieces.push([T[arg.from].s, T[arg.to - 1].e]);
        };
        if (sub) add(sub, "_", names(T, sub.from, sub.to));
        if (sup && !transpose(T, sup)) add(sup, "^", namesAsSuperscript(T, sup.from, sup.to));
        out.push(symbol);
        rest.sort((a, b) => a.from - b.from).forEach((arg) => walk(arg.from, arg.to));
        i = j;
      }
    }
    walk(0, T.length);
    return out;
  }

  /* ---------- glyphs ---------- */
  const MARK = 0x5a0000;
  const ENTITY = { "&lt;": "<", "&gt;": ">", "&amp;": "&", "&quot;": '"', "&#x27;": "'" };
  /* Every piece of text KaTeX put into its visible half, with the marker color it carries */
  function glyphs(html) {
    const visible = html.slice(html.indexOf('class="katex-html"'));
    const out = [];
    for (const m of visible.matchAll(/<[a-z]+([^<>]*)>([^<]+)/g)) {
      const color = m[1].match(/color:#5a([0-9a-f]{4})/);
      out.push({ text: m[2].replace(/&(?:lt|gt|amp|quot|#x27);/g, (x) => ENTITY[x]), symbol: color ? parseInt(color[1], 16) : -1 });
    }
    return out;
  }

  /* KaTeX joins neighbouring letters into one piece of text, which the marker colors split again: line the two up by
     character. A piece shared by several symbols belongs to none of them. */
  function align(plain, colored) {
    const owner = colored.flatMap((g) => Array.from(g.text, () => g.symbol));
    if (plain.map((g) => g.text).join("") !== colored.map((g) => g.text).join("")) return null;
    let at = 0;
    return plain.map((g) => {
      const mine = owner.slice(at, at += Array.from(g.text).length);
      return { text: g.text, symbol: mine.every((n) => n === mine[0]) ? mine[0] : -1 };
    });
  }

  const cache = new Map();
  /* { symbols, glyphs: [{ text, symbol }] }; glyphs is null when the two renderings do not line up */
  function analyze(tex, display) {
    const id = (display ? "D" : "I") + tex;
    if (cache.has(id)) return cache.get(id);
    const symbols = scan(tex), result = { symbols, glyphs: null };
    cache.set(id, result);
    if (!symbols.length || symbols.length > 0xffff) return result;
    const cuts = symbols.flatMap((s, n) => s.pieces.map(([a, b]) => [a, b, n])).sort((x, y) => y[0] - x[0]);
    let marked = tex;
    for (const [a, b, n] of cuts) marked = marked.slice(0, a) + "{\\textcolor{#" + (MARK + n).toString(16) + "}{" + marked.slice(a, b) + "}}" + marked.slice(b);
    const options = { displayMode: !!display, throwOnError: true, strict: "ignore", trust: false };
    try {
      const plain = glyphs(katex.renderToString(tex, options)), colored = glyphs(katex.renderToString(marked, options));
      result.glyphs = align(plain, colored);
    } catch (e) { /* a formula KaTeX cannot parse simply has no symbols to point at */ }
    return result;
  }

  PR.formulaSymbols = { scan, analyze };
})(window.PR);
