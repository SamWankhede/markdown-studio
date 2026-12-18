// Copies browser builds of the webview dependencies into media/vendor.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'media', 'vendor');
fs.mkdirSync(out, { recursive: true });

const nm = (...p) => path.join(root, 'node_modules', ...p);

fs.copyFileSync(nm('marked', 'lib', 'marked.umd.js'), path.join(out, 'marked.js'));
fs.copyFileSync(nm('turndown', 'lib', 'turndown.umd.js'), path.join(out, 'turndown.js'));

// The GFM plugin only ships CommonJS; wrap it so it exposes a global.
const gfm = fs.readFileSync(nm('turndown-plugin-gfm', 'lib', 'turndown-plugin-gfm.browser.cjs.js'), 'utf8');
fs.writeFileSync(
  path.join(out, 'turndown-plugin-gfm.js'),
  `(function(){var exports={};var module={exports:exports};\n${gfm}\nwindow.turndownPluginGfm=exports;})();\n`
);
console.log('Vendor files copied to', out);
