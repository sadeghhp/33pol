#!/usr/bin/env node
/** Fails fast when integration tests would 404 hashed admin bundles. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const adminDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/33pol.App/wwwroot/admin');
const index = path.join(adminDir, 'index.html');

if (!fs.existsSync(index)) {
  console.error(
    '::error::Missing built admin assets. Run: cd src/33pol.Admin.Web && npm ci && npm run build',
  );
  process.exit(1);
}

const html = fs.readFileSync(index, 'utf8');
if (!html.includes('/admin/assets/index-') && !html.includes('assets/index-')) {
  console.error('::error::index.html does not reference a hashed main bundle');
  process.exit(1);
}

// The console is served with `style-src 'self'`. Solid writes a static `style={{…}}` into the
// template HTML, where the browser refuses it without failing anything: the element just loses
// the style. Table columns lost their widths that way, so a build that has one is rejected.
const assetsDir = path.join(adminDir, 'assets');
const inlineStyles = [];
for (const name of fs.existsSync(assetsDir) ? fs.readdirSync(assetsDir) : []) {
  if (!name.endsWith('.js')) continue;
  const js = fs.readFileSync(path.join(assetsDir, name), 'utf8');
  for (const match of js.matchAll(/<[a-z][^<>`]* style=[^<>` ]*/g)) {
    inlineStyles.push(`${name}: ${match[0].slice(0, 80)}`);
  }
}
if (inlineStyles.length > 0) {
  console.error(
    '::error::Inline style attributes in the admin bundle are blocked by the console CSP. ' +
      'Use a class in app.css instead:\n' +
      inlineStyles.slice(0, 10).join('\n'),
  );
  process.exit(1);
}

console.log('Admin assets present at', adminDir);
