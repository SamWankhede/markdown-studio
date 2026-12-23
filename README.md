# Markdown Studio

Markdown Studio opens `.md` and `.markdown` files in a full-width rendered view and lets you edit them in place. Edits are written to the same file/document, so undo, save, dirty state and Git all work as usual.

## Features

- **Preview** (default): rendered Markdown, read-only, so viewing never rewrites the file.
- **Edit**: WYSIWYG editing with a formatting toolbar (bold, italic, strikethrough, inline code, H1–H3, paragraph, bulleted and numbered lists, quote, code block, horizontal rule, link, table).
- **Source**: opens the file in VS Code's regular text editor in the same tab.
- Table editing: type directly in cells; with the caret in a table, **+Row / −Row / +Col / −Col** appear in the toolbar.
- Cut, copy and paste from the keyboard or the right-click menu; pasted Markdown is rendered, or paste it as plain text.
- Undo and redo, including table changes and checkboxes.
- Keyboard shortcuts for formatting, headings, lists and list indentation, plus find in the rendered view.
- Task-list checkboxes (tick them in Edit mode), tables, images (relative paths resolve against the document), and YAML front matter shown as a block.
- Links: single-click in Preview (middle-click also works); Ctrl/Cmd+click in Edit. `#anchor` links scroll within the document, `.md`/file links open the target file, and web/mail links open externally.
- Edits made in another editor for the same file sync back into the view live.

## Keyboard and mouse

On macOS, use Cmd instead of Ctrl. Formatting shortcuts apply in Edit mode.

| Action | Shortcut |
| --- | --- |
| Open Source | `Ctrl+Shift+M` |
| Enter Edit mode | Double-click in Preview |
| Undo / redo | `Ctrl+Z` / `Ctrl+Y` or `Ctrl+Shift+Z` |
| Cut / copy / paste | `Ctrl+X` / `Ctrl+C` / `Ctrl+V`, or right-click (pasted Markdown is rendered) |
| Paste as plain text | `Ctrl+Shift+V` |
| Select all | `Ctrl+A` |
| Find | `Ctrl+F` |
| Save | `Ctrl+S` |
| Bold / italic / underline | `Ctrl+B` / `Ctrl+I` / `Ctrl+U` |
| Strikethrough | `Ctrl+Shift+X` |
| Inline code | `Ctrl+E` |
| Insert or edit link | `Ctrl+K` |
| Heading 1 / 2 / 3, paragraph | `Ctrl+Alt+1` / `2` / `3`, `Ctrl+Alt+0` |
| Numbered / bulleted list | `Ctrl+Shift+7` / `Ctrl+Shift+8` |
| Indent / outdent list item | `Tab` / `Shift+Tab` |
| Next / previous table cell | `Tab` / `Shift+Tab` (adds a row after the last cell) |
| Table cell below | `Enter` (adds a row at the end) |
| Indent in a code block | `Tab` (inserts two spaces) |

## Commands

Open the Command Palette (`Ctrl+Shift+P`) and run:

- **Markdown Studio: Preview**: switches the active tab back to the rendered view.
- **Markdown Studio: Source**: opens the active file in the plain text editor.

## Installation

Markdown Studio is set as the default editor for `*.md` and `*.markdown` files.

1. Build the package, or use the included `markdown-studio-1.0.0.vsix`.
2. Install it:
   - Command line: `code --install-extension markdown-studio-1.0.0.vsix` (or `cursor --install-extension ...` in Cursor).
   - Or in the Extensions view, choose **...** → **Install from VSIX...**.

Requires VS Code (or Cursor) `^1.80.0`.

## Development

```bash
npm install          # install dependencies
npm run vendor       # copy browser builds of marked and turndown into media/vendor
npm run package      # vendor + build markdown-studio-<version>.vsix
```

Run the extension from source by opening the folder in VS Code and pressing `F5`.

Project layout:

- `src/extension.js`: activation, custom editor provider, link handling, and the Source/Preview commands.
- `media/editor.js`, `media/editor.css`: the webview UI (toolbar, WYSIWYG editing, source mode).
- `media/vendor/`: generated browser builds of `marked`, `turndown`, and `turndown-plugin-gfm`.
- `scripts/copy-vendor.js`: copies the vendor files from `node_modules`.

## Notes

When you edit in Edit mode, the Markdown is regenerated from the rendered content, so formatting style may be normalized (for example, `*` bullets become `-`). Files you don't touch are never rewritten.

## Repository

https://github.com/SamWankhede/markdown-studio

## License

MIT
