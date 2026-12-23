/* global acquireVsCodeApi, marked, TurndownService, turndownPluginGfm */
(function () {
  const vscode = acquireVsCodeApi();
  const wysiwyg = document.getElementById('wysiwyg');
  const source = document.getElementById('source');
  const toolbar = document.getElementById('toolbar');
  const modeButtons = document.querySelectorAll('#modes button');

  let baseUri = '';
  let mode = 'preview'; // 'preview' | 'edit' | 'source'
  let current = '';      // latest markdown known to be in the document
  let sendTimer = null;
  let rendering = false;
  let dirty = false;     // the user changed something that hasn't been sent yet

  // ---------- Markdown <-> HTML ----------

  const td = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    emDelimiter: '*',
    hr: '---'
  });
  td.use(turndownPluginGfm.gfm);
  td.keep(['details', 'summary', 'sub', 'sup', 'kbd', 'mark', 'u']);

  // Compact list items: "- item" / "1. item" instead of turndown's wide default
  td.addRule('listItem', {
    filter: 'li',
    replacement: (content, node, options) => {
      content = content
        .replace(/^\n+/, '')
        .replace(/\n+$/, '\n')
        .replace(/\n/gm, '\n  ')
        .replace(/^(\[[ xX]\])\s+/, '$1 ');
      const parent = node.parentNode;
      let prefix = options.bulletListMarker + ' ';
      if (parent.nodeName === 'OL') {
        const start = parent.getAttribute('start');
        const index = Array.prototype.indexOf.call(parent.children, node);
        prefix = (start ? Number(start) : 1) + index + '. ';
        content = content.replace(/\n {2}/g, '\n' + ' '.repeat(prefix.length));
      }
      return prefix + content + (node.nextSibling && !/\n$/.test(content) ? '\n' : '');
    }
  });
  // YAML front matter block
  td.addRule('frontMatter', {
    filter: (n) => n.nodeName === 'PRE' && n.hasAttribute('data-fm'),
    replacement: (_c, n) => `\n\n---\n${n.textContent.replace(/\n+$/, '')}\n---\n\n`
  });
  // Links: keep URLs with spaces/parentheses valid, and keep in-page anchors intact
  td.addRule('inlineLink', {
    filter: (n) => n.nodeName === 'A' && n.getAttribute('href'),
    replacement: (content, n) => {
      let href = n.getAttribute('href').trim();
      if (/[\s()<>]/.test(href)) href = '<' + href.replace(/[<>]/g, encodeURIComponent) + '>';
      const title = n.getAttribute('title');
      return `[${content}](${href}${title ? ` "${title.replace(/"/g, '\\"')}"` : ''})`;
    }
  });
  // Images: restore the original (relative) src
  td.addRule('img', {
    filter: 'img',
    replacement: (_c, n) => {
      const src = n.getAttribute('data-orig-src') || n.getAttribute('src') || '';
      const alt = (n.getAttribute('alt') || '').replace(/[\[\]]/g, '');
      const title = n.getAttribute('title');
      return `![${alt}](${src}${title ? ` "${title}"` : ''})`;
    }
  });
  // Table cells: a GFM cell must stay on one line and can't contain a bare "|"
  td.addRule('tableCell', {
    filter: ['th', 'td'],
    replacement: (content, node) => {
      const text = content.replace(/\s*\n\s*/g, ' ').trim().replace(/(^|[^\\])\|/g, '$1\\|');
      const first = Array.prototype.indexOf.call(node.parentNode.children, node) === 0;
      return (first ? '| ' : ' ') + text + ' |';
    }
  });
  function splitFrontMatter(md) {
    const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
    if (!m) return { fm: null, body: md };
    return { fm: m[1], body: md.slice(m[0].length) };
  }

  function mdToHtml(md) {
    const { fm, body } = splitFrontMatter(md);
    let html = marked.parse(body, { gfm: true, breaks: false });
    if (fm !== null) {
      const esc = fm.replace(/&/g, '&amp;').replace(/</g, '&lt;');
      html = `<pre data-fm class="frontmatter">${esc}</pre>` + html;
    }
    return html;
  }

  function renderWysiwyg(md) {
    rendering = true;
    wysiwyg.innerHTML = mdToHtml(md);
    // Resolve relative image paths for display
    wysiwyg.querySelectorAll('img').forEach((img) => {
      const src = img.getAttribute('src');
      if (src && !/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(src)) {
        img.setAttribute('data-orig-src', src);
        img.setAttribute('src', baseUri + src.split('/').map(encodeURIComponent).join('/'));
      }
    });
    wysiwyg.querySelectorAll('input[type=checkbox]').forEach((c) => c.removeAttribute('disabled'));
    if (!wysiwyg.firstChild) wysiwyg.innerHTML = '<p><br></p>';
    rendering = false;
  }

  function htmlToMd() {
    const md = td.turndown(wysiwyg.innerHTML).replace(/\s+$/, '');
    return md ? md + '\n' : '';
  }

  // ---------- Syncing with the extension host ----------

  function scheduleSend() {
    dirty = true;
    clearTimeout(sendTimer);
    sendTimer = setTimeout(flush, 250);
  }

  function flush() {
    clearTimeout(sendTimer);
    if (mode === 'preview' || !dirty) return; // viewing must never rewrite the file
    dirty = false;
    const text = mode === 'source' ? source.value : htmlToMd();
    if (text === current) return;
    current = text;
    if (mode === 'edit') recordHistory();
    vscode.postMessage({ type: 'edit', text });
  }

  // ---------- Undo / redo ----------
  // Table edits and re-renders bypass the browser's undo stack, so keep our own snapshots.

  const MAX_STEPS = 200;
  const MAX_CHARS = 40e6;
  let history = [];      // { md, html, before, after }; carets as [path, offset] pairs
  let historyAt = -1;
  let idleCaret = null;  // caret before the change in progress

  // Positions are counted as if adjacent text nodes were merged, which is how innerHTML restores them.
  function pointToPath(node, offset) {
    const path = [];
    if (node.nodeType === 1) {
      offset = countBefore(node, node.childNodes[offset] || null).index;
    } else {
      offset += countBefore(node.parentNode, node).textRun;
    }
    for (let n = node; n !== wysiwyg; n = n.parentNode) {
      const c = countBefore(n.parentNode, n);
      path.unshift(n.nodeType === 3 && c.textRun ? c.index - 1 : c.index);
    }
    return { path, offset };
  }
  function countBefore(parent, stop) {
    let index = 0;
    let textRun = 0;
    for (let n = parent.firstChild; n && n !== stop; n = n.nextSibling) {
      if (n.nodeType === 3) {
        if (!n.length) continue;
        if (!textRun) index++;
        textRun += n.length;
      } else {
        index++;
        textRun = 0;
      }
    }
    return { index, textRun };
  }
  function pathToPoint({ path, offset }) {
    let node = wysiwyg;
    for (const i of path) {
      if (!node.childNodes.length) break;
      node = node.childNodes[Math.min(i, node.childNodes.length - 1)];
    }
    const max = node.nodeType === 3 ? node.length : node.childNodes.length;
    return [node, Math.min(offset, max)];
  }

  function captureCaret() {
    const sel = window.getSelection();
    if (!sel.rangeCount || !wysiwyg.contains(sel.anchorNode) || !wysiwyg.contains(sel.focusNode)) return null;
    return [pointToPath(sel.anchorNode, sel.anchorOffset), pointToPath(sel.focusNode, sel.focusOffset)];
  }
  function restoreCaret(caret) {
    if (!caret) return;
    const [a, f] = caret.map(pathToPoint);
    window.getSelection().setBaseAndExtent(a[0], a[1], f[0], f[1]);
  }

  function recordHistory() {
    const caret = captureCaret();
    history.length = historyAt + 1;
    history.push({ md: current, html: wysiwyg.innerHTML, before: idleCaret, after: caret });
    let chars = history.reduce((n, h) => n + h.html.length, 0);
    while (history.length > 2 && (history.length > MAX_STEPS || chars > MAX_CHARS)) {
      chars -= history.shift().html.length;
    }
    historyAt = history.length - 1;
    idleCaret = caret;
  }

  function stepHistory(step) {
    flush();
    const target = history[historyAt + step];
    if (!target) return;
    const caret = step < 0 ? history[historyAt].before : target.after;
    historyAt += step;
    const top = window.scrollY;
    rendering = true;
    wysiwyg.innerHTML = target.html;
    rendering = false;
    applyChrome();
    window.scrollTo(0, top);
    restoreCaret(caret);
    idleCaret = captureCaret();
    const at = window.getSelection().anchorNode;
    const el = at && (at.nodeType === 1 ? at : at.parentElement);
    if (el && el !== wysiwyg && wysiwyg.contains(el)) el.scrollIntoView({ block: 'nearest' });
    current = target.md;
    vscode.postMessage({ type: 'edit', text: current });
  }

  function applyChrome() {
    const viewing = mode !== 'source';
    wysiwyg.hidden = !viewing;
    source.hidden = viewing;
    wysiwyg.contentEditable = mode === 'edit' ? 'true' : 'false';
    toolbar.classList.toggle('preview-mode', mode === 'preview');
    toolbar.classList.toggle('source-mode', mode === 'source');
    modeButtons.forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
    wysiwyg.querySelectorAll('input[type=checkbox]').forEach((c) => {
      c.disabled = mode !== 'edit';
    });
  }

  function show(md) {
    clearTimeout(sendTimer);
    dirty = false;
    current = md;
    if (mode === 'source') {
      source.value = md;
      applyChrome();
      return;
    }
    const caret = captureCaret();
    renderWysiwyg(md);
    applyChrome();
    if (mode === 'edit') restoreCaret(caret);
    recordHistory();
  }

  const toLf = (s) => s.replace(/\r\n?/g, '\n');

  window.addEventListener('message', (e) => {
    const msg = e.data;
    if (msg.type === 'init') {
      baseUri = msg.baseUri;
      show(toLf(msg.text));
    } else if (msg.type === 'update') {
      const text = toLf(msg.text);
      if (text !== current) show(text);
    } else if (msg.type === 'clipboard') {
      if (mode === 'edit' && msg.text) insertAt(pasteRange, msg.text, true);
    }
  });

  wysiwyg.addEventListener('input', () => { if (!rendering) scheduleSend(); });
  wysiwyg.addEventListener('change', (e) => { // checkboxes
    // innerHTML only sees the attribute, not the live checked state
    if (e.target.type === 'checkbox') e.target.toggleAttribute('checked', e.target.checked);
    scheduleSend();
  });
  source.addEventListener('input', scheduleSend);
  window.addEventListener('blur', flush);

  // ---------- Mode toggle ----------

  function setMode(next) {
    if (next === 'source') {
      // "Source" opens the file in the regular text editor (same tab).
      flush();
      vscode.postMessage({ type: 'openSource' });
      return;
    }
    if (next === mode) return;
    flush();
    if (mode === 'source') {
      current = source.value;
      renderWysiwyg(current);
    } else if (next === 'source') {
      source.value = current;
    }
    mode = next;
    applyChrome();
    (mode === 'source' ? source : wysiwyg).focus();
  }
  document.getElementById('modes').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-mode]');
    if (btn) setMode(btn.dataset.mode);
  });

  // ---------- Toolbar / formatting ----------

  const exec = (cmd, val) => document.execCommand(cmd, false, val);
  const selectedText = () => String(window.getSelection());
  const escHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  function closestIn(node, selector) {
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    const found = el && el.closest(selector);
    return found && wysiwyg.contains(found) ? found : null;
  }

  function toggleInlineCode() {
    const sel = window.getSelection();
    const existing = closestIn(sel.anchorNode, 'code');
    if (existing && existing.parentElement.nodeName !== 'PRE') {
      existing.replaceWith(document.createTextNode(existing.textContent));
    } else if (sel.rangeCount && !sel.isCollapsed) {
      // insertHTML drops the <code> tag, so replace the selection directly
      const code = document.createElement('code');
      code.textContent = selectedText();
      const range = sel.getRangeAt(0);
      range.deleteContents();
      range.insertNode(code);
      sel.selectAllChildren(code);
    }
  }

  const linkBar = document.createElement('div');
  linkBar.id = 'linkbar';
  linkBar.hidden = true;
  linkBar.innerHTML = '<input type="text" placeholder="https://… then Enter"><button type="button">Remove</button>';
  toolbar.after(linkBar);
  const linkInput = linkBar.querySelector('input');
  let savedRange = null;

  function openLinkBar() {
    const sel = window.getSelection();
    savedRange = sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
    const a = closestIn(sel.anchorNode, 'a');
    linkInput.value = a ? a.getAttribute('href') : '';
    linkBar.hidden = false;
    linkInput.focus();
    linkInput.select();
  }
  function closeLinkBar() {
    linkBar.hidden = true;
    wysiwyg.focus();
    if (savedRange) {
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(savedRange);
    }
  }
  linkInput.addEventListener('keydown', (e) => {
    // Undo in this box should act on the box, not on the document
    if ((e.ctrlKey || e.metaKey) && ['z', 'y'].includes(shortcutKey(e))) e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      let url = linkInput.value.trim();
      if (/^www\./i.test(url)) url = 'https://' + url;
      else if (/^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$/.test(url)) url = 'mailto:' + url;
      closeLinkBar();
      if (url) {
        if (window.getSelection().isCollapsed) exec('insertHTML', `<a href="${escHtml(url)}">${escHtml(url)}</a>`);
        else exec('createLink', url);
        scheduleSend();
      }
    } else if (e.key === 'Escape') {
      closeLinkBar();
    }
  });
  linkBar.querySelector('button').addEventListener('click', () => {
    closeLinkBar();
    exec('unlink');
    scheduleSend();
  });

  const TABLE_HTML =
    '<table><thead><tr><th>Header</th><th>Header</th></tr></thead>' +
    '<tbody><tr><td>Cell</td><td>Cell</td></tr><tr><td>Cell</td><td>Cell</td></tr></tbody></table><p><br></p>';

  // ---------- Table editing ----------

  const currentCell = () => closestIn(window.getSelection().anchorNode, 'td, th');

  function placeCaret(cell) {
    const range = document.createRange();
    range.selectNodeContents(cell);
    range.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function newCell(tag, align) {
    const c = document.createElement(tag);
    if (align) c.setAttribute('align', align);
    c.appendChild(document.createElement('br'));
    return c;
  }

  // Header cells define the column alignment for the whole column.
  const alignAt = (table, i) => {
    const head = table.rows[0] && table.rows[0].cells[i];
    return head ? head.getAttribute('align') : null;
  };

  function insertRowAfter(cell) {
    const row = cell.parentElement;
    const table = row.closest('table');
    const cols = table.rows[0].cells.length;
    const tr = document.createElement('tr');
    for (let i = 0; i < cols; i++) tr.appendChild(newCell('td', alignAt(table, i)));
    if (row.parentElement.nodeName === 'THEAD') {
      let body = table.tBodies[0];
      if (!body) body = table.appendChild(document.createElement('tbody'));
      body.insertBefore(tr, body.firstChild);
    } else {
      row.after(tr);
    }
    return tr;
  }

  function deleteRow(cell) {
    const row = cell.parentElement;
    const table = row.closest('table');
    if (row.parentElement.nodeName === 'THEAD' || row.rowIndex === 0) return; // the header row is required
    const neighbour = table.rows[row.rowIndex + 1] || table.rows[row.rowIndex - 1];
    const col = cell.cellIndex;
    row.remove();
    if (neighbour) placeCaret(neighbour.cells[Math.min(col, neighbour.cells.length - 1)]);
  }

  function insertColumnAfter(cell) {
    const table = cell.closest('table');
    const index = cell.cellIndex;
    Array.from(table.rows).forEach((row) => {
      const tag = row.parentElement.nodeName === 'THEAD' || row.rowIndex === 0 ? 'th' : 'td';
      const ref = row.cells[Math.min(index, row.cells.length - 1)];
      const c = newCell(tag, null);
      if (ref) ref.after(c); else row.appendChild(c);
    });
    placeCaret(cell.parentElement.cells[index + 1]);
  }

  function deleteColumn(cell) {
    const table = cell.closest('table');
    const index = cell.cellIndex;
    const row = cell.parentElement;
    if (table.rows[0].cells.length <= 1) {
      const p = document.createElement('p');
      p.appendChild(document.createElement('br'));
      table.replaceWith(p);
      placeCaret(p);
      return;
    }
    Array.from(table.rows).forEach((r) => { if (r.cells[index]) r.cells[index].remove(); });
    placeCaret(row.cells[Math.min(index, row.cells.length - 1)]);
  }

  /** Tab / Shift+Tab: next or previous cell, adding a row after the last cell. */
  function moveToSiblingCell(cell, step) {
    const table = cell.closest('table');
    const cells = Array.from(table.rows).flatMap((r) => Array.from(r.cells));
    let target = cells[cells.indexOf(cell) + step];
    if (!target && step > 0) target = insertRowAfter(cell).cells[0];
    if (target) placeCaret(target);
  }

  /** Enter: same column in the next row, adding a row at the end of the table. */
  function moveToCellBelow(cell) {
    const table = cell.closest('table');
    const next = table.rows[cell.parentElement.rowIndex + 1] || insertRowAfter(cell);
    placeCaret(next.cells[Math.min(cell.cellIndex, next.cells.length - 1)]);
  }

  // ---------- List indentation ----------

  /** Tab / Shift+Tab in a list: nest the item under the previous one, or move it up a level. */
  function indentItem(li, outdent) {
    const sel = window.getSelection();
    const saved = [sel.anchorNode, sel.anchorOffset, sel.focusNode, sel.focusOffset];
    const list = li.parentElement;
    if (outdent) {
      const parentItem = list.parentElement;
      if (parentItem.nodeName !== 'LI') return;
      const following = [];
      for (let n = li.nextElementSibling; n; n = n.nextElementSibling) following.push(n);
      if (following.length) {
        const rest = document.createElement(list.nodeName);
        rest.append(...following);
        li.append(rest);
      }
      parentItem.after(li);
      if (!list.children.length) list.remove();
    } else {
      const prev = li.previousElementSibling;
      if (!prev) return;
      let sub = prev.lastElementChild;
      if (!sub || !/^[UO]L$/.test(sub.nodeName)) sub = prev.appendChild(document.createElement(list.nodeName));
      sub.append(li);
    }
    sel.setBaseAndExtent(...saved);
    scheduleSend();
  }

  const withCell = (fn) => () => {
    const cell = currentCell();
    if (cell) fn(cell);
  };

  const commands = {
    bold: () => exec('bold'),
    italic: () => exec('italic'),
    underline: () => exec('underline'),
    strike: () => exec('strikeThrough'),
    code: toggleInlineCode,
    h1: () => exec('formatBlock', 'H1'),
    h2: () => exec('formatBlock', 'H2'),
    h3: () => exec('formatBlock', 'H3'),
    p: () => exec('formatBlock', 'P'),
    ul: () => exec('insertUnorderedList'),
    ol: () => exec('insertOrderedList'),
    quote: () => exec('formatBlock', 'BLOCKQUOTE'),
    pre: () => exec('insertHTML', `<pre><code>${escHtml(selectedText()) || '<br>'}</code></pre><p><br></p>`),
    hr: () => exec('insertHorizontalRule'),
    link: openLinkBar,
    table: () => exec('insertHTML', TABLE_HTML),
    rowAdd: withCell((cell) => {
      const tr = insertRowAfter(cell);
      placeCaret(tr.cells[Math.min(cell.cellIndex, tr.cells.length - 1)]);
    }),
    rowDel: withCell(deleteRow),
    colAdd: withCell(insertColumnAfter),
    colDel: withCell(deleteColumn)
  };

  document.addEventListener('selectionchange', () => {
    if (mode === 'edit' && !dirty) idleCaret = captureCaret() || idleCaret;
    toolbar.classList.toggle('in-table', mode === 'edit' && !!currentCell());
  });

  toolbar.addEventListener('mousedown', (e) => {
    if (e.target.closest('button')) e.preventDefault(); // keep editor selection
  });
  toolbar.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-cmd]');
    if (!btn || mode !== 'edit') return;
    wysiwyg.focus();
    commands[btn.dataset.cmd]();
    scheduleSend();
  });

  // ---------- Keyboard, clicks, paste ----------

  /** Letter for a shortcut; falls back to the physical key on non-Latin keyboard layouts. */
  function shortcutKey(e) {
    const k = e.key.toLowerCase();
    if (/^[a-z]$/.test(k)) return k;
    const m = /^(?:Key|Digit)(.)$/.exec(e.code || '');
    return m ? m[1].toLowerCase() : k;
  }

  // Keys are prefixed with the extra modifiers held along with Ctrl/Cmd.
  const shortcuts = {
    'z': () => stepHistory(-1),
    'y': () => stepHistory(1),
    'shift+z': () => stepHistory(1),
    'b': 'bold',
    'i': 'italic',
    'u': 'underline',
    'e': 'code',
    'k': openLinkBar,
    'shift+x': 'strike',
    'shift+7': 'ol',
    'shift+8': 'ul',
    'alt+0': 'p',
    'alt+1': 'h1',
    'alt+2': 'h2',
    'alt+3': 'h3',
    'shift+v': pastePlain
  };

  wysiwyg.addEventListener('keydown', (e) => {
    if (mode !== 'edit' || e.isComposing) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.getModifierState('AltGraph')) {
      const action = shortcuts[(e.altKey ? 'alt+' : '') + (e.shiftKey ? 'shift+' : '') + shortcutKey(e)];
      if (action) {
        e.preventDefault();
        // The host acts on every key that reaches the window (e.g. Ctrl+B toggles the sidebar)
        e.stopPropagation();
        if (typeof action === 'string') {
          commands[action]();
          scheduleSend();
        } else {
          action();
        }
        return;
      }
    }
    const cell = currentCell();
    if (cell && e.key === 'Tab') {
      e.preventDefault();
      moveToSiblingCell(cell, e.shiftKey ? -1 : 1);
      scheduleSend();
      return;
    }
    if (cell && e.key === 'Enter' && !mod) {
      e.preventDefault();
      moveToCellBelow(cell);
      scheduleSend();
      return;
    }
    const inPre = closestIn(window.getSelection().anchorNode, 'pre');
    const item = closestIn(window.getSelection().anchorNode, 'li');
    if (item && !inPre && !mod && e.key === 'Tab') {
      e.preventDefault();
      indentItem(item, e.shiftKey);
      return;
    }
    if (inPre && e.key === 'Enter' && !mod) {
      e.preventDefault();
      exec('insertText', '\n');
    } else if (inPre && e.key === 'Tab') {
      e.preventDefault();
      exec('insertText', '  ');
    }
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'm') {
      e.preventDefault();
      setMode('source');
    } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && shortcutKey(e) === 's') {
      // Save through the extension, which waits for the edit below to be applied first
      e.preventDefault();
      e.stopPropagation();
      flush();
      vscode.postMessage({ type: 'save' });
    }
  });

  // GitHub-style heading slug, for "#anchor" links
  const slugify = (s) => s.trim().toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');

  function scrollToAnchor(hash) {
    let id = hash.replace(/^#/, '');
    try { id = decodeURIComponent(id); } catch (_) { /* keep raw */ }
    if (!id) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    const want = id.toLowerCase();
    let target = null;
    wysiwyg.querySelectorAll('[id], a[name]').forEach((el) => {
      if (!target && (el.id === id || el.getAttribute('name') === id)) target = el;
    });
    if (!target) {
      const seen = {};
      wysiwyg.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach((h) => {
        let slug = slugify(h.textContent);
        const n = seen[slug] = (seen[slug] === undefined ? 0 : seen[slug] + 1);
        if (n) slug += '-' + n;
        if (!target && slug === want) target = h;
      });
    }
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function onLinkClick(e) {
    const a = e.target.closest && e.target.closest('a');
    if (!a || !wysiwyg.contains(a)) return;
    e.preventDefault();
    if (mode !== 'preview' && !(e.ctrlKey || e.metaKey)) return; // edit mode: Ctrl/Cmd+click to follow
    const href = (a.getAttribute('href') || '').trim();
    if (!href) return;
    if (href.startsWith('#')) scrollToAnchor(href);
    else vscode.postMessage({ type: 'openLink', href });
  }
  wysiwyg.addEventListener('click', onLinkClick);
  wysiwyg.addEventListener('auxclick', (e) => { // middle click
    if (e.button === 1 && mode === 'preview') onLinkClick(e);
  });
  wysiwyg.addEventListener('dblclick', (e) => {
    if (mode === 'preview' && !e.target.closest('a')) setMode('edit');
  });

  function insertAt(range, text, plain) {
    wysiwyg.focus();
    if (range && wysiwyg.contains(range.startContainer)) {
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    }
    const anchor = window.getSelection().anchorNode;
    if (closestIn(anchor, 'td, th')) {
      exec('insertText', text.replace(/\s*\r?\n\s*/g, ' '));
    } else if (plain || closestIn(anchor, 'pre') || !text.trim()) {
      exec('insertText', text);
    } else if (text.includes('\n')) {
      exec('insertHTML', marked.parse(text, { gfm: true }));
    } else {
      exec('insertHTML', marked.parseInline(text, { gfm: true }));
    }
    scheduleSend();
  }

  const currentRange = () => {
    const sel = window.getSelection();
    return sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
  };

  // Ctrl+Shift+V: the host doesn't turn this into a paste event, so ask the extension for the text.
  let pasteRange = null;
  function pastePlain() {
    pasteRange = currentRange();
    vscode.postMessage({ type: 'readClipboard' });
  }

  wysiwyg.addEventListener('paste', (e) => {
    if (mode !== 'edit') { e.preventDefault(); return; }
    const text = e.clipboardData.getData('text/plain');
    if (!text) return;
    e.preventDefault();
    // The host pastes via execCommand('paste'), and browsers ignore an execCommand made
    // inside another one, so insert once this event has finished.
    const range = currentRange();
    setTimeout(() => insertAt(range, text));
  });

  vscode.postMessage({ type: 'ready' });
})();
