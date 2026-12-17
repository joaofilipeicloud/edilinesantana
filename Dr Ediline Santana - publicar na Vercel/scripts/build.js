const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const output = path.join(root, 'dist');
const origin = (process.env.PUBLIC_SITE_URL || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : 'https://example.invalid')).replace(/\/$/, '');

fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(path.join(output, 'assets'), { recursive: true });
fs.copyFileSync(path.join(root, 'index.html'), path.join(output, 'index.html'));
fs.copyFileSync(path.join(root, 'assets', 'ediline-santana.png'), path.join(output, 'assets', 'ediline-santana.png'));
fs.writeFileSync(path.join(output, 'index.html'), fs.readFileSync(path.join(output, 'index.html'), 'utf8').replaceAll('__SITE_ORIGIN__', origin));
fs.writeFileSync(path.join(output, 'robots.txt'), `User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: ${origin}/sitemap.xml\n`);
