const vscode = require('vscode');
const crypto = require('crypto');

const VIEW_TYPE = 'markdownEditor.editor';

class MarkdownEditorProvider {
  constructor(context) {
    this.context = context;
  }

  async resolveCustomTextEditor(document, webviewPanel) {
    const webview = webviewPanel.webview;
    const mediaRoot = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    webview.options = {
      enableScripts: true,
      localResourceRoots: [mediaRoot, vscode.Uri.joinPath(document.uri, '..')]
    };
    webview.html = this.getHtml(webview, mediaRoot);

    // Text last sent to / received from the webview, to avoid echo loops.
    let lastSynced = null;
    let ready = false;

    const postDocument = () => {
      const text = document.getText();
      lastSynced = text;
      webview.postMessage({
        type: 'init',
        text,
        baseUri: webview.asWebviewUri(vscode.Uri.joinPath(document.uri, '..')).toString() + '/'
      });
    };

    const changeSub = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() !== document.uri.toString() || !ready) return;
      if (e.contentChanges.length === 0) return;
      const text = document.getText();
      if (text === lastSynced) return; // our own edit
      lastSynced = text;
      webview.postMessage({ type: 'update', text });
    });

    // Handle messages strictly in order: an undo or save must not overtake an edit still being applied.
    let queue = Promise.resolve();
    const msgSub = webview.onDidReceiveMessage((msg) => {
      queue = queue.then(() => handle(msg)).catch((err) => console.error('Markdown Studio:', err));
    });
    const handle = async (msg) => {
      switch (msg.type) {
        case 'ready':
          ready = true;
          postDocument();
          break;
        case 'edit': {
          // The document normalizes inserted text to its own EOL; match it so the change isn't echoed back.
          const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
          const text = msg.text.replace(/\r?\n/g, eol);
          if (text === document.getText()) return;
          lastSynced = text;
          const edit = new vscode.WorkspaceEdit();
          edit.replace(
            document.uri,
            new vscode.Range(0, 0, document.lineCount, 0),
            text
          );
          await vscode.workspace.applyEdit(edit);
          break;
        }
        case 'readClipboard':
          webview.postMessage({ type: 'clipboard', text: await vscode.env.clipboard.readText() });
          break;
        case 'save':
          await document.save();
          break;
        case 'openSource':
          await vscode.commands.executeCommand('markdownEditor.openSource');
          break;
        case 'openLink':
          await openLink(document, msg.href);
          break;
      }
    };

    webviewPanel.onDidDispose(() => {
      changeSub.dispose();
      msgSub.dispose();
    });
  }

  getHtml(webview, mediaRoot) {
    const uri = (...p) => webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, ...p));
    const nonce = crypto.randomBytes(16).toString('hex');
    const csp = [
      `default-src 'none'`,
      `img-src ${webview.cspSource} https: data:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src 'nonce-${nonce}'`,
      `font-src ${webview.cspSource}`
    ].join('; ');

    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${uri('editor.css')}">
<title>Markdown Studio</title>
</head>
<body>
<div id="toolbar">
  <button data-cmd="bold" title="Bold (Ctrl+B)"><b>B</b></button>
  <button data-cmd="italic" title="Italic (Ctrl+I)"><i>I</i></button>
  <button data-cmd="strike" title="Strikethrough (Ctrl+Shift+X)"><s>S</s></button>
  <button data-cmd="code" title="Inline code (Ctrl+E)">&lt;/&gt;</button>
  <span class="sep"></span>
  <button data-cmd="h1" title="Heading 1 (Ctrl+Alt+1)">H1</button>
  <button data-cmd="h2" title="Heading 2 (Ctrl+Alt+2)">H2</button>
  <button data-cmd="h3" title="Heading 3 (Ctrl+Alt+3)">H3</button>
  <button data-cmd="p" title="Paragraph (Ctrl+Alt+0)">¶</button>
  <span class="sep"></span>
  <button data-cmd="ul" title="Bulleted list (Ctrl+Shift+8)">• List</button>
  <button data-cmd="ol" title="Numbered list (Ctrl+Shift+7)">1. List</button>
  <button data-cmd="quote" title="Quote">❝</button>
  <button data-cmd="pre" title="Code block">{ }</button>
  <button data-cmd="hr" title="Horizontal rule">―</button>
  <span class="sep"></span>
  <button data-cmd="link" title="Link (Ctrl+K)">Link</button>
  <button data-cmd="table" title="Insert table">Table</button>
  <span class="sep table-only"></span>
  <button data-cmd="rowAdd" class="table-only" title="Insert row below">+Row</button>
  <button data-cmd="rowDel" class="table-only" title="Delete row">−Row</button>
  <button data-cmd="colAdd" class="table-only" title="Insert column right">+Col</button>
  <button data-cmd="colDel" class="table-only" title="Delete column">−Col</button>
  <span class="spacer"></span>
  <span id="modes">
    <button type="button" data-mode="preview" class="active" title="Rendered preview">Preview</button>
    <button type="button" data-mode="edit" title="Edit in place">Edit</button>
    <button type="button" data-mode="source" title="Open the file in the plain text editor (Ctrl+Shift+M)">Source</button>
  </span>
</div>
<div id="wysiwyg" contenteditable="false" spellcheck="true"></div>
<textarea id="source" spellcheck="false" hidden></textarea>
<script nonce="${nonce}" src="${uri('vendor', 'marked.js')}"></script>
<script nonce="${nonce}" src="${uri('vendor', 'turndown.js')}"></script>
<script nonce="${nonce}" src="${uri('vendor', 'turndown-plugin-gfm.js')}"></script>
<script nonce="${nonce}" src="${uri('editor.js')}"></script>
</body>
</html>`;
  }
}

const safeDecode = (s) => {
  try { return decodeURIComponent(s); } catch (_) { return s; }
};

async function exists(uri) {
  try { return await vscode.workspace.fs.stat(uri); } catch (_) { return null; }
}

/** Open a link clicked in the webview: web/mail links externally, everything else as a file. */
async function openLink(document, rawHref) {
  const href = String(rawHref || '').trim();
  if (!href || href.startsWith('#')) return;

  // URL with a scheme (a single letter followed by ":" is a Windows drive, not a scheme)
  const scheme = /^([a-z][a-z0-9+.-]+):/i.exec(href);
  if (scheme) {
    const name = scheme[1].toLowerCase();
    if (name === 'file') {
      await openFile(vscode.Uri.parse(href), '');
    } else if (['http', 'https', 'mailto', 'tel', 'vscode', 'vscode-insiders', 'cursor'].includes(name)) {
      await vscode.env.openExternal(vscode.Uri.parse(href));
    } else {
      vscode.window.showWarningMessage(`Markdown Studio: links of type "${name}:" are not supported.`);
    }
    return;
  }
  if (href.startsWith('//')) {
    await vscode.env.openExternal(vscode.Uri.parse('https:' + href));
    return;
  }

  // File path (relative to the document, absolute, or workspace-rooted)
  const hashAt = href.indexOf('#');
  const fragment = hashAt >= 0 ? href.slice(hashAt + 1) : '';
  const pathPart = safeDecode((hashAt >= 0 ? href.slice(0, hashAt) : href).split('?')[0]);
  if (!pathPart) return;

  const candidates = [];
  if (/^[a-z]:[\\/]/i.test(pathPart)) {
    candidates.push(vscode.Uri.file(pathPart));
  } else if (pathPart.startsWith('/') || pathPart.startsWith('\\')) {
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    if (folder) candidates.push(vscode.Uri.joinPath(folder.uri, pathPart));
    candidates.push(vscode.Uri.file(pathPart));
  } else {
    candidates.push(vscode.Uri.joinPath(document.uri, '..', pathPart.replace(/\\/g, '/')));
  }

  for (const uri of candidates) {
    if (await exists(uri)) {
      await openFile(uri, fragment);
      return;
    }
  }
  vscode.window.showWarningMessage(`Markdown Studio: cannot find "${pathPart}".`);
}

async function openFile(uri, fragment) {
  const stat = await exists(uri);
  if (stat && (stat.type & vscode.FileType.Directory)) {
    await vscode.commands.executeCommand('revealInExplorer', uri);
    return;
  }
  const line = /^L(\d+)(?:C(\d+))?/i.exec(fragment || '');
  const options = {};
  if (line) {
    const pos = new vscode.Position(Math.max(0, Number(line[1]) - 1), Math.max(0, Number(line[2] || 1) - 1));
    options.selection = new vscode.Range(pos, pos);
  }
  await vscode.commands.executeCommand('vscode.open', uri, options);
}

function activate(context) {
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(VIEW_TYPE, new MarkdownEditorProvider(context), {
      webviewOptions: { retainContextWhenHidden: true, enableFindWidget: true },
      supportsMultipleEditorsPerDocument: false
    }),
    vscode.commands.registerCommand('markdownEditor.openPreview', () => switchActiveTab(VIEW_TYPE)),
    vscode.commands.registerCommand('markdownEditor.openSource', () => switchActiveTab('default'))
  );
}

/** Re-open the active tab's file with another editor, replacing the tab. */
async function switchActiveTab(viewType) {
  const group = vscode.window.tabGroups.activeTabGroup;
  const tab = group.activeTab;
  const input = tab && tab.input;
  const uri = input && input.uri;
  if (!uri) return;
  const alreadyThere =
    (viewType === 'default' && input instanceof vscode.TabInputText) ||
    (viewType === VIEW_TYPE && input instanceof vscode.TabInputCustom && input.viewType === VIEW_TYPE);
  if (alreadyThere) return;
  await vscode.commands.executeCommand('vscode.openWith', uri, viewType, {
    viewColumn: group.viewColumn,
    preview: false
  });
  await vscode.window.tabGroups.close(tab);
}

function deactivate() {}

module.exports = { activate, deactivate };
