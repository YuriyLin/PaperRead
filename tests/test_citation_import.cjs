const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {test} = require('node:test');
const source = fs.readFileSync('easyread/web/js/reader/citation-import.js', 'utf8');

function setup(importResult, choice = true) {
  const listeners={}, calls=[], buttons=[], classes=new Set();
  const nodes={
    '[data-ci-ref]':{value:'https://arxiv.org/abs/2301.12345',focus(){}},
    '[data-ci-status]':{textContent:'',after:b=>buttons.push(b)},
    '[data-ci-add]':{disabled:false}, '[data-ci-file]':{disabled:false,click(){}}, '[data-ci-pdf]':{value:''},
  };
  const dialog={innerHTML:'',className:'', classList:{add:x=>classes.add(x),remove:x=>classes.delete(x),contains:x=>classes.has(x)},
    addEventListener:(type,fn)=>{listeners[type]=fn}, querySelector:sel=>nodes[sel]};
  const document={body:{appendChild(){}},createElement:tag=>tag==='div'?dialog:{dataset:{}}};
  const PR={esc:s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;'),
    t:(s,v)=>v ? s.replace(/\{(\w+)\}/g,(m,k)=>v[k]) : s,
    api:(path, opts)=>{calls.push({path,opts}); return path.endsWith('/citations')
      ? Promise.resolve({references:[{id:'17',text:'A reference',source_url:'https://arxiv.org/abs/2301.12345',fingerprint:'abc123'}]})
      : importResult instanceof Error ? Promise.reject(importResult) : Promise.resolve(importResult)},
    canAsk:()=>true, confirm:async options=>{PR.confirmOptions=options;return choice},
    refreshCitations(){this.refreshed=true},toast(message, action){this.message=message;this.action=action},citationNav:{go:path=>{PR.opened=path}}};
  vm.runInNewContext(source,{window:{PR},document,encodeURIComponent});
  return {PR,dialog,nodes,calls,buttons,classes};
}

test('imports and links the chosen reference through one backend operation', async () => {
  const ui=setup({id:'paperB',new:true});
  await ui.PR.importCitation('paperA','17');
  assert.equal(ui.PR.confirmOptions.ok, '僅入庫');
  assert.equal(ui.PR.confirmOptions.alt, '入庫並翻譯');
  assert.equal(ui.calls[1].opts.body.translate, false);
  assert.equal(ui.dialog.innerHTML, '');
  assert.equal(ui.calls.length, 2);
  assert.equal(ui.calls[1].opts.body.ref, 'https://arxiv.org/abs/2301.12345');
  assert.equal(ui.calls[1].path,'/api/p/paperA/citation-import');
  assert.equal(ui.calls[1].opts.body.ref_id,'17');
  assert.equal(ui.calls[1].opts.body.fingerprint,'abc123');
  assert.match(ui.PR.message,/已加入文獻庫並關聯/);
  ui.PR.action.fn();
  assert.equal(ui.PR.opened, '/read/paperB');
  assert.ok(ui.PR.refreshed);
});

test('cancel leaves the library alone and the alternate action requests translation', async () => {
  const cancelled = setup({}, false);
  await cancelled.PR.importCitation('paperA','17');
  assert.equal(cancelled.calls.length, 1);
  const translate = setup({id:'target', new:true, translation:'queued'}, 'alt');
  await translate.PR.importCitation('paperA','17');
  assert.equal(translate.calls[1].opts.body.translate, true);
  assert.match(translate.PR.message, /翻譯任務/);
});

test('an import failure leaves the reference available for a PDF retry', async () => {
  const ui=setup(new Error('no accessible PDF'));
  await ui.PR.importCitation('paperA','17');
  assert.ok(ui.classes.has('open'));
  assert.equal(ui.nodes['[data-ci-ref]'].value, ui.calls[1].opts.body.ref);
  assert.match(ui.nodes['[data-ci-status]'].textContent,/no accessible PDF/);
  assert.equal(ui.nodes['[data-ci-file]'].disabled,false);
  assert.equal(ui.nodes['[data-ci-add]'].disabled,false);
});

test('a slow first selection cannot replace the newer reference', async () => {
  const ui = setup({});
  const pending = [];
  const imports = [];
  ui.PR.api = (path, opts) => {
    if (!opts) return new Promise(resolve => pending.push(resolve));
    imports.push(opts.body.citation_text);
    return Promise.resolve({id:'target', new:true});
  };
  const first = ui.PR.importCitation('paperA', '1');
  const second = ui.PR.importCitation('paperA', '2');
  pending[1]({references:[{id:'2', text:'second choice'}]});
  await second;
  pending[0]({references:[{id:'1', text:'stale choice'}]});
  await first;
  assert.deepEqual(imports, ['second choice']);
});

test('needs_choice renders candidate cards and picking a candidate imports it', async () => {
  const ui = setup({});
  const candBox = { innerHTML: '', hidden: true };
  let pickBtn = null;
  const listeners = {};
  const classes = new Set();
  const nodes = {
    '[data-ci-ref]': { value: '', focus() {} },
    '[data-ci-status]': { textContent: '', after() {} },
    '[data-ci-candidates]': candBox,
    '[data-ci-add]': { disabled: false },
    '[data-ci-file]': { disabled: false, click() {} },
    '[data-ci-pdf]': { value: '' },
  };
  let callCount = 0;
  const dialog = {
    innerHTML: '',
    className: '',
    classList: { add: x => classes.add(x), remove: x => classes.delete(x), contains: x => classes.has(x) },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    querySelector: sel => nodes[sel],
    querySelectorAll: () => (pickBtn ? [pickBtn] : []),
  };
  const ctx = {
    PR: {
      esc: s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'),
      t: (s, v) => (v ? s.replace(/\{(\w+)\}/g, (_, k) => v[k]) : s),
      api: async (path, opts) => {
        ui.calls.push({ path, opts });
        if (!opts) return { references: [{ id: '17', text: 'Antonelli et al. 2022', fingerprint: 'fp1' }] };
        callCount++;
        if (callCount === 1) {
          return {
            needs_choice: true,
            message: '請選擇版本',
            candidates: [{
              title: 'Few-Shot Object Detection: A Survey',
              authors: 'Simone Antonelli',
              year: '2021',
              venue: 'arXiv',
              source: 'arXiv',
              pdf_kind: 'arxiv',
              has_pdf: true,
              pdf_ref: 'arXiv:2104.00001',
              page_url: 'https://arxiv.org/abs/2104.00001',
            }],
          };
        }
        return { id: 'paperC', new: true };
      },
      canAsk: () => true,
      confirm: async () => true,
      refreshCitations() { this.refreshed = true; },
      toast(message, action) { ctx.PR.message = message; ctx.PR.action = action; },
      citationNav: { go() {} },
    },
    document: { body: { appendChild() {} }, createElement: tag => (tag === 'div' ? dialog : { dataset: {} }) },
    encodeURIComponent,
  };
  vm.runInNewContext(source, { window: { PR: ctx.PR }, document: ctx.document, encodeURIComponent });
  await ctx.PR.importCitation('paperA', '17');
  assert.ok(classes.has('open'));
  assert.equal(candBox.hidden, false);
  assert.match(candBox.innerHTML, /Few-Shot Object Detection: A Survey/);
  assert.match(candBox.innerHTML, /data-ci-pick/);
  pickBtn = { dataset: { ref: 'arXiv:2104.00001' } };
  listeners.click({ target: { closest: sel => (sel === '[data-ci-pick]' ? pickBtn : null) } });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(ui.calls[2].opts.body.ref, 'arXiv:2104.00001');
  assert.ok(!classes.has('open'));
  assert.ok(ctx.PR.refreshed);
});
