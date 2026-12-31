import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const template = fs.readFileSync(path.join(root, 'src/template.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'src/style.css'), 'utf8');

const result = await build({
  entryPoints: [path.join(root, 'src/main.js')],
  bundle: true,
  format: 'iife',
  minify: true,
  target: ['es2020'],
  legalComments: 'eof',
  write: false
});

const js = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const html = template
  .replace('/*__INLINE_CSS__*/', () => css)
  .replace('/*__INLINE_JS__*/', () => js)
  .replace(/\r\n/g, '\n');

if (html.includes('__INLINE_')) throw new Error('模板占位符未被完全替换');

const repoHtml = path.join(root, 'index.html');
const localHtml = path.resolve(root, '..', 'littoral-lab.html');
fs.writeFileSync(repoHtml, html, 'utf8');
fs.writeFileSync(localHtml, html, 'utf8');
console.log(`Built ${repoHtml} and ${localHtml} (${(Buffer.byteLength(html) / 1024).toFixed(1)} KB)`);
