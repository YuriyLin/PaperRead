"""將論文譯文、原文、插圖、劃線與筆記匯出為標準 EPUB 3.0（.epub）電子書。

公式隨書儲存為獨立的 SVG 圖片，無需在閱讀器中執行指令碼。
"""
from __future__ import annotations

import html as htmllib
import io
import mimetypes
import os
import re
import uuid
import xml.etree.ElementTree as ET
import zipfile
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from . import headings, significance
from .i18n import tr
from .store import Workspace
from .epub_math import render_equation

_XHTML_NS = "http://www.w3.org/1999/xhtml"
_EPUB_NS = "http://www.idpf.org/2007/ops"
_CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_VALID_ID_RE = re.compile(r"[^A-Za-z0-9_.-]+")

# Inline token pattern (code fences, inline code, math, links, footnotes)
_INLINE_TOKENS = re.compile(
    r"(?<!\\)(`{3,})([\s\S]*?)\1"
    r"|(?<!\\)(`+)([^\n`]+?)\3"
    r"|(?<!\\)\$\$([\s\S]+?)(?<!\\)\$\$"
    r"|(?<![\\$])\$(?!\$)((?![0-9])(?:\\\$|[^$\n])+?|[0-9](?:\\\$|[^$\n])*?(?<![\s，。；、：（(\u3400-\u9fff])(?=\$(?![0-9])))(?<!\\)\$(?!\$)"  # i18n-ok
    r"|(?<!\\)\\\[([\s\S]+?)(?<!\\)\\\]"
    r"|(?<!\\)\\\(([\s\S]+?)(?<!\\)\\\)"
    r"|(?<!\\)\[((?:\\.|[^\[\]\\\n])+)\]\(((?:[^\s()<>]|\([^\s()<>]*\))+)\)"
    r"|\[\^([0-9]+|[*†‡§¶∗])\]"
)

_BOLD_RE = re.compile(r"(?<!\\)\*\*(.+?)(?<!\\)\*\*", re.S)
_ITALIC_RE = re.compile(r"(?<!\\)\*(?!\s)(.+?)(?<!\s)(?<!\\)\*", re.S)
_TABLE_NOTE_RE = re.compile(r"^(?:\*{1,2})?(?:notes?|注[释釋]?|備註|备注)\s*[:：.]", re.I)  # i18n-ok
_INTERNAL_LINK_RE = re.compile(r"^#(fig|tab|eq|sec|alg|lst):(.+)$")
_URL_RE = re.compile(r"(https?://[^\s<]+[^\s<.,;)])")

_STYLE_CSS = """\
@charset "UTF-8";

body {
  font-family: "Noto Serif CJK TC", "Source Han Serif TC", "Noto Serif CJK SC", "Source Han Serif SC", "Songti SC", Georgia, serif;
  line-height: 1.75;
  margin: 1.2em 1.4em;
  color: #1f2328;
}

h1, h2, h3, h4 {
  font-family: "Noto Sans CJK TC", "PingFang TC", "Noto Sans CJK SC", "PingFang SC", "Helvetica Neue", Arial, sans-serif;
  line-height: 1.35;
  page-break-after: avoid;
  break-after: avoid;
  -webkit-column-break-after: avoid;
}

p, .zh, .en {
  orphans: 3;
  widows: 3;
}

body.cover-body {
  margin: 0;
  padding: 0;
  height: 100%;
  background-color: #faf7f2;
}

.cover-page {
  margin: 0;
  padding: 0;
  text-align: center;
  height: 100%;
}

.cover-page img {
  display: block;
  margin: 0 auto;
  max-width: 100%;
  max-height: 98vh;
  width: auto;
  height: auto;
  object-fit: contain;
}

h1 {
  font-size: 1.5em;
  margin: 0 0 0.4em 0;
}

h2 {
  font-size: 1.25em;
  margin: 1.5em 0 0.6em 0;
  border-bottom: 1px solid #d0d7de;
  padding-bottom: 0.25em;
}

h3 {
  font-size: 1.08em;
  margin: 1.2em 0 0.45em 0;
}

.paper-head {
  margin-bottom: 1.6em;
  padding-bottom: 1em;
  border-bottom: 1px solid #d0d7de;
}

.kicker {
  font-size: 0.85em;
  color: #57606a;
  margin-bottom: 0.4em;
}

.title-en {
  font-size: 1.05em;
  color: #424a53;
  margin: 0.25em 0 0.5em 0;
  font-style: italic;
}

.byline {
  font-size: 0.92em;
  color: #57606a;
  margin: 0.3em 0;
}

.sec-num {
  margin-right: 0.45em;
  color: #57606a;
}

.en-title {
  display: block;
  font-size: 0.8em;
  font-weight: normal;
  color: #57606a;
  margin-top: 0.2em;
}

.blk {
  margin: 0.9em 0;
}

.blk-abstract {
  background-color: #f6f8fa;
  border-left: 3px solid #6e7781;
  padding: 0.7em 1em;
}

.blk-footnote {
  font-size: 0.88em;
  color: #424a53;
  border-left: 2px solid #d0d7de;
  padding-left: 0.75em;
}

.bilingual-pair {
  margin: 0 0 0.85em 0;
}

.bilingual-pair.keep-together {
  page-break-inside: avoid;
  break-inside: avoid;
  -webkit-column-break-inside: avoid;
}

.bilingual-pair > .zh {
  page-break-after: avoid;
  break-after: avoid;
  -webkit-column-break-after: avoid;
}

.zh {
  margin: 0 0 0.35em 0;
}

.en {
  margin: 0.28em 0 0.45em 0;
  padding: 0.42em 0.72em;
  border-left: 2px solid #cbd5e1;
  border-radius: 0 6px 6px 0;
  background-color: #f8fafc;
  font-size: 0.89em;
  line-height: 1.58;
  color: #475569;
  page-break-inside: avoid;
  break-inside: avoid;
  -webkit-column-break-inside: avoid;
}

.en-only {
  margin: 0 0 0.5em 0;
}

ul, ol {
  margin: 0.6em 0;
  padding-left: 1.6em;
}

li {
  margin: 0.45em 0;
}

code {
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace;
  font-size: 0.88em;
  background-color: #f3f4f6;
  padding: 0.1em 0.25em;
  border-radius: 3px;
}

pre {
  background-color: #f6f8fa;
  border: 1px solid #d0d7de;
  border-radius: 4px;
  padding: 0.75em 0.9em;
  overflow-x: auto;
  white-space: pre-wrap;
  word-wrap: break-word;
  font-size: 0.85em;
  line-height: 1.5;
  page-break-inside: avoid;
  break-inside: avoid;
}

pre code {
  background-color: transparent;
  padding: 0;
}

img.equation {
  max-width: 100%;
  height: auto;
  background-color: transparent;
}

.math-display {
  display: block;
  text-align: center;
  margin: 0.5em 0;
}

.math-block {
  margin: 0.9em 0;
  padding: 0.65em 0.9em;
  background-color: #f6f8fa;
  border-radius: 4px;
  text-align: center;
  page-break-inside: avoid;
  break-inside: avoid;
}

.math-tex {
  background-color: transparent;
  font-size: 0.92em;
}

.math-tag {
  float: right;
  font-size: 0.88em;
  color: #57606a;
}

table.data-table {
  width: 100%;
  border-collapse: collapse;
  margin: 0.8em 0;
  font-size: 0.88em;
}

table.data-table th,
table.data-table td {
  border: 1px solid #d0d7de;
  padding: 0.4em 0.55em;
  vertical-align: top;
}

table.data-table th {
  background-color: #f6f8fa;
  font-weight: bold;
}

.sub {
  color: #57606a;
  font-size: 0.9em;
}

figure {
  margin: 1em 0;
  text-align: center;
  page-break-inside: avoid;
  break-inside: avoid;
  -webkit-column-break-inside: avoid;
}

figure img {
  max-width: 100%;
  height: auto;
}

figcaption, .table-caption, .table-note {
  font-size: 0.88em;
  color: #424a53;
  text-align: left;
  margin-top: 0.45em;
}

.figure-text {
  text-align: left;
  font-size: 0.86em;
  background-color: #f6f8fa;
  border-left: 2px solid #8c959f;
  padding: 0.45em 0.7em;
  margin: 0.5em 0;
}

.figure-missing {
  font-size: 0.88em;
  color: #57606a;
  font-style: italic;
  border: 1px dashed #d0d7de;
  padding: 0.6em;
}

mark.hl {
  padding: 0.04em 0.14em;
  border-radius: 3px;
  color: inherit;
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
}

mark.hl-yellow {
  background-color: rgba(250, 204, 21, 0.34);
  background-image: linear-gradient(to bottom, rgba(250, 204, 21, 0.34), rgba(250, 204, 21, 0.34));
  border-bottom: 2px solid rgba(234, 179, 8, 0.85);
}
mark.hl-green {
  background-color: rgba(74, 222, 128, 0.28);
  background-image: linear-gradient(to bottom, rgba(74, 222, 128, 0.28), rgba(74, 222, 128, 0.28));
  border-bottom: 2px solid rgba(34, 197, 94, 0.80);
}
mark.hl-blue {
  background-color: rgba(96, 165, 250, 0.28);
  background-image: linear-gradient(to bottom, rgba(96, 165, 250, 0.28), rgba(96, 165, 250, 0.28));
  border-bottom: 2px solid rgba(59, 130, 246, 0.80);
}
mark.hl-pink {
  background-color: rgba(244, 114, 182, 0.28);
  background-image: linear-gradient(to bottom, rgba(244, 114, 182, 0.28), rgba(244, 114, 182, 0.28));
  border-bottom: 2px solid rgba(236, 72, 153, 0.80);
}

aside.block-notes {
  margin: 0.5em 0 0.75em 0;
  padding: 0.55em 0.85em;
  border: 1px solid #f0dec8;
  border-left: 3.5px solid #b5651d;
  border-radius: 6px;
  background-color: #fdf8f2;
  font-size: 0.88em;
  page-break-inside: avoid;
  break-inside: avoid;
  -webkit-column-break-inside: avoid;
}

aside.ai-notes {
  border-color: #cfe2fb;
  border-left-color: #0969da;
  background-color: #f2f8ff;
}

.note-item {
  margin: 0.2em 0;
  page-break-inside: avoid;
  break-inside: avoid;
  -webkit-column-break-inside: avoid;
}

.note-label {
  font-weight: bold;
  margin-right: 0.35em;
}

.note-quote {
  color: #57606a;
  font-style: italic;
}

blockquote {
  margin: 0.6em 0;
  padding: 0.3em 0.85em;
  border-left: 3px solid #d0d7de;
  color: #424a53;
}

ol.refs {
  font-size: 0.86em;
  line-height: 1.55;
  padding-left: 1.5em;
}

ol.refs li.plain {
  list-style-type: none;
  margin-left: -1.2em;
}

.ref-label {
  font-weight: bold;
  margin-right: 0.4em;
}

.inline-note {
  background-color: #f6f8fa;
  border-left: 3px solid #0969da;
  border-radius: 0 6px 6px 0;
  padding: 0.55em 0.8em;
  font-size: 0.9em;
  page-break-inside: avoid;
  break-inside: avoid;
  -webkit-column-break-inside: avoid;
}

.paper-note-chapter p {
  margin: 0.7em 0;
}

.lang-mso {
  position: relative;
}

.mso-radio {
  position: absolute;
  left: -9999px;
  width: 1px;
  height: 1px;
  opacity: 0;
  overflow: hidden;
  margin: 0;
}

.mso-bar {
  display: inline-flex;
  align-items: center;
  gap: 0.25em;
  margin: 0 0 1em 0;
  padding: 0.25em;
  background-color: #f4efe6;
  border: 1px solid #e2dbd0;
  border-radius: 999px;
}

.mso-btn {
  display: inline-block;
  min-height: 36px;
  padding: 0.35em 1.05em;
  border: none;
  border-radius: 999px;
  background: transparent;
  -webkit-appearance: none;
  appearance: none;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
  font-family: "Noto Sans CJK TC", "PingFang TC", "Noto Sans CJK SC", "Helvetica Neue", Arial, sans-serif;
  font-size: 0.84em;
  line-height: 1.4;
  color: #57534e;
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
}

#mso-bi:checked ~ .mso-bar .mso-btn-bi,
#mso-zh:checked ~ .mso-bar .mso-btn-zh,
#mso-en:checked ~ .mso-bar .mso-btn-en,
.lang-mso[data-lang-mode="bi"] .mso-btn-bi,
.lang-mso[data-lang-mode="zh"] .mso-btn-zh,
.lang-mso[data-lang-mode="en"] .mso-btn-en {
  background-color: #18181b;
  color: #faf7f2;
  font-weight: bold;
}

#mso-zh:checked ~ .mso-content .bilingual-pair > .en,
#mso-zh:checked ~ .mso-content .en-title,
#mso-zh:checked ~ .mso-content .title-en,
.lang-mso[data-lang-mode="zh"] .mso-content .bilingual-pair > .en,
.lang-mso[data-lang-mode="zh"] .mso-content .en-title,
.lang-mso[data-lang-mode="zh"] .mso-content .title-en {
  display: none;
}

#mso-en:checked ~ .mso-content .bilingual-pair > .zh,
#mso-en:checked ~ .mso-content .zh-title,
#mso-en:checked ~ .mso-content .title-zh,
.lang-mso[data-lang-mode="en"] .mso-content .bilingual-pair > .zh,
.lang-mso[data-lang-mode="en"] .mso-content .zh-title,
.lang-mso[data-lang-mode="en"] .mso-content .title-zh {
  display: none;
}

#mso-en:checked ~ .mso-content .bilingual-pair > .en,
.lang-mso[data-lang-mode="en"] .mso-content .bilingual-pair > .en {
  margin: 0 0 0.7em 0;
  padding: 0;
  border-left: none;
  border-radius: 0;
  background-color: transparent;
  font-size: 1em;
  line-height: 1.72;
  color: inherit;
}

#mso-en:checked ~ .mso-content .en-title,
.lang-mso[data-lang-mode="en"] .mso-content .en-title {
  display: inline;
  font-size: 1em;
  font-style: normal;
  color: inherit;
  margin: 0;
}

#mso-en:checked ~ .mso-content .title-en,
.lang-mso[data-lang-mode="en"] .mso-content .title-en {
  font-size: 1.45em;
  font-weight: bold;
  font-style: normal;
  color: inherit;
  margin: 0 0 0.4em 0;
}
"""


def _dark_theme_css(prefix: str) -> str:
    """生成深色模式規則（同時支援系統 prefers-color-scheme 與手動 data-epub-theme）。"""
    return (
        f"{prefix} img.equation {{ background-color: transparent; -webkit-filter: invert(0.92); filter: invert(0.92); }}\n"
        f"{prefix} .math-block {{ background-color: rgba(255, 255, 255, 0.08); }}\n"
        f"{prefix} .math-tag {{ color: #a1a1aa; }}\n"
        f"{prefix} .en {{ background-color: rgba(255, 255, 255, 0.06); border-left-color: #475569; color: #cbd5e1; }}\n"
        f"{prefix} .mso-bar {{ background-color: #27272a; border-color: #3f3f46; }}\n"
        f"{prefix} .mso-btn {{ color: #d4d4d8; }}\n"
        f"{prefix} #mso-bi:checked ~ .mso-bar .mso-btn-bi,\n"
        f"{prefix} #mso-zh:checked ~ .mso-bar .mso-btn-zh,\n"
        f"{prefix} #mso-en:checked ~ .mso-bar .mso-btn-en,\n"
        f'{prefix} .lang-mso[data-lang-mode="bi"] .mso-btn-bi,\n'
        f'{prefix} .lang-mso[data-lang-mode="zh"] .mso-btn-zh,\n'
        f'{prefix} .lang-mso[data-lang-mode="en"] .mso-btn-en {{ background-color: #f4f4f5; color: #18181b; }}\n'
        f"{prefix} mark.hl-yellow {{ background-color: rgba(250, 204, 21, 0.34) !important; background-image: linear-gradient(to bottom, rgba(250, 204, 21, 0.34), rgba(250, 204, 21, 0.34)) !important; border-bottom: 2px solid rgba(250, 204, 21, 0.90) !important; color: inherit !important; }}\n"
        f"{prefix} mark.hl-green {{ background-color: rgba(74, 222, 128, 0.28) !important; background-image: linear-gradient(to bottom, rgba(74, 222, 128, 0.28), rgba(74, 222, 128, 0.28)) !important; border-bottom: 2px solid rgba(74, 222, 128, 0.85) !important; color: inherit !important; }}\n"
        f"{prefix} mark.hl-blue {{ background-color: rgba(96, 165, 250, 0.28) !important; background-image: linear-gradient(to bottom, rgba(96, 165, 250, 0.28), rgba(96, 165, 250, 0.28)) !important; border-bottom: 2px solid rgba(96, 165, 250, 0.85) !important; color: inherit !important; }}\n"
        f"{prefix} mark.hl-pink {{ background-color: rgba(244, 114, 182, 0.28) !important; background-image: linear-gradient(to bottom, rgba(244, 114, 182, 0.28), rgba(244, 114, 182, 0.28)) !important; border-bottom: 2px solid rgba(244, 114, 182, 0.85) !important; color: inherit !important; }}\n"
        f"{prefix} .hl-noteref {{ color: #fbbf24; }}\n"
        f"{prefix} .epub-footnotes {{ border-top-color: #3f3f46; }}\n"
        f"{prefix} .epub-footnote {{ background-color: rgba(245, 158, 11, 0.10); border-left-color: #d97706; }}\n"
        f"{prefix} .fn-quote {{ color: #a1a1aa; border-left-color: #52525b; }}\n"
        f"{prefix} .ai-fold {{ background-color: rgba(59, 130, 246, 0.10); border-color: #1e3a8a; border-left-color: #60a5fa; }}\n"
        f"{prefix} .ai-fold-summary {{ color: #93c5fd; }}\n"
        f"{prefix} .ai-fold-body {{ border-top-color: rgba(96, 165, 250, 0.22); }}\n"
    )


_STYLE_CSS = (
    _STYLE_CSS
    + """
.fn-ref {
  font-size: 0.72em;
  line-height: 0;
  vertical-align: super;
  margin-left: 0.12em;
}

.hl-noteref {
  color: #9a3412;
  text-decoration: none;
  font-weight: bold;
  padding: 0 0.15em;
}

.epub-footnotes {
  margin-top: 2em;
  padding-top: 1em;
  border-top: 1px solid #d0d7de;
  font-size: 0.88em;
}

.epub-footnotes-title {
  font-size: 1.05em;
  margin: 0 0 0.6em 0;
}

.epub-footnote {
  margin: 0.5em 0 0.85em 0;
  padding: 0.45em 0.75em;
  border-left: 3px solid #b5651d;
  border-radius: 0 6px 6px 0;
  background-color: #fdf8f2;
  page-break-inside: avoid;
  break-inside: avoid;
}

.fn-head {
  margin: 0 0 0.25em 0;
}

.fn-quote {
  margin: 0.2em 0 0.35em 0;
  padding-left: 0.6em;
  border-left: 2px solid #d8dee4;
  color: #57606a;
  font-style: italic;
}

.ai-fold {
  margin: 0.5em 0 0.75em 0;
  border: 1px solid #cfe2fb;
  border-left: 3.5px solid #0969da;
  border-radius: 6px;
  background-color: #f2f8ff;
  font-size: 0.88em;
}

.ai-fold-summary {
  padding: 0.55em 0.85em;
  font-weight: bold;
  color: #0550ae;
  cursor: pointer;
  list-style: none;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
  page-break-inside: avoid;
  break-inside: avoid;
  -webkit-column-break-inside: avoid;
}

.ai-fold-summary::-webkit-details-marker {
  display: none;
}

.ai-fold-summary::before {
  content: "▸ ";
  font-size: 0.85em;
}

.ai-fold[open] > .ai-fold-summary::before {
  content: "▾ ";
}

.ai-fold-body {
  padding: 0.55em 0.85em 0.65em 0.85em;
  border-top: 1px solid #dbeafe;
}
"""
    + "\n@media (prefers-color-scheme: dark) {\n"
    + _dark_theme_css('html:not([data-epub-theme="light"])')
    + "}\n\n"
    + _dark_theme_css('html[data-epub-theme="dark"]')
)


_MSO_JS = """\
(function () {
  var KEY = "paperread-epub-lang-mode";
  var ALLOWED = { bi: true, zh: true, en: true };

  function parseBg(el) {
    if (!el || !window.getComputedStyle) return null;
    var bg = window.getComputedStyle(el).backgroundColor;
    if (!bg) return null;
    var m = bg.match(/rgba?\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)(?:\\s*,\\s*([0-9.]+))?\\s*\\)/i);
    if (!m) return null;
    var a = m[4] === undefined ? 1 : parseFloat(m[4]);
    if (isNaN(a) || a <= 0.1) return null;
    return { r: parseInt(m[1], 10), g: parseInt(m[2], 10), b: parseInt(m[3], 10) };
  }

  function syncTheme() {
    var rootEl = document.documentElement;
    if (!rootEl) return;
    var rgb = parseBg(document.body) || parseBg(rootEl);
    if (!rgb) {
      rootEl.removeAttribute("data-epub-theme");
      return;
    }
    var luma = 0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b;
    rootEl.setAttribute("data-epub-theme", luma < 128 ? "dark" : "light");
  }

  function applyMode(root, mode) {
    if (!ALLOWED[mode]) mode = "bi";
    root.setAttribute("data-lang-mode", mode);
    var target = root.querySelector("#mso-" + mode);
    if (target) target.checked = true;
    var btns = root.querySelectorAll(".mso-btn[data-mode]");
    for (var k = 0; k < btns.length; k++) {
      var active = btns[k].getAttribute("data-mode") === mode;
      btns[k].setAttribute("aria-pressed", active ? "true" : "false");
    }
  }

  function init() {
    syncTheme();
    try {
      setTimeout(syncTheme, 60);
    } catch (e) {}
    if (window.MutationObserver) {
      try {
        var obs = new MutationObserver(syncTheme);
        if (document.documentElement) {
          obs.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class"] });
        }
        if (document.body) {
          obs.observe(document.body, { attributes: true, attributeFilter: ["style", "class"] });
        }
      } catch (e) {}
    }
    if (window.matchMedia) {
      try {
        var mq = window.matchMedia("(prefers-color-scheme: dark)");
        if (mq.addEventListener) mq.addEventListener("change", syncTheme);
        else if (mq.addListener) mq.addListener(syncTheme);
      } catch (e) {}
    }

    var containers = document.querySelectorAll(".lang-mso");
    if (!containers.length) return;

    var saved = null;
    try {
      saved = window.localStorage ? window.localStorage.getItem(KEY) : null;
    } catch (e) {}

    for (var i = 0; i < containers.length; i++) {
      (function (root) {
        var lastTouchAt = 0;
        applyMode(root, saved && ALLOWED[saved] ? saved : "bi");

        function selectMode(mode) {
          applyMode(root, mode);
          try {
            if (window.localStorage) window.localStorage.setItem(KEY, mode);
          } catch (e) {}
        }

        var bar = root.querySelector(".mso-bar");
        if (bar) {
          ["touchstart", "touchend", "click"].forEach(function (ev) {
            bar.addEventListener(ev, function (e) {
              e.stopPropagation();
            }, false);
          });
        }

        var btns = root.querySelectorAll(".mso-btn[data-mode]");
        for (var j = 0; j < btns.length; j++) {
          (function (btn) {
            var mode = btn.getAttribute("data-mode");
            btn.addEventListener("touchstart", function (e) {
              e.stopPropagation();
            }, false);
            btn.addEventListener("touchend", function (e) {
              e.preventDefault();
              e.stopPropagation();
              lastTouchAt = Date.now();
              selectMode(mode);
            }, false);
            btn.addEventListener("click", function (e) {
              e.preventDefault();
              e.stopPropagation();
              if (Date.now() - lastTouchAt < 450) return;
              selectMode(mode);
            }, false);
          })(btns[j]);
        }
      })(containers[i]);
    }

    var folds = document.querySelectorAll(".ai-fold-summary, .hl-noteref");
    for (var m = 0; m < folds.length; m++) {
      folds[m].addEventListener("touchstart", function (e) {
        e.stopPropagation();
      }, false);
      folds[m].addEventListener("click", function (e) {
        e.stopPropagation();
      }, false);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
"""


@dataclass
class _Asset:
    rel: str
    href: str
    media_type: str
    manifest_id: str
    data: bytes


@dataclass
class _TocEntry:
    title: str
    href: str
    level: int = 1
    children: list[_TocEntry] = field(default_factory=list)


@dataclass
class _Chapter:
    filename: str
    manifest_id: str
    title: str
    body_parts: list[str] = field(default_factory=list)


def _strip_ctrl(text: str) -> str:
    return _CTRL_RE.sub("", text)


def _esc(text: object) -> str:
    return htmllib.escape(_strip_ctrl(str(text if text is not None else "")), quote=True)


def _safe_xml_id(raw: str, prefix: str = "id") -> str:
    cleaned = _VALID_ID_RE.sub("-", _strip_ctrl(str(raw or ""))).strip("-")
    if not cleaned:
        return prefix
    if not cleaned[0].isalpha() and cleaned[0] != "_":
        return f"{prefix}-{cleaned}"
    return cleaned


def _plain_text(text: str) -> str:
    s = _strip_ctrl(str(text or ""))
    s = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", s)
    s = re.sub(r"\*\*([^*]+)\*\*", r"\1", s)
    s = re.sub(r"\*([^*]+)\*", r"\1", s)
    s = s.replace("`", "")
    return re.sub(r"\s+", " ", s).strip()


def _detect_lang(meta: dict, blocks: list[dict]) -> str:
    target = str(meta.get("target") or "").strip()
    if target:
        low = target.lower()
        if low in ("zh", "zh-cn", "zh-hans"):
            return "zh-CN"
        if low in ("zh-hant", "zh-tw", "zh-hk"):
            return "zh-TW"
        return target
    for b in blocks:
        if b.get("zh") or b.get("caption_zh"):
            return "zh-CN"
    return "en"


def _load_annotations(ws: Workspace) -> tuple[dict, list[dict], str]:
    """返回 (edits, active_notes, paper_note_body)。"""
    reader = ws.load("reader") or {}
    edits = reader.get("edits") if isinstance(reader.get("edits"), dict) else {}
    raw_notes = reader.get("notes")
    notes: list[dict] = []
    if isinstance(raw_notes, dict):
        notes.extend(n for n in raw_notes.values() if isinstance(n, dict))
    elif isinstance(raw_notes, list):
        notes.extend(n for n in raw_notes if isinstance(n, dict))

    # 兼容独立 annotations.json（如果存在）
    ann_path = ws.root / "annotations.json"
    if ann_path.is_file():
        import json
        try:
            ann = json.loads(ann_path.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            ann = None
        if isinstance(ann, dict):
            extra = ann.get("notes") or ann.get("annotations") or ann.get("highlights")
            if isinstance(extra, dict):
                notes.extend(n for n in extra.values() if isinstance(n, dict))
            elif isinstance(extra, list):
                notes.extend(n for n in extra if isinstance(n, dict))
        elif isinstance(ann, list):
            notes.extend(n for n in ann if isinstance(n, dict))

    seen_ids: set[str] = set()
    active_notes: list[dict] = []
    for n in notes:
        if n.get("deleted"):
            continue
        nid = str(n.get("id") or "")
        if nid:
            if nid in seen_ids:
                continue
            seen_ids.add(nid)
        active_notes.append(n)

    paper_note_raw = reader.get("paper_note")
    if isinstance(paper_note_raw, dict):
        paper_note_body = str(paper_note_raw.get("body") or "")
    elif isinstance(paper_note_raw, str):
        paper_note_body = paper_note_raw
    else:
        paper_note_body = ""

    return edits, active_notes, paper_note_body.strip()


def _normalize_cite_key(key: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", str(key or "").lower())


class _EpubBuilder:
    def __init__(self, ws: Workspace, lang: str | None = None, include_notes: bool = True):
        self.ws = ws
        self.include_notes = bool(include_notes)
        self.paper = ws.load("paper") or {}
        self.item = ws.load("item") or {}
        self.discussion = (ws.load("discussion") or {}) if self.include_notes else {}
        if self.include_notes:
            self.edits, self.notes, self.paper_note_body = _load_annotations(ws)
        else:
            edits_only, _, _ = _load_annotations(ws)
            self.edits = edits_only
            self.notes = []
            self.paper_note_body = ""
        self.meta = {**(self.paper.get("meta") or {}), **(self.item.get("meta_override") or {})}
        self.blocks: list[dict] = [b for b in (self.paper.get("blocks") or []) if isinstance(b, dict)]
        self.references: list[dict] = [r for r in (self.paper.get("references") or []) if isinstance(r, dict)]
        self.book_lang = lang or _detect_lang(self.meta, self.blocks)

        self.assets: dict[str | tuple[str, bool], _Asset] = {}
        self.equations: dict[tuple[str, bool], str] = {}
        self._asset_seq = 0

        self.chapter_footnotes: dict[str, list[str]] = {}
        self._fn_seq = 0

        self.block_file: dict[str, str] = {}
        self.xindex: dict[str, dict[str, str]] = {k: {} for k in ("eq", "tab", "fig", "sec", "alg", "lst")}
        self.ref_index: dict[str, str] = {}
        self.ref_file: str = "ch-00.xhtml"

        self.notes_by_anchor: dict[str, list[dict]] = {}
        self.disc_by_anchor: dict[str, list[dict]] = {}
        if self.include_notes:
            self._index_notes_and_discussions()

    def _index_notes_and_discussions(self) -> None:
        for n in self.notes:
            anchor = str(n.get("anchor") or "").strip()
            if not anchor and n.get("key"):
                anchor = str(n["key"]).split("#", 1)[0]
            self.notes_by_anchor.setdefault(anchor or "head", []).append(n)
        for d in (self.discussion.get("entries") or []):
            if not isinstance(d, dict):
                continue
            anchor = str(d.get("anchor") or "").strip() or "head"
            self.disc_by_anchor.setdefault(anchor, []).append(d)

    def _register_image(self, rel: str) -> _Asset | None:
        if not rel:
            return None
        if rel in self.assets:
            return self.assets[rel]
        root = self.ws.root.resolve()
        src = (self.ws.root / rel).resolve()
        try:
            src.relative_to(root)
        except ValueError:
            return None
        if not src.is_file():
            return None
        self._asset_seq += 1
        ext = src.suffix.lower() or ".webp"
        if not re.fullmatch(r"\.[a-z0-9]{1,8}", ext):
            ext = ".bin"
        mime = mimetypes.guess_type(src.name)[0] or {
            ".webp": "image/webp",
            ".png": "image/png",
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".gif": "image/gif",
            ".svg": "image/svg+xml",
        }.get(ext, "application/octet-stream")
        asset = _Asset(
            rel=rel,
            href=f"images/img-{self._asset_seq:03d}{ext}",
            media_type=mime,
            manifest_id=f"img-{self._asset_seq:03d}",
            data=src.read_bytes(),
        )
        self.assets[rel] = asset
        return asset

    def _text_for(self, key: str, default_zh: str = "", default_en: str = "") -> tuple[str, bool]:
        """返回 (展示譯文或原文, 是否僅有原文)。"""
        edit = self.edits.get(key)
        if isinstance(edit, dict) and edit.get("zh") is not None:
            return str(edit["zh"]), False
        if default_zh:
            return str(default_zh), False
        return str(default_en or ""), bool(default_en)

    def _has_translated_figure(self, b: dict) -> bool:
        t = b.get("translated_image")
        if not isinstance(t, dict) or not t.get("src"):
            return False
        if t.get("source") and b.get("src") and t.get("source") != b.get("src"):
            return False
        return (self.ws.root / str(t["src"])).is_file()

    def _resolve_href(self, link: str, current_file: str) -> str | None:
        if link.startswith("#cite:"):
            key = link[6:]
            ref_id = self.ref_index.get(key) or self.ref_index.get(_normalize_cite_key(key))
            if not ref_id:
                return None
            frag = f"#ref-{_safe_xml_id(ref_id, 'r')}"
            return frag if self.ref_file == current_file else f"{self.ref_file}{frag}"
        m = _INTERNAL_LINK_RE.match(link)
        if m:
            kind, num = m.group(1), m.group(2)
            bid = self.xindex.get(kind, {}).get(num)
            if not bid:
                return None
            target_file = self.block_file.get(bid, current_file)
            frag = f"#b-{_safe_xml_id(bid, 'b')}"
            return frag if target_file == current_file else f"{target_file}{frag}"
        return None

    def _math(self, tex: str, display: bool = False) -> str:
        tex = _strip_ctrl(tex).strip()
        key = (tex, display)
        if key not in self.equations:
            result = render_equation(tex, display)
            if result is None:
                html = f'<code class="math-tex">{_esc(tex)}</code>'
            else:
                data, style = result
                ident = f"eq-{len(self.equations) + 1}"
                href = f"math/{ident}.svg"
                self.assets[key] = _Asset(href, href, "image/svg+xml", ident, data)
                html = f'<img class="equation" src="{href}" alt="{_esc(tex)}" style="{style}"/>'
            self.equations[key] = html
        return self.equations[key]

    def _inline_md(self, text: str, current_file: str) -> str:
        raw = _strip_ctrl(str(text or ""))
        if not raw:
            return ""
        prefix = "\uE000"
        while prefix in raw:
            prefix += "\uE000"
        saved: list[str] = []
        formulas: dict[str, str] = {}

        def _stash_math(html_snippet: str, tex: str) -> str:
            token = _stash(html_snippet)
            formulas[token] = tex.strip()
            return token

        def _expand(part: str) -> str:
            """Put back the formula next to a star, so 0.25 in $0.25$*** counts as a number."""
            token = re.escape(prefix) + r"\d+\uE001"
            return re.sub(f"{token}$|^{token}", lambda m: formulas.get(m.group(0), m.group(0)), part)

        def _stash(html_snippet: str) -> str:
            idx = len(saved)
            saved.append(html_snippet)
            return f"{prefix}{idx}\uE001"

        def _replace_token(m: re.Match[str]) -> str:
            if m.group(1):  # fenced code
                body = re.sub(r"^[\w+-]*\r?\n", "", m.group(2))
                return _stash(f"<pre><code>{_esc(body)}</code></pre>")
            if m.group(3):  # inline code
                return _stash(f"<code>{_esc(m.group(4))}</code>")
            if m.group(5) is not None or m.group(7) is not None:
                tex = m.group(5) or m.group(7) or ""
                return _stash_math(f'<span class="math-display">{self._math(tex, display=True)}</span>', tex)
            if m.group(6) is not None or m.group(8) is not None:
                tex = m.group(6) or m.group(8) or ""
                return _stash_math(self._math(tex), tex)
            if m.group(9) is not None:  # [label](url)
                label = re.sub(r"\\([\[\]\\])", r"\1", m.group(9))
                url = m.group(10)
                if url.startswith("#"):
                    href = self._resolve_href(url, current_file)
                    if href:
                        return _stash(f'<a href="{_esc(href)}">{_esc(label)}</a>')
                    return _stash(_esc(label))
                if re.match(r"^(https?://|mailto:)", url, re.I):
                    return _stash(f'<a href="{_esc(url)}">{_esc(label)}</a>')
                return _stash(_esc(m.group(0)))
            if m.group(11) is not None:  # [^n]
                return _stash(f'<sup class="fn-mark">[{_esc(m.group(11))}]</sup>')
            return _stash(_esc(m.group(0)))

        masked = _INLINE_TOKENS.sub(_replace_token, raw)
        masked = significance.mask(masked, lambda stars: _stash(f"<sup>{stars}</sup>"), _expand)
        escaped = _esc(masked)
        escaped = _BOLD_RE.sub(r"<strong>\1</strong>", escaped)
        escaped = _ITALIC_RE.sub(r"<em>\1</em>", escaped)
        escaped = escaped.replace("\\$", "$").replace("\\*", "*").replace("\\_", "_")
        escaped = escaped.replace("\r\n", "\n").replace("\r", "\n").replace("\n", "<br/>")

        token_re = re.compile(re.escape(prefix) + r"(\d+)\uE001")
        return token_re.sub(lambda m: saved[int(m.group(1))], escaped)

    def _block_md(self, text: str, current_file: str) -> str:
        """將多段 Markdown（論文筆記、AI 討論等）轉為嚴格合法的 XHTML 塊。"""
        raw = _strip_ctrl(str(text or "")).replace("\r\n", "\n").replace("\r", "\n")
        if not raw.strip():
            return ""
        lines = raw.split("\n")
        out: list[str] = []
        i, n = 0, len(lines)

        while i < n:
            line = lines[i]
            stripped = line.strip()
            if not stripped:
                i += 1
                continue

            # Fenced code block
            fence = re.match(r"^(`{3,})(.*)$", stripped)
            if fence:
                marker = fence.group(1)
                code_lines: list[str] = []
                i += 1
                while i < n and not lines[i].strip().startswith(marker):
                    code_lines.append(lines[i])
                    i += 1
                if i < n:
                    i += 1
                out.append(f"<pre><code>{_esc(chr(10).join(code_lines))}</code></pre>")
                continue

            # Display math block $$...$$
            if stripped.startswith("$$"):
                if stripped.endswith("$$") and len(stripped) > 4:
                    tex = stripped[2:-2].strip()
                    i += 1
                else:
                    math_lines = [stripped[2:]]
                    i += 1
                    while i < n and not lines[i].strip().endswith("$$"):
                        math_lines.append(lines[i])
                        i += 1
                    if i < n:
                        math_lines.append(lines[i].strip()[:-2])
                        i += 1
                    tex = "\n".join(math_lines).strip()
                out.append(f'<div class="math-block">{self._math(tex, display=True)}</div>')
                continue

            # Headings
            hm = re.match(r"^(#{1,4})\s+(.+)$", stripped)
            if hm:
                level = min(len(hm.group(1)) + 1, 4)
                out.append(f"<h{level}>{self._inline_md(hm.group(2).strip(), current_file)}</h{level}>")
                i += 1
                continue

            # Blockquote
            if stripped.startswith(">"):
                q_lines: list[str] = []
                while i < n and lines[i].strip().startswith(">"):
                    q_lines.append(re.sub(r"^\s*>\s?", "", lines[i]))
                    i += 1
                out.append(f"<blockquote><p>{self._inline_md(chr(10).join(q_lines), current_file)}</p></blockquote>")
                continue

            # Unordered list
            if re.match(r"^[-*+]\s+", stripped):
                items: list[str] = []
                while i < n and re.match(r"^\s*[-*+]\s+", lines[i]):
                    item_text = re.sub(r"^\s*[-*+]\s+", "", lines[i])
                    items.append(f"<li>{self._inline_md(item_text, current_file)}</li>")
                    i += 1
                out.append("<ul>" + "".join(items) + "</ul>")
                continue

            # Ordered list
            if re.match(r"^\d+\.\s+", stripped):
                items = []
                while i < n and re.match(r"^\s*\d+\.\s+", lines[i]):
                    item_text = re.sub(r"^\s*\d+\.\s+", "", lines[i])
                    items.append(f"<li>{self._inline_md(item_text, current_file)}</li>")
                    i += 1
                out.append("<ol>" + "".join(items) + "</ol>")
                continue

            # Regular paragraph
            para_lines = [line]
            i += 1
            while i < n:
                nxt = lines[i].strip()
                if not nxt or nxt.startswith(("```", "$$", ">", "#")) or re.match(r"^([-*+]|\d+\.)\s+", nxt):
                    break
                para_lines.append(lines[i])
                i += 1
            out.append(f"<p>{self._inline_md(chr(10).join(para_lines), current_file)}</p>")

        return "\n".join(out)

    @staticmethod
    def _note_label(kind: str) -> str:
        return {
            "question": tr("我的問題"),
            "highlight": tr("劃線"),
        }.get(kind, tr("我的筆記"))

    def _add_footnote(self, current_file: str, label: str, quote: str, body: str) -> tuple[str, int]:
        self._fn_seq += 1
        fn_num = self._fn_seq
        fn_id = f"fn-{fn_num}"
        parts = [
            f'<aside epub:type="footnote" id="{fn_id}" class="epub-footnote">',
            f'  <p class="fn-head"><strong>{_esc(label)}</strong></p>',
        ]
        if quote:
            parts.append(f'  <blockquote class="fn-quote">{self._inline_md(quote, current_file)}</blockquote>')
        if body:
            parts.append(f'  <div class="fn-body">{self._block_md(body, current_file)}</div>')
        parts.append("</aside>")
        self.chapter_footnotes.setdefault(current_file, []).append("\n".join(parts))
        return fn_id, fn_num

    def _apply_highlights(
        self,
        fragment: str,
        highlights: list[dict],
        current_file: str = "",
        emitted_fn_ids: set[str] | None = None,
    ) -> tuple[str, set[str]]:
        """在已生成的 XHTML 片段中安全插入 <mark class="hl hl-..."> 與 EPUB 3 彈出式腳註標記，保證嚴格 XML 合法。"""
        if not fragment or not highlights:
            return fragment, set()
        try:
            root = ET.fromstring(f'<root xmlns="{_XHTML_NS}" xmlns:epub="{_EPUB_NS}">{fragment}</root>')
        except ET.ParseError:
            return fragment, set()

        slots: list[tuple[ET.Element, bool, str]] = []

        def _walk(elem: ET.Element) -> None:
            if elem.text:
                slots.append((elem, False, elem.text))
            for child in list(elem):
                _walk(child)
                if child.tail:
                    slots.append((child, True, child.tail))

        _walk(root)
        if not slots:
            return fragment, set()

        full_text = "".join(s[2] for s in slots)
        ranges: list[tuple[int, int, str, str, str, int]] = []  # (start, end, color, nid, fn_id, fn_num)
        matched_ids: set[str] = set()

        for h in highlights:
            quote = _strip_ctrl(str(h.get("quote") or "")).strip()
            if not quote:
                continue
            color = str(h.get("color") or "yellow").lower()
            if color not in ("yellow", "green", "blue", "pink"):
                color = "yellow"
            nid = str(h.get("id") or "")
            kind = str(h.get("kind") or "note")
            body = str(h.get("body") or "").strip()
            pos = _find_quote(full_text, quote, str(h.get("prefix") or ""), str(h.get("suffix") or ""))
            if pos < 0:
                continue
            end = pos + len(quote)
            if any(not (end <= s or pos >= e) for s, e, *_ in ranges):
                continue
            fn_id, fn_num = "", 0
            if current_file and (body or kind == "question"):
                fn_id, fn_num = self._add_footnote(current_file, self._note_label(kind), quote, body)
                if nid and emitted_fn_ids is not None:
                    emitted_fn_ids.add(nid)
            ranges.append((pos, end, color, nid, fn_id, fn_num))
            if nid:
                matched_ids.add(nid)

        if not ranges:
            return fragment, matched_ids

        ranges.sort(key=lambda r: r[0])

        offset = 0
        parent_map = {child: parent for parent in root.iter() for child in parent}

        for elem, is_tail, text in slots:
            slot_start = offset
            slot_end = offset + len(text)
            offset = slot_end

            overlapping = [
                (
                    max(rs, slot_start) - slot_start,
                    min(re_, slot_end) - slot_start,
                    color,
                    fn_id if re_ <= slot_end else "",
                    fn_num if re_ <= slot_end else 0,
                )
                for rs, re_, color, _nid, fn_id, fn_num in ranges
                if re_ > slot_start and rs < slot_end
            ]
            if not overlapping:
                continue

            pieces: list[tuple[str | None, str, str, int]] = []
            cursor = 0
            for s_idx, e_idx, color, fn_id, fn_num in overlapping:
                if s_idx > cursor:
                    pieces.append((None, text[cursor:s_idx], "", 0))
                pieces.append((color, text[s_idx:e_idx], fn_id, fn_num))
                cursor = e_idx
            if cursor < len(text):
                pieces.append((None, text[cursor:], "", 0))

            if not is_tail:
                target_container = elem
                first_plain = pieces[0][1] if pieces[0][0] is None else ""
                elem.text = first_plain
                insert_idx = 0
            else:
                parent = parent_map.get(elem)
                if parent is None:
                    continue
                target_container = parent
                idx = list(parent).index(elem)
                first_plain = pieces[0][1] if pieces[0][0] is None else ""
                elem.tail = first_plain
                insert_idx = idx + 1

            start_piece = 1 if pieces[0][0] is None else 0
            last_node: ET.Element | None = None
            for color, seg, fn_id, fn_num in pieces[start_piece:]:
                if color is None:
                    if last_node is not None:
                        last_node.tail = (last_node.tail or "") + seg
                else:
                    mark = ET.Element(f"{{{_XHTML_NS}}}mark", {"class": f"hl hl-{color}"})
                    mark.text = seg
                    target_container.insert(insert_idx, mark)
                    insert_idx += 1
                    last_node = mark
                    if fn_id:
                        sup = ET.Element(f"{{{_XHTML_NS}}}sup", {"class": "fn-ref"})
                        ref = ET.SubElement(
                            sup,
                            f"{{{_XHTML_NS}}}a",
                            {
                                f"{{{_EPUB_NS}}}type": "noteref",
                                "href": f"#{fn_id}",
                                "class": "hl-noteref",
                            },
                        )
                        ref.text = f"[{fn_num}]"
                        target_container.insert(insert_idx, sup)
                        insert_idx += 1
                        last_node = sup

        ET.register_namespace("", _XHTML_NS)
        ET.register_namespace("epub", _EPUB_NS)
        serialized = ET.tostring(root, encoding="unicode", method="xml")
        inner = re.sub(r"^<root\b[^>]*>", "", serialized)
        inner = re.sub(r"</root>$", "", inner)
        inner = inner.replace(f' xmlns:epub="{_EPUB_NS}"', "")
        return inner, matched_ids

    def _highlights_for(self, key: str, side: str) -> list[dict]:
        anchor = key.split("#", 1)[0]
        result: list[dict] = []
        for n in self.notes_by_anchor.get(anchor, []):
            n_key = str(n.get("key") or n.get("anchor") or "")
            if n_key != key:
                continue
            n_side = "en" if n.get("side") == "en" else "zh"
            if n_side != side:
                continue
            if str(n.get("quote") or "").strip():
                result.append(n)
        return result

    def _render_notes_aside(
        self,
        anchor: str,
        current_file: str,
        matched_hl_ids: set[str],
        emitted_fn_ids: set[str] | None = None,
    ) -> str:
        parts: list[str] = []
        ai_entries = self.disc_by_anchor.get(anchor, [])
        for d in ai_entries:
            title = str(d.get("title") or "").strip()
            q = str(d.get("q") or "").strip()
            quote = str(d.get("quote") or "").strip()
            body = str(d.get("body") or "").strip()
            if not (title or q or body):
                continue
            label = tr("AI 回答") if d.get("kind") == "reply" else tr("AI 批註")
            if title:
                label = label + ": " + _strip_ctrl(title)
            inner_parts: list[str] = []
            if quote:
                inner_parts.append(f'<div class="note-quote">{self._inline_md(quote, current_file)}</div>')
            if q:
                inner_parts.append(f'<div class="note-q">{self._inline_md(q, current_file)}</div>')
            if body:
                inner_parts.append(f'<div class="note-body">{self._block_md(body, current_file)}</div>')
            parts.append(
                '<details class="ai-fold">\n'
                f'  <summary class="ai-fold-summary">{_esc(label)}</summary>\n'
                f'  <div class="ai-fold-body">{"".join(inner_parts)}</div>\n'
                "</details>"
            )

        return "\n".join(parts)

    def _bilingual_html(
        self,
        key: str,
        zh_raw: str,
        en_raw: str,
        current_file: str,
        matched_ids: set[str],
        *,
        wrap_p: bool = False,
        emitted_fn_ids: set[str] | None = None,
    ) -> str:
        zh_text, is_en_only = self._text_for(key, zh_raw, en_raw)
        if is_en_only:
            rendered = self._inline_md(zh_text, current_file)
            rendered, m_en = self._apply_highlights(
                rendered,
                self._highlights_for(key, "en") + self._highlights_for(key, "zh"),
                current_file,
                emitted_fn_ids,
            )
            matched_ids.update(m_en)
            tag = "p" if wrap_p else "div"
            return f'<{tag} class="en-only" xml:lang="en">{rendered}</{tag}>'

        parts: list[str] = []
        if zh_text:
            zh_html = self._inline_md(zh_text, current_file)
            zh_html, m_zh = self._apply_highlights(zh_html, self._highlights_for(key, "zh"), current_file, emitted_fn_ids)
            matched_ids.update(m_zh)
            tag = "p" if wrap_p else "div"
            parts.append(f'<{tag} class="zh">{zh_html}</{tag}>')
        if en_raw and en_raw.strip() and en_raw.strip() != zh_text.strip():
            en_html = self._inline_md(en_raw, current_file)
            en_html, m_en = self._apply_highlights(en_html, self._highlights_for(key, "en"), current_file, emitted_fn_ids)
            matched_ids.update(m_en)
            tag = "p" if wrap_p else "div"
            parts.append(f'<{tag} class="en" xml:lang="en">{en_html}</{tag}>')
        if len(parts) == 2:
            total_chars = len(zh_text) + len(en_raw.strip())
            pair_cls = "bilingual-pair keep-together" if total_chars <= 480 else "bilingual-pair"
            return f'<div class="{pair_cls}">\n' + "\n".join(parts) + "\n</div>"
        return "\n".join(parts)

    def _render_table(self, b: dict, current_file: str, matched_ids: set[str]) -> str:
        def _norm_rows(val) -> list[list]:
            if not isinstance(val, list) or not val:
                return []
            if all(not isinstance(r, list) for r in val):
                return [val]
            return [r if isinstance(r, list) else [r] for r in val]

        head = _norm_rows(b.get("head"))
        rows = _norm_rows(b.get("rows"))
        notes: list[str] = []
        end = len(rows)
        if any(len(r) > 1 for r in head) or any(len(r) > 1 for r in rows):
            while end > 0:
                row = rows[end - 1]
                first = str(row[0] if row else "").strip()
                if not _TABLE_NOTE_RE.match(first) or any(str(c or "").strip() for c in row[1:]):
                    break
                notes.insert(0, first)
                end -= 1
        rows = rows[:end]

        aligns = str(b.get("align") or "")
        align_map = {"l": "left", "r": "right", "c": "center"}

        def _cell_style(col_idx: int) -> str:
            if col_idx < len(aligns) and aligns[col_idx] in align_map:
                return f' style="text-align:{align_map[aligns[col_idx]]}"'
            return ""

        def _render_cell(val, col_idx: int) -> str:
            s = str(val if val is not None else "")
            if col_idx == 0 and re.match(r"^ {2,}\S", s):
                s = re.sub(r"^ +", lambda m: "\u00a0" * len(m.group(0)), s)
            rendered = self._inline_md(s, current_file)
            rendered = re.sub(r"<br/>(\([^<]*\))", r'<br/><span class="sub">\1</span>', rendered)
            return rendered

        thead_html = ""
        if head:
            tr_list = [
                "<tr>" + "".join(f"<th{_cell_style(ci)}>{_render_cell(c, ci)}</th>" for ci, c in enumerate(r)) + "</tr>"
                for r in head
            ]
            thead_html = "<thead>" + "".join(tr_list) + "</thead>"
        tbody_html = ""
        if rows:
            tr_list = [
                "<tr>" + "".join(f"<td{_cell_style(ci)}>{_render_cell(c, ci)}</td>" for ci, c in enumerate(r)) + "</tr>"
                for r in rows
            ]
            tbody_html = "<tbody>" + "".join(tr_list) + "</tbody>"

        table_html = f'<table class="data-table">{thead_html}{tbody_html}</table>'
        cap_key = f"{b.get('id', '')}#caption"
        cap_inner = self._bilingual_html(cap_key, str(b.get("caption_zh") or ""), str(b.get("caption_en") or ""), current_file, matched_ids)
        cap_html = f'<div class="table-caption">{cap_inner}</div>' if cap_inner else ""
        notes_html = "".join(f'<div class="table-note">{self._inline_md(note, current_file)}</div>' for note in notes)
        if b.get("caption_pos") == "above":
            return cap_html + table_html + notes_html
        return table_html + cap_html + notes_html

    def _render_figure(self, b: dict, current_file: str, matched_ids: set[str]) -> str:
        bid = str(b.get("id") or "")
        media_parts: list[str] = []
        has_tr = self._has_translated_figure(b)
        if has_tr:
            tr_asset = self._register_image(str(b["translated_image"]["src"]))
            if tr_asset:
                tr_alt = _esc(tr("譯圖"))
                media_parts.append(f'<div class="figure-img"><img src="{_esc(tr_asset.href)}" alt="{tr_alt}"/></div>')
        orig_asset = self._register_image(str(b.get("src") or ""))
        if orig_asset:
            alt = _plain_text(b.get("caption_zh") or b.get("caption_en") or f"Figure {b.get('num') or ''}")
            media_parts.append(f'<div class="figure-img"><img src="{_esc(orig_asset.href)}" alt="{_esc(alt)}"/></div>')
        if not media_parts:
            page_n = b.get("page") or "?"
            missing_lbl = _esc(tr("圖見原文第 {n} 頁", n=page_n))
            media_parts.append(f'<div class="figure-missing">{missing_lbl}</div>')

        img_text_html = ""
        if not has_tr and (b.get("image_zh") or b.get("image_en")):
            img_inner = self._bilingual_html(f"{bid}#image", str(b.get("image_zh") or ""), str(b.get("image_en") or ""), current_file, matched_ids)
            if img_inner:
                img_lbl = _esc(tr("圖內文字"))
                img_text_html = f'<div class="figure-text"><strong>{img_lbl}</strong>{img_inner}</div>'

        cap_inner = self._bilingual_html(f"{bid}#caption", str(b.get("caption_zh") or ""), str(b.get("caption_en") or ""), current_file, matched_ids)
        cap_html = f"<figcaption>{cap_inner}</figcaption>" if cap_inner else ""
        return "<figure>" + "\n".join(media_parts) + img_text_html + cap_html + "</figure>"

    def _render_references(self, b: dict, current_file: str) -> str:
        zh = str(b.get("zh") or "").strip()
        en = str(b.get("en") or "").strip()
        if not zh and en:
            heading = f'<h2 xml:lang="en">{_esc(en)}</h2>'
        else:
            ref_lbl = _esc(zh or tr("參考文獻"))
            ref_sub = f'<span class="en-title" xml:lang="en">{_esc(en or "References")}</span>' if en or not zh else ""
            heading = f"<h2>{ref_lbl}{ref_sub}</h2>"
        items: list[str] = []
        for r in self.references:
            rid = _safe_xml_id(str(r.get("id") or ""), "r")
            label = str(r.get("cite_key") or r.get("id") or "")
            show_label = bool(label) and (label.isdigit() or (len(label) <= 10 and "+" in label))
            text = _esc(r.get("text") or "")
            text = _URL_RE.sub(r'<a href="\1">\1</a>', text)
            cls = "" if show_label else ' class="plain"'
            lbl = f'<span class="ref-label">[{_esc(label)}]</span>' if show_label else ""
            items.append(f'<li id="ref-{rid}"{cls}>{lbl}{text}</li>')
        return heading + '<ol class="refs">' + "".join(items) + "</ol>"

    def _render_block(self, b: dict, current_file: str) -> str:
        btype = str(b.get("type") or "para")
        bid = str(b.get("id") or "")
        xml_id = f"b-{_safe_xml_id(bid, 'b')}" if bid else ""
        id_attr = f' id="{xml_id}"' if xml_id else ""
        classes = ["blk", f"blk-{_safe_xml_id(btype, 'blk')}"]
        role = str(b.get("role") or "")
        if role == "abstract":
            classes.append("blk-abstract")
        elif role == "footnote":
            classes.append("blk-footnote")

        matched_ids: set[str] = set()
        emitted_fn_ids: set[str] = set()
        inner = ""

        if btype == "heading":
            level = 2 if int(b.get("level") or 1) <= 1 else 3
            zh_text, is_en_only = self._text_for(bid, str(b.get("zh") or ""), str(b.get("en") or ""))
            zh_text = headings.title(b.get("num"), zh_text)
            num_html = f'<span class="sec-num">{_esc(b["num"])}</span>' if b.get("num") else ""
            zh_inner = self._inline_md(zh_text, current_file)
            en_raw = headings.title(b.get("num"), b.get("en"))
            has_en_sub = bool(not is_en_only and en_raw and en_raw != zh_text.strip())
            zh_html = f'<span class="zh-title">{zh_inner}</span>' if has_en_sub else zh_inner
            en_sub = f'<span class="en-title" xml:lang="en">{self._inline_md(en_raw, current_file)}</span>' if has_en_sub else ""
            lang_attr = ' xml:lang="en"' if is_en_only else ""
            inner = f"<h{level}{lang_attr}>{num_html}{zh_html}{en_sub}</h{level}>"

        elif btype == "para":
            fn_prefix = f'<sup class="fn-mark">{_esc(b["num"])}</sup> ' if role == "footnote" and b.get("num") else ""
            if role in ("listing", "algorithm") and not ("```" in str(b.get("zh") or "") or "```" in str(b.get("en") or "")):
                zh_text, is_en_only = self._text_for(bid, str(b.get("zh") or ""), str(b.get("en") or ""))
                en_raw = str(b.get("en") or "")
                has_en_code = bool(not is_en_only and en_raw and en_raw.strip() != zh_text.strip())
                parts = []
                if zh_text:
                    zh_cls = ' class="zh"' if has_en_code else ""
                    parts.append(f"<pre{zh_cls}><code>{_esc(zh_text)}</code></pre>")
                if has_en_code:
                    parts.append(f'<pre class="en" xml:lang="en"><code>{_esc(en_raw)}</code></pre>')
                inner = f'<div class="bilingual-pair">\n' + "\n".join(parts) + "\n</div>" if len(parts) == 2 else "\n".join(parts)
            else:
                body = self._bilingual_html(
                    bid,
                    str(b.get("zh") or ""),
                    str(b.get("en") or ""),
                    current_file,
                    matched_ids,
                    wrap_p=True,
                    emitted_fn_ids=emitted_fn_ids,
                )
                if fn_prefix and body:
                    body = re.sub(r"^(<p\b[^>]*>)", rf"\1{fn_prefix}", body, count=1)
                inner = body

        elif btype == "list":
            tag = "ol" if b.get("ordered") else "ul"
            items = b.get("items") if isinstance(b.get("items"), list) else []
            li_parts: list[str] = []
            for idx, it in enumerate(items):
                if isinstance(it, dict):
                    li_inner = self._bilingual_html(
                        f"{bid}#{idx}",
                        str(it.get("zh") or ""),
                        str(it.get("en") or ""),
                        current_file,
                        matched_ids,
                        emitted_fn_ids=emitted_fn_ids,
                    )
                else:
                    li_inner = self._bilingual_html(
                        f"{bid}#{idx}",
                        str(it or ""),
                        "",
                        current_file,
                        matched_ids,
                        emitted_fn_ids=emitted_fn_ids,
                    )
                li_parts.append(f"<li>{li_inner}</li>")
            inner = f"<{tag}>" + "".join(li_parts) + f"</{tag}>"

        elif btype == "math":
            tex = str(b.get("tex") or "").strip()
            tag_html = f'<span class="math-tag">({_esc(b["tag"])})</span>' if b.get("tag") else ""
            inner = f'<div class="math-block">{tag_html}{self._math(tex, display=True)}</div>'

        elif btype == "code":
            code_text = str(b.get("code") or b.get("en") or b.get("zh") or "")
            inner = f"<pre><code>{_esc(code_text)}</code></pre>"

        elif btype == "table":
            inner = self._render_table(b, current_file, matched_ids)

        elif btype == "figure":
            inner = self._render_figure(b, current_file, matched_ids)

        elif btype == "note":
            if not self.include_notes:
                return ""
            note_lbl = _esc(tr("閱讀批註（非原文）"))
            inner = f'<div class="inline-note"><strong>{note_lbl}</strong>{self._block_md(str(b.get("zh") or ""), current_file)}</div>'

        elif btype == "references":
            inner = self._render_references(b, current_file)

        else:
            inner = self._bilingual_html(
                bid,
                str(b.get("zh") or ""),
                str(b.get("en") or ""),
                current_file,
                matched_ids,
                wrap_p=True,
                emitted_fn_ids=emitted_fn_ids,
            )

        notes_aside = self._render_notes_aside(bid, current_file, matched_ids, emitted_fn_ids) if (bid and self.include_notes) else ""
        return f'<section class="{" ".join(classes)}"{id_attr}>\n{inner}\n{notes_aside}\n</section>'

    def _render_header(self, current_file: str) -> str:
        m = self.meta
        title_zh = str(m.get("title_zh") or "").strip()
        title_en = str(m.get("title_en") or "").strip()
        main_title = title_zh or title_en or tr("論文")
        kicker_parts = [str(m.get(k) or "").strip() for k in ("arxiv", "venue", "date") if m.get(k)]
        by_parts = [str(m.get(k) or "").strip() for k in ("authors", "affiliation") if m.get(k)]

        has_en_title = bool(title_zh and title_en and title_zh != title_en)
        main_title_html = self._inline_md(main_title, current_file)
        if has_en_title:
            main_title_html = f'<span class="title-zh">{main_title_html}</span>'

        parts = ['<header class="paper-head" id="b-head">']
        if kicker_parts:
            parts.append(f'<div class="kicker">{_esc(" · ".join(kicker_parts))}</div>')
        parts.append(f"<h1>{main_title_html}</h1>")
        if has_en_title:
            parts.append(f'<p class="title-en" xml:lang="en">{self._inline_md(title_en, current_file)}</p>')
        if by_parts:
            parts.append(f'<p class="byline">{_esc(" · ".join(by_parts))}</p>')
        parts.append("</header>")

        if self.include_notes:
            head_notes = self._render_notes_aside("head", current_file, set())
            if head_notes:
                parts.append(head_notes)
        return "\n".join(parts)

    def _plan_chapters(self) -> tuple[list[tuple[_Chapter, list[dict]]], list[_TocEntry]]:
        """把 blocks 按一級標題拆分為章節，同時建立跨章節連結索引與目錄樹。"""
        blocks = list(self.blocks)
        if self.references and not any(b.get("type") == "references" for b in blocks):
            blocks.append({"id": "__references", "type": "references", "level": 1, "zh": tr("參考文獻"), "en": "References"})

        title_main = _plain_text(self.meta.get("title_zh") or self.meta.get("title_en") or tr("論文"))
        planned: list[tuple[_Chapter, list[dict]]] = []
        current_chap = _Chapter(filename="ch-00.xhtml", manifest_id="ch-00", title=title_main)
        current_blocks: list[dict] = []
        planned.append((current_chap, current_blocks))
        chap_idx = 0

        toc: list[_TocEntry] = [_TocEntry(title=title_main, href="ch-00.xhtml#b-head", level=1)]

        for r in self.references:
            rid = str(r.get("id") or "")
            if not rid:
                continue
            self.ref_index[rid] = rid
            self.ref_index[_normalize_cite_key(rid)] = rid
            if r.get("cite_key"):
                ck = str(r["cite_key"])
                self.ref_index[ck] = rid
                self.ref_index[_normalize_cite_key(ck)] = rid

        for b in blocks:
            btype = str(b.get("type") or "para")
            bid = str(b.get("id") or "")
            is_chapter_break = (
                (btype == "heading" and int(b.get("level") or 1) <= 1)
                or btype == "references"
            )
            if is_chapter_break and (current_blocks or chap_idx > 0):
                chap_idx += 1
                if btype == "references":
                    chap_title = _plain_text(b.get("zh") or b.get("en") or tr("參考文獻"))
                else:
                    ht, _ = self._text_for(bid, str(b.get("zh") or ""), str(b.get("en") or ""))
                    num = f"{b['num']} " if b.get("num") else ""
                    chap_title = _plain_text(num + headings.title(b.get("num"), ht)) or title_main
                current_chap = _Chapter(filename=f"ch-{chap_idx:02d}.xhtml", manifest_id=f"ch-{chap_idx:02d}", title=chap_title)
                current_blocks = []
                planned.append((current_chap, current_blocks))

            current_blocks.append(b)
            if bid:
                self.block_file[bid] = current_chap.filename
            if btype == "references":
                self.ref_file = current_chap.filename

            # 索引跨引用目標
            if btype == "math" and b.get("tag") and bid:
                self.xindex["eq"][str(b["tag"])] = bid
            elif btype == "table" and b.get("num") and bid:
                self.xindex["tab"][str(b["num"])] = bid
            elif btype == "figure" and b.get("num") and bid:
                self.xindex["fig"][str(b["num"])] = bid
            elif btype == "para" and b.get("num") and b.get("role") in ("listing", "algorithm") and bid:
                self.xindex["lst" if b["role"] == "listing" else "alg"][str(b["num"])] = bid
            elif btype in ("heading", "references") and bid:
                if b.get("num"):
                    self.xindex["sec"][str(b["num"])] = bid
                lvl = 1 if (btype == "references" or int(b.get("level") or 1) <= 1) else 2
                if btype == "references":
                    label = _plain_text(b.get("zh") or b.get("en") or tr("參考文獻"))
                else:
                    ht, _ = self._text_for(bid, str(b.get("zh") or ""), str(b.get("en") or ""))
                    num = f"{b['num']} " if b.get("num") else ""
                    label = _plain_text(num + headings.title(b.get("num"), ht)) or bid
                entry = _TocEntry(title=label, href=f"{current_chap.filename}#b-{_safe_xml_id(bid, 'b')}", level=lvl)
                if lvl == 1 or not toc:
                    toc.append(entry)
                else:
                    toc[-1].children.append(entry)

        return planned, toc

    def _wrap_xhtml(self, title: str, body_html: str, body_class: str = "", include_mso_script: bool = False) -> bytes:
        cls_attr = f' class="{_esc(body_class)}"' if body_class else ""
        script_tag = '  <script type="text/javascript" src="mso.js"></script>\n' if include_mso_script else ""
        doc = (
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            '<!DOCTYPE html>\n'
            f'<html xmlns="{_XHTML_NS}" xmlns:epub="{_EPUB_NS}" xml:lang="{_esc(self.book_lang)}" lang="{_esc(self.book_lang)}">\n'
            "<head>\n"
            '  <meta charset="UTF-8"/>\n'
            f"  <title>{_esc(title)}</title>\n"
            '  <link rel="stylesheet" type="text/css" href="style.css"/>\n'
            "</head>\n"
            f"<body{cls_attr}>\n"
            f"{body_html}\n"
            f"{script_tag}"
            "</body>\n"
            "</html>\n"
        )
        return doc.encode("utf-8")

    def _find_cover_font(self, bold: bool = False) -> str | None:
        if bold:
            candidates = [
                r"C:\Windows\Fonts\msjhbd.ttc",
                r"C:\Windows\Fonts\msjh.ttc",
                r"C:\Windows\Fonts\simhei.ttf",
                r"C:\Windows\Fonts\mingliu.ttc",
                r"C:\Windows\Fonts\arialbd.ttf",
                "/System/Library/Fonts/PingFang.ttc",
                "/System/Library/Fonts/STHeiti Medium.ttc",
                "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
                "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
                "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
            ]
        else:
            candidates = [
                r"C:\Windows\Fonts\msjh.ttc",
                r"C:\Windows\Fonts\mingliu.ttc",
                r"C:\Windows\Fonts\simsun.ttc",
                r"C:\Windows\Fonts\arial.ttf",
                "/System/Library/Fonts/PingFang.ttc",
                "/System/Library/Fonts/STHeiti Light.ttc",
                "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
                "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            ]
        for p in candidates:
            if os.path.exists(p):
                return p
        return None

    def _load_cover_font(self, size: int, bold: bool = False):
        from PIL import ImageFont

        font_path = self._find_cover_font(bold=bold)
        if font_path:
            try:
                return ImageFont.truetype(font_path, size=size)
            except OSError:
                pass
        try:
            return ImageFont.load_default(size=size)
        except TypeError:
            return ImageFont.load_default()

    @staticmethod
    def _wrap_cover_text(draw, text: str, font, max_width: int, max_lines: int) -> list[str]:
        clean = " ".join(_strip_ctrl(str(text or "")).split())
        if not clean:
            return []
        lines: list[str] = []
        current = ""
        # 按字元/空白組詞，兼顧中英文與長字串換行
        i = 0
        tokens: list[str] = []
        while i < len(clean):
            ch = clean[i]
            if ch.isspace():
                tokens.append(" ")
                i += 1
            elif ch.isascii() and ch.isalnum():
                j = i
                while j < len(clean) and clean[j].isascii() and (clean[j].isalnum() or clean[j] in "-_./:"):
                    j += 1
                tokens.append(clean[i:j])
                i = j
            else:
                tokens.append(ch)
                i += 1

        for tok in tokens:
            if not current and tok == " ":
                continue
            cand = current + tok
            if draw.textlength(cand, font=font) <= max_width:
                current = cand
                continue
            if current:
                lines.append(current.rstrip())
                if len(lines) >= max_lines:
                    last = lines[-1]
                    while last and draw.textlength(last + "…", font=font) > max_width:
                        last = last[:-1].rstrip()
                    lines[-1] = (last + "…") if last else "…"
                    return lines
                current = "" if tok == " " else tok
            else:
                # 單一過長英文 token 改為逐字切分
                buf = ""
                for c in tok:
                    if draw.textlength(buf + c, font=font) <= max_width:
                        buf += c
                    else:
                        if buf:
                            lines.append(buf)
                            if len(lines) >= max_lines:
                                last = lines[-1]
                                while last and draw.textlength(last + "…", font=font) > max_width:
                                    last = last[:-1].rstrip()
                                lines[-1] = (last + "…") if last else "…"
                                return lines
                        buf = c
                current = buf

        if current.strip() and len(lines) < max_lines:
            lines.append(current.rstrip())
        return lines

    def _render_cover_png(self, title: str, title_en: str, authors: str, venue: str, date_val: str) -> bytes:
        from PIL import Image, ImageDraw

        width, height = 1200, 1600
        cream = (250, 247, 242)
        img = Image.new("RGB", (width, height), cream)
        draw = ImageDraw.Draw(img)

        # 8 組低飽和出版級配色
        palettes = (
            (38, 65, 86),    # #264156
            (47, 84, 71),    # #2F5447
            (158, 110, 46),  # #9E6E2E
            (148, 72, 59),   # #94483B
            (45, 93, 99),    # #2D5D63
            (91, 68, 90),    # #5B445A
            (106, 82, 67),   # #6A5243
            (73, 84, 94),    # #49545E
        )

        tags = [str(t).strip() for t in (self.item.get("tags") or []) if str(t).strip()]
        color_key = tags[0] if tags else self.ws.id
        seed = sum((idx + 1) * b for idx, b in enumerate(color_key.encode("utf-8")))
        band_color = palettes[seed % len(palettes)]
        pill_color = tuple(min(255, int(c * 1.18 + 14)) for c in band_color)

        # 頂部留白頁眉 + PaperRead 標誌
        margin_x = 92
        max_w = width - margin_x * 2
        logo_path = Path(__file__).resolve().parent / "web" / "paperread-mark.png"
        has_logo = False
        if logo_path.is_file():
            try:
                resample = getattr(getattr(Image, "Resampling", Image), "LANCZOS", Image.LANCZOS)
                logo = Image.open(logo_path).convert("RGBA").resize((72, 72), resample)
                img.paste(logo, (margin_x, 58), logo)
                has_logo = True
            except Exception:  # noqa: BLE001
                has_logo = False

        brand_font = self._load_cover_font(34, bold=True)
        draw.text((margin_x + (88 if has_logo else 0), 74), "PaperRead", fill=(24, 24, 27), font=brand_font)

        # 中上滿版英文原文標題橫幅色塊
        banner_top, banner_bottom = 186, 570
        draw.rectangle((0, banner_top, width, banner_bottom), fill=band_color)

        banner_text = (title_en or title or "PaperRead Monograph").strip()
        if len(banner_text) <= 32:
            banner_size = 52
        elif len(banner_text) <= 68:
            banner_size = 44
        elif len(banner_text) <= 105:
            banner_size = 38
        else:
            banner_size = 34
        banner_font = self._load_cover_font(banner_size, bold=True)
        banner_lines = self._wrap_cover_text(draw, banner_text, banner_font, max_w, max_lines=4)
        top_pad = 78 if len(banner_lines) == 1 else (58 if len(banner_lines) == 2 else 44)
        by = banner_top + top_pad
        b_step = int(banner_size * 1.32)
        for ln in banner_lines:
            draw.text((margin_x, by), ln, fill=(255, 255, 255), font=banner_font)
            by += b_step

        year_m = re.search(r"(19|20)\d{2}", date_val or "")
        pill_text = f"PAPERREAD LIBRARY · {year_m.group(0)}" if year_m else "PAPERREAD LIBRARY"
        pill_font = self._load_cover_font(22, bold=True)
        pill_w = int(draw.textlength(pill_text, font=pill_font)) + 48
        pill_y = min(by + 24, banner_bottom - 80)
        draw.rounded_rectangle((margin_x, pill_y, margin_x + pill_w, pill_y + 52), radius=12, fill=pill_color)
        draw.text((margin_x + 24, pill_y + 13), pill_text, fill=(244, 244, 245), font=pill_font)

        # 下半部正文標題（譯文標題）
        if title and title.strip() != banner_text:
            title_size = 58 if len(title) <= 36 else (50 if len(title) <= 72 else 44)
            title_font = self._load_cover_font(title_size, bold=True)
            title_lines = self._wrap_cover_text(draw, title, title_font, max_w, max_lines=5)
            y = banner_bottom + 72
            line_step = int(title_size * 1.38)
            for ln in title_lines:
                if y + line_step > 1160:
                    break
                draw.text((margin_x, y), ln, fill=(24, 24, 27), font=title_font)
                y += line_step
        elif tags:
            tag_label = " / ".join(tags[:3])
            tag_font = self._load_cover_font(32, bold=False)
            draw.text((margin_x, banner_bottom + 72), tag_label, fill=(82, 82, 91), font=tag_font)

        # 底部兩道細分隔線：作者與出版資訊
        rule_color = (223, 219, 210)
        draw.line((margin_x, 1200, width - margin_x, 1200), fill=rule_color, width=2)

        if authors:
            author_font = self._load_cover_font(28, bold=False)
            author_lines = self._wrap_cover_text(draw, authors, author_font, max_w, max_lines=3)
            ay = 1230
            for ln in author_lines:
                if ay > 1365:
                    break
                draw.text((margin_x, ay), ln, fill=(63, 63, 70), font=author_font)
                ay += 40

        draw.line((margin_x, 1396, width - margin_x, 1396), fill=rule_color, width=2)

        footer_parts = [p for p in (venue, date_val) if p]
        if footer_parts:
            footer_font = self._load_cover_font(26, bold=False)
            footer_text = " · ".join(footer_parts)
            footer_lines = self._wrap_cover_text(draw, footer_text, footer_font, max_w, max_lines=1)
            if footer_lines:
                draw.text((margin_x, 1428), footer_lines[0], fill=(82, 82, 91), font=footer_font)

        edition_font = self._load_cover_font(22, bold=True)
        draw.text((margin_x, 1478), "PAPERREAD EPUB EDITION", fill=(113, 113, 122), font=edition_font)

        buf = io.BytesIO()
        img.save(buf, format="PNG", optimize=True)
        return buf.getvalue()

    def _render_cover_xhtml(self, title: str) -> bytes:
        body = (
            '<div class="cover-page">\n'
            f'  <img src="cover.png" alt="{_esc(title)}"/>\n'
            "</div>"
        )
        return self._wrap_xhtml(tr("封面"), body, body_class="cover-body")

    def _render_nav(self, toc: list[_TocEntry], has_cover: bool = True) -> bytes:
        def _render_list(entries: list[_TocEntry]) -> str:
            if not entries:
                return ""
            items = []
            for e in entries:
                sub = _render_list(e.children)
                items.append(f'<li><a href="{_esc(e.href)}">{_esc(e.title)}</a>{sub}</li>')
            return "<ol>" + "".join(items) + "</ol>"

        nav_title = tr("目錄")
        landmarks = ""
        if has_cover:
            first_href = toc[0].href if toc else "cover.xhtml"
            landmarks_title = tr("導覽地標")
            cover_label = tr("封面")
            body_label = tr("正文")
            landmarks = (
                '\n<nav epub:type="landmarks" hidden="">\n'
                f"  <h2>{_esc(landmarks_title)}</h2>\n"
                "  <ol>\n"
                f'    <li><a epub:type="cover" href="cover.xhtml">{_esc(cover_label)}</a></li>\n'
                f'    <li><a epub:type="bodymatter" href="{_esc(first_href)}">{_esc(body_label)}</a></li>\n'
                "  </ol>\n"
                "</nav>"
            )
        body = (
            f'<nav epub:type="toc" id="toc">\n'
            f"  <h1>{_esc(nav_title)}</h1>\n"
            f"  {_render_list(toc)}\n"
            "</nav>"
            f"{landmarks}"
        )
        return self._wrap_xhtml(nav_title, body)

    def _render_ncx(self, book_id: str, title: str, toc: list[_TocEntry]) -> bytes:
        play_order = [0]

        def _render_points(entries: list[_TocEntry]) -> str:
            parts = []
            for e in entries:
                play_order[0] += 1
                pid = f"navPoint-{play_order[0]}"
                children = _render_points(e.children)
                parts.append(
                    f'<navPoint id="{pid}" playOrder="{play_order[0]}">'
                    f"<navLabel><text>{_esc(e.title)}</text></navLabel>"
                    f'<content src="{_esc(e.href)}"/>'
                    f"{children}</navPoint>"
                )
            return "".join(parts)

        depth = 2 if any(e.children for e in toc) else 1
        ncx = (
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">\n'
            "  <head>\n"
            f'    <meta name="dtb:uid" content="{_esc(book_id)}"/>\n'
            f'    <meta name="dtb:depth" content="{depth}"/>\n'
            '    <meta name="dtb:totalPageCount" content="0"/>\n'
            '    <meta name="dtb:maxPageNumber" content="0"/>\n'
            "  </head>\n"
            f"  <docTitle><text>{_esc(title)}</text></docTitle>\n"
            f"  <navMap>{_render_points(toc)}</navMap>\n"
            "</ncx>\n"
        )
        return ncx.encode("utf-8")

    def _render_opf(self, book_id: str, title: str, chapters: list[_Chapter]) -> bytes:
        modified = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        meta_lines = [
            f'    <dc:identifier id="bookid">{_esc(book_id)}</dc:identifier>',
            f"    <dc:title>{_esc(title)}</dc:title>",
            f"    <dc:language>{_esc(self.book_lang)}</dc:language>",
            f'    <meta property="dcterms:modified">{modified}</meta>',
            '    <meta name="cover" content="cover-image"/>',
        ]
        authors = str(self.meta.get("authors") or "").strip()
        if authors:
            meta_lines.append(f"    <dc:creator>{_esc(authors)}</dc:creator>")
        date_val = str(self.meta.get("date") or self.meta.get("year") or "").strip()
        if date_val:
            meta_lines.append(f"    <dc:date>{_esc(date_val)}</dc:date>")
        venue = str(self.meta.get("venue") or self.meta.get("arxiv") or "").strip()
        if venue:
            meta_lines.append(f"    <dc:publisher>{_esc(venue)}</dc:publisher>")
        title_en = str(self.meta.get("title_en") or "").strip()
        if title_en and title_en != title:
            meta_lines.append(f"    <dc:description>{_esc(title_en)}</dc:description>")

        manifest_lines = [
            '    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
            '    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
            '    <item id="css" href="style.css" media-type="text/css"/>',
            '    <item id="mso-js" href="mso.js" media-type="application/javascript"/>',
            '    <item id="cover-image" href="cover.png" media-type="image/png" properties="cover-image"/>',
            '    <item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>',
        ]
        for ch in chapters:
            props = ' properties="scripted"' if ch.manifest_id.startswith("ch-") else ""
            manifest_lines.append(
                f'    <item id="{_esc(ch.manifest_id)}" href="{_esc(ch.filename)}" media-type="application/xhtml+xml"{props}/>'
            )
        for asset in self.assets.values():
            manifest_lines.append(
                f'    <item id="{_esc(asset.manifest_id)}" href="{_esc(asset.href)}" media-type="{_esc(asset.media_type)}"/>'
            )

        spine_lines = ['    <itemref idref="cover" linear="yes"/>'] + [
            f'    <itemref idref="{_esc(ch.manifest_id)}"/>' for ch in chapters
        ]

        cover_ref_title = tr("封面")
        opf = (
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">\n'
            '  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">\n'
            + "\n".join(meta_lines) + "\n"
            "  </metadata>\n"
            "  <manifest>\n"
            + "\n".join(manifest_lines) + "\n"
            "  </manifest>\n"
            '  <spine toc="ncx">\n'
            + "\n".join(spine_lines) + "\n"
            "  </spine>\n"
            "  <guide>\n"
            f'    <reference type="cover" title="{_esc(cover_ref_title)}" href="cover.xhtml"/>\n'
            "  </guide>\n"
            "</package>\n"
        )
        return opf.encode("utf-8")

    def _wrap_mso_chapter(self, inner_html: str) -> str:
        mode_aria = tr("閱讀模式")
        lbl_bi = tr("雙語")
        lbl_zh = tr("譯文")
        lbl_en = tr("原文")
        return (
            '<div class="lang-mso">\n'
            '  <input type="radio" name="lang-mode" id="mso-bi" class="mso-radio" value="bi" checked="checked" aria-hidden="true" tabindex="-1"/>\n'
            '  <input type="radio" name="lang-mode" id="mso-zh" class="mso-radio" value="zh" aria-hidden="true" tabindex="-1"/>\n'
            '  <input type="radio" name="lang-mode" id="mso-en" class="mso-radio" value="en" aria-hidden="true" tabindex="-1"/>\n'
            f'  <div class="mso-bar" role="group" aria-label="{_esc(mode_aria)}">\n'
            f'    <button type="button" class="mso-btn mso-btn-bi" data-mode="bi" aria-pressed="true">{_esc(lbl_bi)}</button>\n'
            f'    <button type="button" class="mso-btn mso-btn-zh" data-mode="zh" aria-pressed="false">{_esc(lbl_zh)}</button>\n'
            f'    <button type="button" class="mso-btn mso-btn-en" data-mode="en" aria-pressed="false">{_esc(lbl_en)}</button>\n'
            "  </div>\n"
            '  <div class="mso-content">\n'
            f"{inner_html}\n"
            "  </div>\n"
            "</div>"
        )

    def build(self, out: Path) -> Path:
        planned, toc = self._plan_chapters()
        chapters: list[_Chapter] = []

        for idx, (chap, chap_blocks) in enumerate(planned):
            if idx == 0:
                chap.body_parts.append(self._render_header(chap.filename))
            for b in chap_blocks:
                part = self._render_block(b, chap.filename)
                if part:
                    chap.body_parts.append(part)
            fn_list = self.chapter_footnotes.get(chap.filename)
            if fn_list:
                fn_section_title = tr("註記")
                chap.body_parts.append(
                    '<section class="epub-footnotes" epub:type="footnotes">\n'
                    f'  <h2 class="epub-footnotes-title">{_esc(fn_section_title)}</h2>\n'
                    + "\n".join(fn_list) + "\n"
                    "</section>"
                )
            chapters.append(chap)

        if self.paper_note_body:
            note_title = tr("論文筆記")
            note_chap = _Chapter(
                filename="paper-note.xhtml",
                manifest_id="paper-note",
                title=note_title,
                body_parts=[
                    f'<section class="paper-note-chapter" id="b-paper-note">\n'
                    f"<h2>{_esc(note_title)}</h2>\n"
                    f"{self._block_md(self.paper_note_body, 'paper-note.xhtml')}\n"
                    "</section>"
                ],
            )
            chapters.append(note_chap)
            toc.append(_TocEntry(title=note_title, href="paper-note.xhtml#b-paper-note", level=1))

        title = _plain_text(self.meta.get("title_zh") or self.meta.get("title_en") or tr("論文"))
        title_en = _plain_text(str(self.meta.get("title_en") or "").strip())
        authors = _plain_text(str(self.meta.get("authors") or "").strip())
        venue = _plain_text(str(self.meta.get("venue") or self.meta.get("arxiv") or "").strip())
        date_val = _plain_text(str(self.meta.get("date") or self.meta.get("year") or "").strip())
        cover_png = self._render_cover_png(title, title_en, authors, venue, date_val)
        book_id = f"urn:uuid:{uuid.uuid5(uuid.NAMESPACE_URL, f'easyread:{self.ws.id}')}"

        container_xml = (
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\n'
            "  <rootfiles>\n"
            '    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>\n'
            "  </rootfiles>\n"
            "</container>\n"
        ).encode("utf-8")

        out.parent.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(out, "w") as zf:
            # EPUB 3.0 規範要求 mimetype 必須是首個條目且不壓縮（ZIP_STORED）
            mi = zipfile.ZipInfo("mimetype")
            mi.compress_type = zipfile.ZIP_STORED
            zf.writestr(mi, b"application/epub+zip")

            zf.writestr("META-INF/container.xml", container_xml, compress_type=zipfile.ZIP_DEFLATED)
            zf.writestr("OEBPS/style.css", _STYLE_CSS.encode("utf-8"), compress_type=zipfile.ZIP_DEFLATED)
            zf.writestr("OEBPS/mso.js", _MSO_JS.encode("utf-8"), compress_type=zipfile.ZIP_DEFLATED)
            zf.writestr("OEBPS/cover.png", cover_png, compress_type=zipfile.ZIP_DEFLATED)
            zf.writestr("OEBPS/cover.xhtml", self._render_cover_xhtml(title), compress_type=zipfile.ZIP_DEFLATED)
            zf.writestr("OEBPS/nav.xhtml", self._render_nav(toc), compress_type=zipfile.ZIP_DEFLATED)
            zf.writestr("OEBPS/toc.ncx", self._render_ncx(book_id, title, toc), compress_type=zipfile.ZIP_DEFLATED)
            zf.writestr("OEBPS/content.opf", self._render_opf(book_id, title, chapters), compress_type=zipfile.ZIP_DEFLATED)

            for ch in chapters:
                is_content_chap = ch.manifest_id.startswith("ch-")
                body_content = self._wrap_mso_chapter("\n".join(ch.body_parts)) if is_content_chap else "\n".join(ch.body_parts)
                xhtml = self._wrap_xhtml(ch.title, body_content, include_mso_script=is_content_chap)
                zf.writestr(f"OEBPS/{ch.filename}", xhtml, compress_type=zipfile.ZIP_DEFLATED)

            for asset in self.assets.values():
                zf.writestr(f"OEBPS/{asset.href}", asset.data, compress_type=zipfile.ZIP_DEFLATED)

        return out


def _find_quote(haystack: str, quote: str, prefix: str = "", suffix: str = "") -> int:
    """在純文字中定位劃線 quote，必要時用 prefix / suffix 消歧。"""
    if not quote:
        return -1
    positions: list[int] = []
    start = 0
    while True:
        idx = haystack.find(quote, start)
        if idx < 0:
            break
        positions.append(idx)
        start = idx + 1
    if not positions:
        return -1
    if len(positions) == 1 or not (prefix or suffix):
        return positions[0]
    best_pos, best_score = positions[0], -1
    for pos in positions:
        score = 0
        if prefix and haystack[max(0, pos - len(prefix)):pos].endswith(prefix):
            score += len(prefix)
        if suffix and haystack[pos + len(quote):pos + len(quote) + len(suffix)].startswith(suffix):
            score += len(suffix)
        if score > best_score:
            best_pos, best_score = pos, score
    return best_pos


def build_epub(ws: Workspace, out: Path | None = None, lang: str | None = None, include_notes: bool = True) -> Path:
    """將工作區中的論文匯出為 EPUB 3.0 檔案並返回輸出路徑。"""
    builder = _EpubBuilder(ws, lang=lang, include_notes=include_notes)
    stem = re.sub(
        r'[\\/:*?"<>|]',
        "",
        str(builder.meta.get("short_zh") or builder.meta.get("title_zh") or builder.meta.get("title_en") or ws.id),
    ).strip() or ws.id
    target = out or (ws.root / f"{stem}.epub")
    return builder.build(target)
