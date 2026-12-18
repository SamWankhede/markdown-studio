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
    clearTimeout(sendTimer);
    sendTimer = setTimeout(flush, 250);
  }

  function flush() {
    clearTimeout(sendTimer);
    if (mode === 'preview') return; // viewing must never rewrite the file
    const text = mode === 'source' ? source.value : htmlToMd();
    if (text === current) return;
    current = text;
    vscode.postMessage({ type: 'edit', text });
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
    current = md;
    if (mode === 'source') source.value = md;
    else renderWysiwyg(md);
    applyChrome();
  }

  window.addEventListener('message', (e) => {
    const msg = e.data;
    if (msg.type === 'init') {
      baseUri = msg.baseUri;
      show(msg.text);
    } else if (msg.type === 'update') {
      if (msg.text !== current) show(msg.text);
    }
  });

  wysiwyg.addEventListener('input', () => { if (!rendering) scheduleSend(); });
  wysiwyg.addEventListener('change', () => scheduleSend()); // checkboxes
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
      exec('insertHTML', `<code>${escHtml(selectedText())}</code>`);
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
    if (e.key === 'Enter') {
      e.preventDefault();
      let url = linkInput.value.trim();
      if (/^www\./i.test(url)) url = 'https://' + url;
      else if (/^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$/.test(url)) url = 'mailto:' + url;
      closeLinkBar();
      if (url) {
        if (window.getSelection().isCollapsed) exec('insertHTML', `<a href="${escHtml(url)}">${escHtml(url)}</a>`);
        else exec('createLink', url);
      }
    } else if (e.key === 'Escape') {
      closeLinkBar();
    }
  });
  linkBar.querySelector('button').addEventListener('click', () => {
    closeLinkBar();
    exec('unlink');
  });

  const TABLE_HTML =
    '<table><thead><tr><th>Header</th><th>Header</th></tr></thead>' +
    '<tbody><tr><td>Cell</td><td>Cell</td></tr><tr><td>Cell</td><td>Cell</td></tr></tbody></table><p><br></p>';

  const commands = {
    bold: () => exec('bold'),
    italic: () => exec('italic'),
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
    table: () => exec('insertHTML', TABLE_HTML)
  };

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

  wysiwyg.addEventListener('keydown', (e) => {
    if (mode !== 'edit') return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.shiftKey && !e.altKey) {
      if (e.key === 'k') { e.preventDefault(); openLinkBar(); return; }
      if (e.key === 'e') { e.preventDefault(); commands.code(); scheduleSend(); return; }
    }
    const inPre = closestIn(window.getSelection().anchorNode, 'pre');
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
    } else if ((e.ctrlKey || e.metaKey) && e.key === 's') {
      flush();
      // Ctrl+S is also handled by the workbench; flush first so the save has the latest text.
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

  wysiwyg.addEventListener('paste', (e) => {
    if (mode !== 'edit') { e.preventDefault(); return; }
    const text = e.clipboardData.getData('text/plain');
    if (!text) return;
    e.preventDefault();
    if (closestIn(window.getSelection().anchorNode, 'pre') || !text.trim()) {
      exec('insertText', text);
    } else if (text.includes('\n')) {
      exec('insertHTML', marked.parse(text, { gfm: true }));
    } else {
      exec('insertHTML', marked.parseInline(text, { gfm: true }));
    }
  });

  vscode.postMessage({ type: 'ready' });
})();
