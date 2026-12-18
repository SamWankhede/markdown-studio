# Markdown Studio

Opens `.md` / `.markdown` files directly in a WYSIWYG editor and edits them in place — changes are written to the same file/document, so undo, save, dirty state and Git all work as usual.

- Formatting toolbar (bold, italic, strike, code, headings, lists, quote, code block, link, table, rule)
- Task-list checkboxes, tables, images (relative paths resolve), YAML front matter
- Toggle **Source / Visual** with the toolbar button or `Ctrl+Shift+M`
- `Ctrl+K` link, `Ctrl+B` / `Ctrl+I` bold/italic, `Ctrl+E` inline code, `Ctrl+Click` opens a link
- Edits in other editors of the same file sync back live
- "Markdown Studio: Open as Plain Text" opens the regular text editor

Note: when you edit in Visual mode, Markdown is regenerated from the rendered content, so formatting style may be normalized (e.g. `*` bullets become `-`). Files you don't touch are never rewritten.
