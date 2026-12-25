/* ⋯ menus built on <details class="rw-m-menu">: one open at a time, arrow keys, Esc, outside click.
   Shared by the matrix, report and candidate cards. */
(function (PR) {
  "use strict";
  let placedAt = 0;

  function closeAll(selector, except) {
    document.querySelectorAll?.(selector).forEach((menu) => { if (menu !== except) menu.open = false; });
  }

  // Column menus sit inside the scrolling table, which would clip them; pin those to the window instead.
  function place(menu) {
    const list = menu.matches?.(".rw-m-colmenu") && menu.querySelector(".menu-list");
    if (!list) return;
    const box = menu.querySelector("summary").getBoundingClientRect();
    list.classList.add("is-pinned");
    list.style.left = Math.max(8, Math.min(window.innerWidth - list.offsetWidth - 8, box.right - list.offsetWidth)) + "px";
    list.style.top = Math.max(8, Math.min(window.innerHeight - list.offsetHeight - 8, box.bottom + 6)) + "px";
    placedAt = Date.now();
  }

  function onKeydown(e) {
    const menu = e.target?.closest?.(".rw-m-menu");
    if (!menu || e.isComposing) return;
    const summary = menu.querySelector("summary");
    if (e.key === "Escape" && menu.open) {
      e.preventDefault();
      e.stopPropagation();
      menu.open = false;
      summary?.focus();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    if (!menu.open && (e.target !== summary || !e.key.startsWith("Arrow"))) return;
    e.preventDefault();
    menu.open = true;
    const items = [...menu.querySelectorAll(".menu-list button:not(:disabled), .menu-list a[href]")];
    if (!items.length) return;
    const at = items.indexOf(document.activeElement);
    let next = (at + (e.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
    if (e.key === "Home" || (at < 0 && e.key === "ArrowDown")) next = 0;
    else if (e.key === "End" || at < 0) next = items.length - 1;
    items[next].focus();
  }

  document.addEventListener("click", (e) => closeAll(".rw-m-menu[open]", e.target?.closest?.(".rw-m-menu")));
  document.addEventListener("keydown", onKeydown, true);
  document.addEventListener("toggle", (e) => { // does not bubble, so listen while it is captured
    if (!e.target?.matches?.(".rw-m-menu") || !e.target.open) return;
    closeAll(".rw-m-menu[open]", e.target);
    place(e.target);
  }, true);
  // A pinned menu does not travel with its column. Re-rendering restores the scroll offset, which also
  // fires "scroll"; that one must not close the menu.
  document.addEventListener("scroll", () => { if (Date.now() - placedAt > 150) closeAll(".rw-m-colmenu[open]"); }, { capture: true, passive: true });

  PR.detailMenus = { place };
})(window.PR = window.PR || {});
