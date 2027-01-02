// Безопасный markdown -> DOM (без innerHTML; HTML из README отбрасывается). Общий для modules.js/view.js.
(function () {
  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    if (props) for (const k in props) { if (k === 'className') n.className = props[k]; else if (k === 'textContent') n.textContent = props[k]; else n.setAttribute(k, props[k]); }
    for (const k of kids) if (k != null) n.append(k);
    return n;
  }
  const slug = t => t.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s+/g, '-');
  const safeHref = h => /^(https?:|mailto:|#|\/|\.{0,2}\/)/i.test(h) ? h : null;
  function inline(text, parent) {
    const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[[^\]]+\]\([^)\s]+\))|(\*[^*\s][^*]*\*)/g; let last = 0, x;
    while ((x = re.exec(text))) {
      if (x.index > last) parent.append(text.slice(last, x.index));
      const t = x[0];
      if (x[1]) parent.append(el('code', { textContent: t.slice(1, -1) }));
      else if (x[2]) parent.append(el('strong', { textContent: t.slice(2, -2) }));
      else if (x[4]) parent.append(el('em', { textContent: t.slice(1, -1) }));
      else { const mm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(t), h = safeHref(mm[2]);
        if (!h) parent.append(mm[1]); else { const a = el('a', { textContent: mm[1], href: h }); if (/^https?:/i.test(h)) { a.target = '_blank'; a.rel = 'noopener noreferrer'; } parent.append(a); } }
      last = x.index + t.length;
    }
    if (last < text.length) parent.append(text.slice(last));
    return parent;
  }
  function renderMd(src) {
    const root = el('div', { className: 'md' });
    const lines = String(src || '').replace(/\r\n/g, '\n').split('\n');
    let i = 0, para = [], listEl = null, listType = null, quoteLines = null, tableRows = null;
    const flushPara = () => { if (para.length) { inline(para.join(' '), el('p')).tagName && root.append(inline(para.join(' '), el('p'))); para = []; } };
    const flushList = () => { if (listEl) { root.append(listEl); listEl = null; listType = null; } };
    const flushQuote = () => { if (quoteLines) { const bq = el('blockquote'); inline(quoteLines.join(' '), bq); root.append(bq); quoteLines = null; } };
    const flushTable = () => {
      if (!tableRows || !tableRows.length) { tableRows = null; return; }
      const table = el('table'), thead = el('thead'), tbody = el('tbody');
      tableRows.forEach((cells, ri) => {
        const tr = el('tr');
        cells.forEach(c => { const cell = el(ri === 0 ? 'th' : 'td'); inline(c.trim(), cell); tr.append(cell); });
        if (ri === 0) thead.append(tr); else tbody.append(tr);
      });
      table.append(thead, tbody); root.append(table); tableRows = null;
    };
    while (i < lines.length) {
      const line = lines[i];
      const h = /^(#{1,6})\s+(.*)$/.exec(line);
      const hr = /^\s*([-*_])\1{2,}\s*$/.test(line);
      const quote = /^>\s?(.*)$/.exec(line);
      const ul = /^\s*[-*+]\s+(.*)$/.exec(line);
      const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
      const codeFence = /^```/.exec(line);
      const tableRow = /^\s*\|(.+)\|\s*$/.exec(line);
      const tableSep = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/.test(line);
      if (codeFence) {
        flushPara(); flushList(); flushQuote(); flushTable();
        const body = []; i++;
        while (i < lines.length && !/^```/.test(lines[i])) { body.push(lines[i]); i++; }
        root.append(el('pre', {}, el('code', { textContent: body.join('\n') })));
        i++; continue;
      }
      if (h) { flushPara(); flushList(); flushQuote(); flushTable(); const lvl = h[1].length, hd = el('h' + Math.min(lvl + 1, 6), { id: slug(h[2]) }); inline(h[2], hd); root.append(hd); i++; continue; }
      if (hr) { flushPara(); flushList(); flushQuote(); flushTable(); root.append(el('hr')); i++; continue; }
      if (quote) { flushPara(); flushList(); flushTable(); (quoteLines ||= []).push(quote[1]); i++; continue; }
      if (ul || ol) {
        flushPara(); flushQuote(); flushTable();
        const type = ul ? 'ul' : 'ol';
        if (listType !== type) { flushList(); listType = type; listEl = el(type); }
        const li = el('li'); inline((ul || ol)[1], li); listEl.append(li); i++; continue;
      }
      if (tableRow) {
        flushPara(); flushList(); flushQuote();
        const cells = tableRow[1].split('|').map(c => c.trim());
        if (tableSep) { i++; continue; }
        (tableRows ||= []).push(cells); i++; continue;
      }
      flushList(); flushQuote(); flushTable();
      if (line.trim() === '') { flushPara(); i++; continue; }
      para.push(line.trim()); i++;
    }
    flushPara(); flushList(); flushQuote(); flushTable();
    return root;
  }
  window.NoaMd = { renderMd, slug, safeHref, inline };
})();
