/* 問 AI 支援即時數學公式編輯的輸入框；在僅載入精簡測試環境時自動退回純文字框。 */
(function (PR) {
  "use strict";
  PR.createChatComposer = function (st, send) {
    let editor, root, activeMath = null;
    const hasRich = () => !!(PR.noteLibraries && typeof PR.noteLibraries.createEditor === "function");
    const parse = (text) => editor.markdown.parse(text || "");

    function mathView(display) {
      return ({ node, view, getPos }) => {
        const dom = document.createElement(display ? "div" : "span");
        dom.dataset.type = display ? "block-math" : "inline-math";
        dom.className = display ? "ch-math-block" : "ch-math-inline";
        let field;
        function resize() {
          if (!field) return;
          if (display) { field.style.height = "auto"; field.style.height = field.scrollHeight + "px"; }
          else field.style.width = Math.max(2, field.value.length + 1) + "ch";
        }
        function edit(focus) {
          if (!field) {
            field = document.createElement(display ? "textarea" : "input");
            field.className = "ch-math-source";
            field.value = node.attrs.latex;
            field.setAttribute("aria-label", PR.t("LaTeX 公式"));
            if (display) field.rows = 1;
            field.oninput = () => { activeMath = commit; resize(); };
            field.onfocus = () => { activeMath = commit; };
            field.onblur = commit;
            field.onkeydown = (event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
                event.preventDefault();
                field.blur();
                editor.commands.focus(getPos() + node.nodeSize);
              }
            };
            dom.replaceChildren(field);
            resize();
            requestAnimationFrame(resize);
          }
          if (focus) { field.focus(); field.select(); }
        }
        function paint() {
          dom.dataset.latex = node.attrs.latex;
          let html;
          try { html = katex.renderToString(node.attrs.latex, { displayMode: display, throwOnError: true, strict: "ignore", trust: false }); }
          catch { edit(false); return; }
          field = null;
          dom.innerHTML = html;
        }
        function commit() {
          if (!field) return;
          if (activeMath === commit) activeMath = null;
          const tex = field.value, pos = getPos();
          if (typeof pos !== "number") return;
          if (tex !== node.attrs.latex) view.dispatch(view.state.tr.setNodeMarkup(pos, null, { ...node.attrs, latex: tex }));
          else paint();
        }
        dom.onclick = (event) => { if (event.target !== field) { event.preventDefault(); edit(true); } };
        paint();
        return {
          dom,
          update(next) {
            if (next.type !== node.type) return false;
            node = next;
            dom.dataset.latex = node.attrs.latex;
            if (field && document.activeElement === field) { field.value = node.attrs.latex; resize(); }
            else paint();
            return true;
          },
          stopEvent: (event) => !!field && field.contains(event.target),
          ignoreMutation: () => true,
          destroy() { if (activeMath === commit) activeMath = null; },
        };
      };
    }

    function html(placeholder) {
      if (hasRich()) return '<div id="chatInputHost"></div>';
      return '<textarea id="chatInput" rows="1" aria-label="' + PR.t("提問，可貼上圖片") + '" placeholder="' + PR.esc(placeholder) + '">' + PR.esc(st.draft) + "</textarea>";
    }

    function mount(host) {
      if (!host || !hasRich()) return;
      if (!editor) {
        root = document.createElement("div");
        root.className = "ch-input-editor";
        const surface = document.createElement("div");
        root.append(surface);
        editor = PR.noteLibraries.createEditor({
          element: surface,
          content: "",
          onChange: (value) => { st.draft = value; },
          onSelection() {},
          onMathClick() {},
        });
        editor.setOptions({ editorProps: {
          ...editor.options.editorProps,
          nodeViews: { ...editor.view.props.nodeViews, inlineMath: mathView(false), blockMath: mathView(true) },
          attributes: {
            id: "chatInput",
            class: "ch-input",
            role: "textbox",
            "aria-multiline": "true",
            "aria-label": PR.t("提問，可貼上圖片"),
          },
          handleKeyDown(view, event) {
            if (event.key === "Enter" && !event.shiftKey && !event.isComposing && !view.composing) {
              event.preventDefault();
              send(read());
              return true;
            }
            if (event.key === "Escape") view.dom.blur();
            return false;
          },
          handlePaste(view, event) {
            if (Array.from(event.clipboardData?.items || []).some((item) => item.kind === "file")) return false;
            const text = event.clipboardData?.getData("text/plain");
            if (!text) return false;
            event.preventDefault();
            editor.commands.insertContent(parse(text).content);
            return true;
          },
          handleDrop() { return false; },
        } });
        editor.commands.setContent(parse(st.draft), { emitUpdate: false });
      }
      host.append(root);
      editor.view.dom.dataset.placeholder = st.images.length ? PR.t("補充問題，或直接傳送圖片…") : PR.t("輸入問題，或貼上截圖…");
    }

    function read() {
      activeMath?.();
      if (editor) return editor.getMarkdown();
      const ta = PR.$("#chatInput");
      return ta && "value" in ta ? ta.value : st.draft;
    }

    function write(text) {
      st.draft = text;
      activeMath = null;
      if (editor) editor.commands.setContent(parse(text), { emitUpdate: false });
      else {
        const ta = PR.$("#chatInput");
        if (ta && "value" in ta) ta.value = text;
      }
    }

    function focus() {
      if (editor) editor.commands.focus();
      else {
        const ta = PR.$("#chatInput");
        ta && ta.focus && ta.focus();
      }
    }

    return { html, mount, read, write, focus };
  };
})(window.PR);
