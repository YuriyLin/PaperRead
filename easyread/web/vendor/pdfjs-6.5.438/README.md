### PDF.js 6.5.438

Offline reader assets from Mozilla's [pdfjs-dist](https://www.npmjs.com/package/pdfjs-dist/v/6.5.438) (Apache-2.0).
The browser loads only the resources needed by the document. Font, CMap, color profile and codec licenses are included alongside the assets.

To reproduce from `npm pack pdfjs-dist@6.5.438`, extract the archive and copy from `package/`:

- `build/pdf.min.mjs` and `build/pdf.worker.min.mjs`, renamed to `.js` for the server's JavaScript MIME mapping
- `LICENSE`, `cmaps/`, `standard_fonts/`, `iccs/`, and `wasm/` except QuickJS and its licenses (no PDF scripting)

Tarball integrity: `sha512-vg8Pw1x+AFKy4AMDvhuWl5cOYV8d698UoEANoFFhc79hqXDnZQqnOXoxw3HG907WHOg1JYOvLhP756boddFxpA==`

Only trailing whitespace in license files has been normalized.
