// End-to-end headless Chromium verification for the embedded Human Design chart reader
// on dist/human-design.html and dist/hd/embed.html (zero npm dependencies; uses CDP).
// Run: TMPDIR=/tmp XDG_RUNTIME_DIR=/tmp node test/verify-hd-reader.mjs
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const CHROMIUM = process.env.CHROMIUM || '/usr/bin/chromium';
const EXPECTED_BOOK = 'https://calendly.com/astrafox/human-design';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1. Build site fresh.
const build = spawnSync(process.execPath, ['build.mjs'], { encoding: 'utf8' });
if (build.status !== 0) {
  console.error('build.mjs failed:\n', build.stderr || build.stdout);
  process.exit(1);
}
const dist = path.resolve('dist');
for (const reqFile of ['human-design.html', 'hd/hd-reader.js', 'hd/places.json', 'hd/embed.html', 'hd/index.html']) {
  if (!fs.existsSync(path.join(dist, reqFile))) {
    console.error(`Missing built asset: dist/${reqFile}`);
    process.exit(1);
  }
}

// 2. Serve dist/ locally.
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
};
const localReqs = [];
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  localReqs.push(u.pathname + u.search);
  let p = path.normalize(u.pathname).replace(/^([/\\])+/, '');
  if (!p || p.endsWith('/')) p = path.join(p, 'index.html');
  const f = path.join(dist, p);
  if (!f.startsWith(dist) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    res.writeHead(404);
    return res.end('not found');
  }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

// 3. Launch headless Chromium over CDP.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jpc-hd-'));
const profile = path.join(tmp, 'profile');
const chrome = spawn(CHROMIUM, [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-extensions',
  '--hide-scrollbars', 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
let chromeErr = '';
chrome.stderr.on('data', (d) => { chromeErr += d; });
let port;
for (let i = 0; i < 100 && !port; i++) {
  await sleep(100);
  try { port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch {}
}
if (!port) {
  console.error('Chromium did not start:', chromeErr.slice(-1500));
  server.close();
  process.exit(1);
}

const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
const ws = new WebSocket(webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let nextId = 0;
const pending = new Map();
const listeners = new Set();
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) {
    const { res, rej } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
  } else {
    for (const l of listeners) l(msg);
  }
};
const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
  const id = ++nextId;
  pending.set(id, { res, rej });
  ws.send(JSON.stringify({ id, method, params, sessionId }));
});

const VIEWPORTS = {
  desktop: { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false },
  mobile: { width: 390, height: 844, deviceScaleFactor: 3, mobile: true },
};

let failures = 0;
async function checkPage(label, urlPath, vpName, { strictNoThirdParty }) {
  const vp = VIEWPORTS[vpName];
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const errors = [];
  const externalUrls = [];

  const onEvent = (m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Runtime.exceptionThrown') errors.push('exception: ' + (m.params.exceptionDetails.text || 'unknown'));
    if (m.method === 'Console.messageAdded' && m.params.message.level === 'error') {
      const txt = m.params.message.text || '';
      // Ignore blocked third-party asset messages when we intentionally abort external hosts offline.
      if (!/ERR_BLOCKED_BY_CLIENT|Failed to load resource/.test(txt)) errors.push('console: ' + txt);
    }
    if (m.method === 'Fetch.requestPaused') {
      const reqUrl = m.params.request.url;
      if (reqUrl.startsWith(ORIGIN) || reqUrl.startsWith('data:')) {
        send('Fetch.continueRequest', { requestId: m.params.requestId }, sessionId).catch(() => {});
      } else {
        externalUrls.push(reqUrl);
        send('Fetch.failRequest', { requestId: m.params.requestId, errorReason: 'BlockedByClient' }, sessionId).catch(() => {});
      }
    }
  };
  listeners.add(onEvent);

  try {
    await send('Page.enable', {}, sessionId);
    await send('Runtime.enable', {}, sessionId);
    await send('Console.enable', {}, sessionId);
    await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId);
    await send('Emulation.setDeviceMetricsOverride', vp, sessionId);

    const loaded = new Promise((r) => {
      const h = (m) => {
        if (m.sessionId === sessionId && m.method === 'Page.loadEventFired') {
          listeners.delete(h);
          r();
        }
      };
      listeners.add(h);
    });
    await send('Page.navigate', { url: `${ORIGIN}${urlPath}` }, sessionId);
    await loaded;
    await sleep(350);

    const evalJs = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval error');
      return r.result.value;
    };

    // Check widget presence & initial overflow.
    const init = await evalJs(`(() => {
      const host = document.querySelector('hd-reader');
      const root = host && host.shadowRoot;
      const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;
      return {
        hasHost: Boolean(host),
        hasShadow: Boolean(root),
        hasForm: Boolean(root && root.querySelector('form')),
        overflow,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      };
    })()`);
    if (!init.hasHost || !init.hasShadow || !init.hasForm) errors.push('hd-reader did not mount form');
    if (init.overflow) errors.push(`initial horizontal overflow (${init.scrollWidth} > ${init.innerWidth})`);

    // Empty-form validation.
    const emptyErr = await evalJs(`(() => {
      const root = document.querySelector('hd-reader').shadowRoot;
      root.querySelector('button[type=submit]').click();
      return root.querySelector('.err').textContent.trim();
    })()`);
    if (!emptyErr) errors.push('empty submit showed no validation error');

    // Fill Steve Jobs reference chart: 1955-02-24 19:15 San Francisco.
    const chartRes = await evalJs(`(async () => {
      const root = document.querySelector('hd-reader').shadowRoot;
      const form = root.querySelector('form');
      form.date.value = '1955-02-24';
      form.time.value = '19:15';
      const place = form.place;
      place.dispatchEvent(new FocusEvent('focus'));
      await new Promise((r) => setTimeout(r, 250));
      place.value = 'San Fran';
      place.dispatchEvent(new Event('input', { bubbles: true }));
      for (let i = 0; i < 40; i++) {
        const opt = root.querySelector('.sugg li[role=option]');
        if (opt) {
          opt.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      const chosen = root.querySelector('.chosen').textContent.trim();
      form.querySelector('button[type=submit]').click();
      await new Promise((r) => setTimeout(r, 200));
      const facts = [...root.querySelectorAll('.fact')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim());
      const cta = root.querySelector('a.cta');
      const svgGates = root.querySelectorAll('svg .gate, svg [data-gate], svg text').length;
      const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;
      return {
        chosen,
        facts,
        ctaHref: cta ? cta.getAttribute('href') : null,
        hasSvg: Boolean(root.querySelector('svg')),
        svgGates,
        overflow,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      };
    })()`);

    if (!chartRes.chosen.includes('America/Los_Angeles')) errors.push(`place pick failed: "${chartRes.chosen}"`);
    const factsJoined = chartRes.facts.join(' | ');
    for (const expected of ['Generator', 'Emotional', '6/3', 'Split Definition']) {
      if (!factsJoined.includes(expected)) errors.push(`missing expected chart fact "${expected}" in "${factsJoined}"`);
    }
    if (!chartRes.hasSvg || chartRes.svgGates < 64) errors.push(`bodygraph SVG incomplete (gates=${chartRes.svgGates})`);
    if (chartRes.ctaHref !== EXPECTED_BOOK) errors.push(`unexpected booking href "${chartRes.ctaHref}" (want "${EXPECTED_BOOK}")`);
    if (chartRes.overflow) errors.push(`chart horizontal overflow (${chartRes.scrollWidth} > ${chartRes.innerWidth})`);

    // Reset with "Read another chart".
    const resetOk = await evalJs(`(() => {
      const root = document.querySelector('hd-reader').shadowRoot;
      root.querySelector('.again').click();
      return Boolean(root.querySelector('form'));
    })()`);
    if (!resetOk) errors.push('Read another chart did not restore form');

    // Privacy check: no request URL should contain birth data, and embed.html must make 0 external requests.
    for (const u of [...localReqs, ...externalUrls]) {
      if (/1955|19:15|San%20Fran|San\+Fran/i.test(u)) errors.push(`birth data leaked in request URL: ${u}`);
    }
    if (strictNoThirdParty && externalUrls.length > 0) {
      errors.push(`unexpected third-party requests on embed.html: ${externalUrls.join(', ')}`);
    }

    if (errors.length) {
      failures++;
      console.error(`FAIL ${label} ${vpName}: ${errors.join('; ')}`);
    } else {
      console.log(`ok   ${label} ${vpName} (${vp.width}x${vp.height}) — Generator 6/3 Emotional, booking CTA verified, 0 errors`);
    }
  } finally {
    listeners.delete(onEvent);
    await send('Target.closeTarget', { targetId }).catch(() => {});
  }
}

try {
  await checkPage('human-design.html', '/human-design.html', 'desktop', { strictNoThirdParty: false });
  await checkPage('human-design.html', '/human-design.html', 'mobile', { strictNoThirdParty: false });
  await checkPage('hd/embed.html', `/hd/embed.html?book=${encodeURIComponent(EXPECTED_BOOK)}`, 'desktop', { strictNoThirdParty: true });
  await checkPage('hd/embed.html', `/hd/embed.html?book=${encodeURIComponent(EXPECTED_BOOK)}`, 'mobile', { strictNoThirdParty: true });
} finally {
  ws.close();
  chrome.kill();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

if (failures > 0) process.exit(1);
console.log('All joyfulpurposecoaching.com HD reader checks passed.');
