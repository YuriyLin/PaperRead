/* Confirm the import mode. Ask for a URL or PDF only if the source fails. */
(function (PR) {
  'use strict';
  let dialog, current, importing = false, latestRequest = 0;
  const $ = selector => dialog.querySelector(selector);
  const openPaper = id => PR.citationNav.go('/read/' + encodeURIComponent(id));

  function badgeText(kind) {
    if (kind === 'arxiv') return PR.t('arXiv PDF');
    if (kind === 'oa') return PR.t('公開 PDF');
    return PR.t('無公開 PDF');
  }

  function renderCandidates(box, candidates, translate) {
    if (!box) return;
    if (!Array.isArray(candidates) || !candidates.length) {
      box.innerHTML = '';
      box.hidden = true;
      return;
    }
    box.hidden = false;
    box.innerHTML = candidates.map(c => {
      const meta = [c.authors, c.year, c.venue].filter(Boolean).join(' · ');
      const kind = c.pdf_kind || (c.has_pdf ? 'oa' : 'none');
      const pickBtn = c.has_pdf && c.pdf_ref
        ? '<button type="button" class="btn sm accent" data-ci-pick data-ref="' + PR.esc(c.pdf_ref) + '">' +
          (translate ? PR.t('選擇並翻譯') : PR.t('選擇並入庫')) + '</button>'
        : '';
      const pageLink = c.page_url
        ? '<a class="btn sm line" href="' + PR.esc(c.page_url) + '" target="_blank" rel="noopener noreferrer">' + PR.t('開啟論文頁') + '</a>'
        : '';
      return '<div class="ci-cand">' +
        '<div class="ci-cand-head"><strong class="ci-cand-title">' + PR.esc(c.title || '') + '</strong>' +
        '<span class="ci-badge ci-badge-' + PR.esc(kind) + '">' + PR.esc(badgeText(kind)) + '</span></div>' +
        (meta ? '<div class="ci-cand-meta">' + PR.esc(meta) + '</div>' : '') +
        (c.source ? '<div class="ci-cand-source">' + PR.esc(c.source) + '</div>' : '') +
        (pickBtn || pageLink ? '<div class="ci-cand-actions">' + pickBtn + pageLink + '</div>' : '') +
        '</div>';
    }).join('');
  }

  function retryDialog(job, message, ref, candidates) {
    if (!dialog) {
      dialog = document.createElement('div');
      dialog.className = 'dialog-backdrop';
      document.body.appendChild(dialog);
      dialog.addEventListener('click', e => {
        if (e.target === dialog || e.target.closest('[data-ci-close]')) dialog.classList.remove('open');
        if (e.target.closest('[data-ci-file]')) $('[data-ci-pdf]').click();
        const pick = e.target.closest('[data-ci-pick]');
        if (pick) start(current, pick.dataset.ref || '');
      });
      dialog.addEventListener('submit', e => {
        e.preventDefault();
        start(current, $('[data-ci-ref]').value.trim());
      });
      dialog.addEventListener('change', e => {
        if (e.target.matches('[data-ci-pdf]') && e.target.files[0]) start(current, '', e.target.files[0]);
      });
      dialog.addEventListener('keydown', e => {
        if (e.key === 'Escape') dialog.classList.remove('open');
      });
    }
    dialog.innerHTML = '<form class="dialog citation-import" role="dialog" aria-modal="true" aria-labelledby="citationImportTitle">' +
      '<h2 id="citationImportTitle">' + PR.t('加入文獻庫') + '</h2>' +
      '<p class="hint" role="status" data-ci-status></p>' +
      '<div class="ci-candidates" data-ci-candidates hidden></div>' +
      '<label class="field"><span>' + PR.t('論文連結、DOI 或 arXiv 編號') +
      '</span><input class="input" data-ci-ref required></label>' +
      '<input type="file" accept="application/pdf,.pdf" data-ci-pdf hidden>' +
      '<div class="actions"><button type="button" class="btn" data-ci-close>' + PR.t('關閉') +
      '</button><button type="button" class="btn line" data-ci-file>' + PR.t('選擇 PDF') +
      '</button><button class="btn accent" data-ci-add>' + (job.translate ? PR.t('入庫並翻譯') : PR.t('僅入庫')) + '</button></div></form>';
    current = job;
    const search = document.createElement('a');
    search.href = 'https://scholar.google.com/scholar?q=' + encodeURIComponent(job.entry.text.slice(0, 300));
    search.target = '_blank';
    search.rel = 'noopener noreferrer';
    search.textContent = PR.t('搜尋論文');
    $('[data-ci-status]').after(search);
    $('[data-ci-status]').textContent = message;
    renderCandidates($('[data-ci-candidates]'), candidates, job.translate);
    $('[data-ci-ref]').value = ref || '';
    dialog.classList.add('open');
    $('[data-ci-ref]').focus();
  }

  async function start(job, ref, file) {
    if (importing) return;
    importing = true;
    const base = '/api/p/' + encodeURIComponent(job.paper) + '/';
    const {id: ref_id, fingerprint, text} = job.entry;
    const progress = file ? PR.t('正在加入 PDF…') : PR.t('正在尋找並下載 PDF…');
    if (dialog?.classList.contains('open')) {
      $('[data-ci-status]').textContent = progress;
      $('[data-ci-add]').disabled = true;
      $('[data-ci-file]').disabled = true;
      if (dialog.querySelectorAll) dialog.querySelectorAll('[data-ci-pick]').forEach(b => { b.disabled = true; });
    } else PR.toast(progress);
    try {
      const imported = file
        ? await PR.api(base + 'citation-import-pdf?name=' + encodeURIComponent(file.name) +
            '&translate=' + (job.translate ? '1' : '0') + '&ref_id=' + encodeURIComponent(ref_id) + '&fingerprint=' + encodeURIComponent(fingerprint), {method: 'POST', body: file})
        : await PR.api(base + 'citation-import', {method: 'POST', body: {ref_id, fingerprint, translate: job.translate,
              ...(ref ? {ref} : {citation_text: text})}});
      if (imported && imported.needs_choice) {
        retryDialog(job, imported.message || PR.t('找到以下可能相符的論文，請選擇要匯入的版本。'), ref, imported.candidates || []);
        return;
      }
      dialog?.classList.remove('open');
      PR.refreshCitations();
      let message = imported.citation_error
        ? PR.t('論文已加入文獻庫，但未能關聯此引用：{msg}', {msg: imported.citation_error})
        : imported.new ? PR.t('已加入文獻庫並關聯此引用，原頁正在準備。') : PR.t('論文已在文獻庫中，已關聯此引用。');
      if (job.translate && !imported.citation_error) {
        if (imported.translation === 'queued' || imported.translation === 'active')
          message = PR.t('論文已入庫，翻譯任務已加入佇列。');
        else if (imported.translation === 'complete')
          message = PR.t('論文已在庫中，全文已有譯文。');
        else message = PR.t('論文已入庫。可在文獻詳情查看任務並開始翻譯。');
      }
      PR.toast(PR.esc(message), {label: PR.t('開啟論文'), fn: () => openPaper(imported.id)}, 8000);
    } catch (e) {
      retryDialog(job, e.message, ref);
    } finally {
      importing = false;
    }
  }

  PR.importCitation = async function (paper, ref) {
    if (importing) { PR.toast(PR.t('一篇論文正在匯入，請稍候。')); return; }
    const request = ++latestRequest;
    dialog?.classList.remove('open');
    try {
      const data = await PR.api('/api/p/' + encodeURIComponent(paper) + '/citations');
      if (request !== latestRequest) return;
      const entry = data.references.find(r => r.id === ref);
      if (!entry) throw new Error(PR.t('參考文獻已變更，請重新選擇項目'));
      if (entry.target) { openPaper(entry.target); return; }
      const citation = entry.text.replace(/\s+(?:URL\s+)?https?:\/\/\S+[.,;]?\s*$/i, '').trim() || entry.text;
      const choice = await PR.confirm({
        title: PR.t('加入文獻庫'),
        body: citation.length > 155 ? citation.slice(0, 154) + '…' : citation,
        ok: PR.t('僅入庫'),
        alt: PR.t('入庫並翻譯'),
        altDisabled: PR.canAsk() ? '' : PR.t('目前未啟用翻譯模型，請至「設定」選擇一個模型。'),
      });
      if (!choice || request !== latestRequest) return;
      await start({paper, entry, translate: choice === 'alt'}, entry.source_url || '');
    } catch (e) {
      if (request === latestRequest) PR.toast(PR.t('無法讀取引用：{msg}', {msg: PR.esc(e.message)}));
    }
  };
})(window.PR);
