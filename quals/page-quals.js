// Quals for the page: the REAL index.html in headless Chrome, at its
// real address, with every network request intercepted. Requests to
// the API are answered by the REAL apps-script/Code.gs running on the
// fake spreadsheet (fake-gas.js), so the page and the server are held
// to each other, not to a mock of each other. No request leaves the
// machine.
//
// Every qual starts ex nihilo (a new spreadsheet, a browser profile
// with nothing in it) and is framed as a bug report would be:
// replicata (the steps), expectata (what should happen). A failure
// prints the resultata.
//
// The quals don't pin the page's words. Copy is the humans' to edit:
// where a qual needs a string it reads it out of the page (REC, the
// answer key), and otherwise it asserts on structure.
//
// Screenshots land in quals/screenshots/ (gitignored) for eyeballing.
//
// Run: node quals/page-quals.js   (needs Chrome or Chromium installed)
'use strict';
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const puppeteer = require('puppeteer-core');
const makeGas = require('./fake-gas');

const REPO = path.join(__dirname, '..');
const SHOTS = path.join(__dirname, 'screenshots');
const SITE = 'https://tricksy.dreev.es/';
const CHROME = require('../chrome');
const DESKTOP = { width: 1200, height: 900 };
// (isMobile: the browser behaves as a phone's does, with a layout
// viewport that grows to fit content that is too wide for it)
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2,
                hasTouch: true, isMobile: true };

let passed = 0;
function ok(cond, label) {
  if (!cond) { console.error('FAIL: ' + label); process.exit(1); }
  passed++;
}
// expectata vs resultata, compared as JSON
function same(got, want, label) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  ok(g === w, label + '\n  expected: ' + w + '\n  got:      ' + g);
}

// What the quals read out of the page's source rather than pin
const HTML = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
const lift = (re, what) => {
  const m = HTML.match(re);
  ok(m !== null, 'index.html declares ' + what);
  return m[1];
};
// the Apps Script web app's address
const API = lift(/const API="(https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec)"/,
                 'const API="https://script.google.com/macros/s/.../exec"');
// the record-status messages shown after the reveal
const REC = vm.runInNewContext('(' + lift(/const REC=(\{[\s\S]*?\});/,
                                          'const REC={...}') + ')');
// the answer key: which poem is the AI's, and the two bylines
const KEY = vm.runInNewContext('(' + lift(/const KEY=(\{[^}]*\});/,
                                          'const KEY={...}') + ')');
// the spreadsheet whose pulse the page takes, and how often it does
const SHEET = lift(/const SHEET="([\w-]+)"/, 'const SHEET="<spreadsheet id>"');
const POLL_MS = Number(lift(/const POLL_MS=(\d+);/,
                            'const POLL_MS=<milliseconds>;'));
// how wide the page must be for the legend to stand beside the square
const ROOMY = Number(lift(/@media\(min-width:(\d+)px\)\{\.legend\{/,
                          '@media(min-width:<pixels>px){.legend{...}}'));
// [SEC] the secret word. The page's address with "?" and the word
// appended is the secret address, which skips the test and shows the
// results. (Never write the word in a reply: see AGENTS.md.)
const SKIP = lift(/const SKIP=location\.search==="\?(\w+)";/,
                  'const SKIP=location.search==="?<word>";');
// [HSH] dreev's public key, which the page hushes (encrypts) emails
// with. See hush in index.html.
const HUSHKEY = lift(/const HUSHKEY="([A-Za-z0-9+/=]*)";/,
                     'const HUSHKEY="<base64 of the key\'s SPKI form>";');
// ...and a key pair of the quals' own, made by the script that makes
// dreev's (hushkey.js). The page is served with this public key in
// place of dreev's, and nothing else changed, so that the quals can
// read what the page hushes.
const TESTKEY = (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tricksy-quals-'));
  const file = path.join(dir, 'hush.pem');
  const pub = execFileSync(process.execPath,
                           [path.join(REPO, 'hushkey.js'), file],
                           { encoding: 'utf8' }).trim();
  const priv = fs.readFileSync(file);
  fs.rmSync(dir, { recursive: true });
  return { pub, priv };
})();
const SERVED = HTML.replace('const HUSHKEY="' + HUSHKEY + '";',
                            () => 'const HUSHKEY="' + TESTKEY.pub + '";');
ok(SERVED !== HTML, 'the page is served with the quals\' public key in'
   + ' place of dreev\'s');
// hushOf(text): text hushed under the quals' key as the page first did
// it, without the newline it now puts after the text (for the guesses a
// qual seeds the sheet with). unhushed(hush): what unhush.js reads out
// of a hush with the quals' private key.
const hushOf = (text) => crypto.publicEncrypt({
  key: crypto.createPublicKey({ key: Buffer.from(TESTKEY.pub, 'base64'),
                                format: 'der', type: 'spki' }),
  padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256',
}, Buffer.from(text, 'utf8')).toString('base64');
const unhushed = (hush) => require('../unhush').unhush(hush, TESTKEY.priv);

// The static files the page's <head> points at, by address
const STATIC = Object.fromEntries([
  ['favicon.ico', 'image/x-icon'], ['favicon.svg', 'image/svg+xml'],
  ['apple-touch-icon.png', 'image/png'], ['preview.png', 'image/png'],
].map(([file, type]) => [SITE + file, { file, type }]));
// [ACC] The accuracy points the page shows for a guess: 1000 for
// exactly right, 0 for 50% on both poems, -3000 for exactly wrong. That
// is 1000 minus a fifth of the two squared errors (each in whole
// percent), rounded.
const accuracy = (g) => Math.round(1000
  - ((g.apai - (KEY.ai === 'A' ? 100 : 0)) ** 2
     + (g.bpai - (KEY.ai === 'B' ? 100 : 0)) ** 2) / 5);
// where reality is on the square: the chances [A, B] of the true corner
const TRUE = [KEY.ai === 'A' ? 100 : 0, KEY.ai === 'B' ? 100 : 0];
// ...and the order the table of guesses opens in: most points first,
// ties in order of arrival
const ranked = (guesses) => guesses.slice()
  .sort((p, q) => accuracy(q) - accuracy(p));
// the certainty in a chance of being AI: how far it leans, either way
const sure = (p) => Math.max(p, 100 - p);
// What a row of the table says about its guess: a verdict and a
// certainty for each poem, in small letters. A guess exactly on the
// fence has no verdict.
const told = (r) => [r[1], String(parseInt(r[2], 10)),
                     r[3], String(parseInt(r[4], 10))]
  .map((c) => c.toLowerCase());
const due = (g) => [g.apai, g.bpai].flatMap((p) =>
  (p === 50 ? ['', '50'] : call(p).map((c) => c.toLowerCase())));

// How a chance of being AI should read: the verdict it leans toward and
// the certainty, as [word, number], or 50/50 on the fence. And the same
// read back off a sentence the page wrote.
const call = (p) => (p === 50 ? ['50/50']
  : [p > 50 ? 'AI' : 'human', String(Math.max(p, 100 - p))]);
const reads = (sentence) => (/50\/50/.test(sentence) ? ['50/50']
  : (sentence.match(/\b(AI|human)\b.*?(\d+)%/) || []).slice(1));

// WCAG's contrast ratio between two [r, g, b] colors
const luminance = (rgb) => rgb.map((c) => c / 255)
  .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const rgbs = (css) => (css.match(/rgba?\([^)]*\)/g) || [])
  .map((c) => c.match(/[\d.]+/g).slice(0, 3).map(Number));

const defer = () => {
  let go;
  const p = new Promise((r) => { go = r; });
  return { p, go };
};
const uuid = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
// What crypto.randomUUID() mints, and so what a dvid looks like: a
// lowercase version-4 uuid
const DVID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// A WORLD is one qual's universe: a spreadsheet behind the real
// Code.gs, and the weather between it and the page. net[method] is how
// the API answers: 'ok' (Code.gs replies), 'bounce' (Google's relay
// serves its HTML "Page Not Found" instead), 'down' (the wire is
// dead). hold[method], when set, is a promise the answer waits on.
// net.PULSE is how the sheet's public CSV face answers the page's
// pulse: 'ok' (the count of guesses), 'unshared' (the 401 login page a
// sheet shared with nobody gives curl), 'down' (the fetch fails, which
// is also what Chrome makes of an unshared sheet: Google redirects it
// to a login page it may not read). pulses lists each pulse's
// address, warnings what the page told the console. tick is how long
// the page's poll period lasts in this world: the real POLL_MS, unless
// a qual about polling squeezes it. tz is the time zone the browser
// reports. wire is every request the page made, as its address and
// body.
function makeWorld() {
  const gas = makeGas();
  return { gas, net: { GET: 'ok', POST: 'ok', PULSE: 'ok' },
           hold: { GET: null, POST: null },
           calls: [], pulses: [], warnings: [], strays: [], preflights: 0,
           wire: [], tick: POLL_MS, tz: 'America/New_York' };
}
const sheetRows = (world) => world.gas.__ss.sheets.guesses.cells.slice(1);
// (a seeded guess comes from a browser in Vienna, and gave no email,
// unless it says otherwise)
const seed = (world, guesses) => guesses.forEach((g) => {
  const res = JSON.parse(world.gas.doPost({ postData: { contents:
    JSON.stringify(Object.assign({ dvtz: 'Europe/Vienna', hush: hushOf('') },
                                 g)) } }).body);
  ok(res.error === undefined, 'seeding ' + JSON.stringify(g) + ' works; got '
     + JSON.stringify(res));
});

let browser;
// (at: the address the visitor opens: the page itself, unless a qual
// says otherwise)
async function openPage(world, profile, viewport = DESKTOP, at = SITE) {
  const page = await profile.newPage();
  await page.setViewport(viewport);
  await page.emulateTimezone(world.tz);
  page.on('pageerror', (err) => world.strays.push('page error: ' + err));
  page.on('console', (msg) => {
    if (/^warn/.test(msg.type())) world.warnings.push(msg.text());
  });
  // For the quals' use inside the page: the two reds that LLM-written
  // text wears, [on paper, on the desk]. Each is read off a probe put
  // where such text would sit, so that it leans on no line of the page.
  await page.evaluateOnNewDocument(() => {
    window.llmReds = () => [document.body, document.getElementById('guess')]
      .map((home) => {
        const probe = home.appendChild(document.createElement('span'));
        probe.className = 'llm';
        const red = getComputedStyle(probe).color;
        probe.remove();
        return red;
      });
  });
  await page.evaluateOnNewDocument((ms, tick) => {
    const real = window.setInterval;
    window.setInterval = (f, t, ...rest) =>
      real(f, t === ms ? tick : t, ...rest);
  }, POLL_MS, world.tick);
  await page.setRequestInterception(true);
  page.on('request', async (req) => {
    const url = req.url();
    const method = req.method();
    world.wire.push(url + ' ' + (req.postData() || ''));
    if (url === SITE || url === SITE + '?' + SKIP) {
      return req.respond({ status: 200,
        contentType: 'text/html; charset=utf-8', body: SERVED });
    }
    if (STATIC[url]) {
      return req.respond({ status: 200, contentType: STATIC[url].type,
        body: fs.readFileSync(path.join(REPO, STATIC[url].file)) });
    }
    if (url.startsWith('https://fonts.googleapis.com/css2?')) {
      return req.respond({ status: 200, contentType: 'text/css', body: '' });
    }
    if (url === API && method === 'OPTIONS') {
      world.preflights++;
      return req.respond({ status: 405 });
    }
    if (url === API && (method === 'GET' || method === 'POST')) {
      const call = { method, body: req.postData(),
                     type: req.headers()['content-type'] };
      world.calls.push(call);
      if (world.hold[method]) await world.hold[method].p;
      const how = world.net[method];
      if (how === 'down') return req.abort('failed');
      // (the real bounce is readable cross-origin: tauction's page saw
      // its HTML, so it carries the same CORS header a real reply does)
      const cors = { 'access-control-allow-origin': '*' };
      if (how === 'bounce') {
        return req.respond({ status: 404, contentType: 'text/html',
          headers: cors,
          body: '<!DOCTYPE html><html><body>Page Not Found</body></html>' });
      }
      const out = method === 'GET'
        ? world.gas.doGet({ parameter: {} })
        : world.gas.doPost({ postData: { contents: call.body } });
      return req.respond({ status: 200, contentType: out.mime,
        headers: cors, body: out.body });
    }
    // The sheet's public CSV face, asked for the count of guesses.
    // Its shapes were pinned by curl against the real endpoint on
    // 2026-11-28: the heading alone for no rows, the heading and one
    // quoted number otherwise, and a 401 HTML login page for a sheet
    // shared with nobody. All of them carry the asker's origin in the
    // CORS header. (Chrome, asking for an unshared sheet from the
    // page's origin, was redirected to a login page and reported a
    // failed fetch: the 'down' case.)
    if (url.startsWith('https://docs.google.com/spreadsheets/d/')) {
      world.pulses.push(url);
      const how = world.net.PULSE;
      if (how === 'down') return req.abort('failed');
      const cors = { 'access-control-allow-origin': SITE.slice(0, -1) };
      if (how === 'unshared') {
        return req.respond({ status: 401, headers: cors,
          contentType: 'text/html; charset=utf-8',
          body: '<!DOCTYPE html><html><body>Sign in</body></html>' });
      }
      // (not counted as a check: how many pulses a qual sees varies)
      if (world.gas.__ss.sheets.guesses === undefined) {
        ok(false, 'a qual takes the pulse only of a sheet that has its'
           + ' guesses tab');
      }
      const n = sheetRows(world).length;
      return req.respond({ status: 200, headers: cors,
        contentType: 'text/csv; charset=utf-8',
        body: '"count dvid"' + (n > 0 ? '\n"' + n + '"' : '') });
    }
    world.strays.push(method + ' ' + url);
    return req.abort('failed');
  });
  await page.goto(at, { waitUntil: 'load' });
  return page;
}

// What a visitor could see or do right now
const snap = (page) => page.evaluate(() => {
  const $ = (i) => document.getElementById(i);
  const shown = (el) => !!el && el.getClientRects().length > 0;
  const text = (el) => (el ? el.textContent : null);
  return {
    snym: $('snym') ? { shown: shown($('snym')), disabled: $('snym').disabled,
                        value: $('snym').value } : null,
    email: $('email') ? { shown: shown($('email')),
                          disabled: $('email').disabled,
                          value: $('email').value } : null,
    lock: { shown: shown($('lock')), disabled: $('lock').disabled },
    hint: text($('hint')),
    consent: shown($('consent')) ? text($('consent')) : null,
    apai: parseFloat($('dot').style.left),
    bpai: parseFloat($('dot').style.bottom),
    lines: ['a', 'b'].map((x) => text($('s' + x)) + text($('e' + x))),
    postit: shown($('postit')),
    padDone: $('pad').classList.contains('done'),
    reveal: shown($('reveal')),
    fail: shown($('fail')), why: text($('why')),
    rec: text($('rec')),
    seals: ['A', 'B'].filter((x) => $('s' + x).classList.contains('on')),
    who: { A: text($('wA')), B: text($('wB')) },
    after: shown($('after')),
    // the tally: a summary line, then the table of guesses. A row is
    // one guess: its name first, its accuracy points last.
    summary: shown($('tally'))
      ? text(document.querySelector('#tally > p')) : null,
    heads: [...document.querySelectorAll('#tally thead th')]
      .map((th) => [th.textContent, th.getAttribute('aria-sort')]),
    table: [...document.querySelectorAll('#tally tbody tr')]
      .map((tr) => [...tr.cells].map((td) => td.textContent)),
    names: [...document.querySelectorAll('#tally tbody tr')]
      .map((tr) => tr.cells[0].firstChild.textContent),
    otherDots: $('others').children.length,
    scores: [...document.querySelectorAll('#tally tbody tr')]
      .map((tr) => Number(tr.cells[tr.cells.length - 1].textContent)),
    // this visitor's accuracy points: the last cell of her own row
    myScore: (() => {
      const own = document.querySelector('#tally tbody tr[aria-current="true"]');
      return own ? Number(own.cells[own.cells.length - 1].textContent) : null;
    })(),
    // the row under the table's body: the average guess
    foot: [...document.querySelectorAll('#tally tfoot tr')]
      .map((tr) => [...tr.cells].map((td) => td.textContent)),
    // which rows are marked as this visitor's own
    mine: [...document.querySelectorAll('#tally tbody tr')]
      .map((tr) => tr.getAttribute('aria-current') === 'true'),
    dvid: localStorage.getItem('tricksy-dvid'),
  };
});

// [PRO] Every first-person pronoun in the LLM-written text now showing,
// with the words around it. LLM-written text is the red text. The
// poems are exempt, and so are words it quotes from someone else
// (whatever sits inside curly quotation marks).
const firstPersons = (page) => page.evaluate(() => {
  const hue = (el) => getComputedStyle(el).color;
  const reds = new Set(window.llmReds());
  const walker = document.createTreeWalker(document.body,
                                           NodeFilter.SHOW_TEXT);
  const found = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!reds.has(hue(el)) || el.closest('.poem, script, style')
        || el.getClientRects().length === 0) continue;
    const own = n.textContent.replace(/“[^”]*”/g, ' ');
    // ("I" only as a capital; the rest in any case)
    for (const re of [/\bI\b/g,
      /\b(?:me|my|mine|myself|we|us|our|ours|ourselves|let[’']s)\b/gi]) {
      for (const hit of own.matchAll(re)) {
        found.push(hit[0] + ': ' + own.slice(Math.max(0, hit.index - 30),
                                            hit.index + 30).trim());
      }
    }
  }
  return found;
});

// [COR] How each corner label sits in its quadrant of the square: the
// lines it is written in (innerText keeps its <br>s) and the lines it
// takes on screen; whether it stays inside its quadrant, clear of the
// dashed lines; and how much of its room it fills, its room being half
// the square less its inset from the square's edge, taken on both sides.
const cornerFit = (page) => page.evaluate(() => {
  const pad = document.getElementById('pad').getBoundingClientRect();
  const [midX, midY] = [pad.left + pad.width / 2, pad.top + pad.height / 2];
  return [...document.querySelectorAll('#pad .corner')].map((el) => {
    const b = el.getBoundingClientRect();
    const left = b.left + b.right < 2 * midX;
    const top = b.top + b.bottom < 2 * midY;
    const range = document.createRange();
    range.selectNodeContents(el);
    const shown = new Set([...range.getClientRects()].filter((q) => q.width > 0)
      .map((q) => Math.round(q.top))).size;
    const outer = left ? b.left - pad.left : pad.right - b.right;
    return { text: el.innerText,
             lines: [el.innerText.split('\n').length, shown],
             inQuadrant: (left ? b.right <= midX : b.left >= midX)
               && (top ? b.bottom <= midY : b.top >= midY)
               && b.left >= pad.left && b.right <= pad.right
               && b.top >= pad.top && b.bottom <= pad.bottom,
             fill: +(b.width / (pad.width / 2 - 2 * outer)).toFixed(3) };
  });
});
const asBigAsFits = (fits) => fits.every((lab) => lab.lines[0] === lab.lines[1]
                                            && lab.inQuadrant)
  && Math.max(...fits.map((lab) => lab.fill)) >= 0.9;

// Wait until the page's snapshot satisfies want, or fail with the
// snapshot that never did
async function until(page, want, label) {
  const t0 = Date.now();
  let s = await snap(page);
  while (!want(s)) {
    if (Date.now() - t0 > 5000) {
      ok(false, label + '\n  got (after 5s): ' + JSON.stringify(s));
    }
    await new Promise((r) => setTimeout(r, 20));
    s = await snap(page);
  }
  passed++;
  return s;
}
// ...and the opposite: the condition must hold now and still hold
// after the page has had time to do whatever it was going to do
async function never(page, bad, label) {
  await new Promise((r) => setTimeout(r, 400));
  const s = await snap(page);
  ok(!bad(s), label + '\n  got: ' + JSON.stringify(s));
  return s;
}

// Put the dot where a visitor would: one click inside the square
async function aim(page, a, b) {
  const box = await page.evaluate(() => {
    const el = document.getElementById('pad');
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  });
  await page.mouse.click(box.x + box.w * a / 100,
                         box.y + box.h * (1 - b / 100));
  const s = await snap(page);
  same([s.apai, s.bpai], [a, b], 'a click at (' + a + '%, ' + b + '%) of the'
       + ' square puts the dot there');
}
const press = async (page, key, shift = false) => {
  await page.focus('#pad');
  if (shift) await page.keyboard.down('Shift');
  await page.keyboard.press(key);
  if (shift) await page.keyboard.up('Shift');
};
const lockIn = (page) => page.click('#lock');
// The reveal scrolls itself into view smoothly. This waits until the
// page has stopped moving, so that a click lands where it is aimed.
const still = (page) => page.evaluate(() => new Promise((done) => {
  let last = null;
  let calm = 0;
  const frame = () => {
    const now = window.scrollX + ',' + window.scrollY;
    calm = now === last ? calm + 1 : 0;
    last = now;
    if (calm >= 6) done(); else requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}));
const posts = (world) => world.calls.filter((c) => c.method === 'POST');
const gets = (world) => world.calls.filter((c) => c.method === 'GET');
// Every qual ends here: nothing but the page, its fonts and the API
// was requested, nothing threw, and no request needed a preflight
// (Apps Script can't answer one).
const closeOut = (world, what) => {
  same(world.strays, [], what + ': no stray requests, no page errors');
  ok(world.preflights === 0, what + ': no CORS preflight');
  console.log('  ok: ' + what);
};

const others = [
  { dvid: uuid(1), snym: 'Laurie', apai: 10, bpai: 90 },
  { dvid: uuid(2), snym: 'Gabe', apai: 90, bpai: 10 },
  { dvid: uuid(3), snym: 'Danny', apai: 40, bpai: 60 },
];

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
  const profile = () => browser.createBrowserContext();

  {
    // Replicata: read index.html's script.
    // Expectata: it swallows no error (AGENTS.md rule 12): no catch
    //   block, and no .catch handler, is empty.
    const script = HTML.slice(HTML.indexOf('<script>'),
                              HTML.indexOf('</script>'));
    const empties = [/catch\s*(?:\([^)]*\))?\s*\{\s*\}/g,
                     /\.catch\(\s*(?:\([^)]*\)|\w+)\s*=>\s*\{\s*\}\s*\)/g]
      .flatMap((re) => script.match(re) || []);
    same(empties, [], 'no empty catch in the page\'s script');
  }

  {
    // Replicata: read the public key in index.html (HUSHKEY), and the
    //   one hushkey.js made for the quals.
    // Expectata: each is a 3072-bit RSA public key, so the hushes the
    //   page makes have the one shape Code.gs takes. (That dreev's
    //   private key is the other half of HUSHKEY, only dreev can check:
    //   unhush.js reads nothing otherwise.)
    const bits = (b64) => {
      try {
        const k = crypto.createPublicKey({ key: Buffer.from(b64, 'base64'),
                                           format: 'der', type: 'spki' });
        return [k.asymmetricKeyType, k.asymmetricKeyDetails.modulusLength];
      } catch (err) {
        return String(err);
      }
    };
    same(bits(TESTKEY.pub), ['rsa', 3072],
         'hushkey.js makes a 3072-bit RSA key pair');
    same(bits(HUSHKEY), ['rsa', 3072],
         'HUSHKEY, dreev\'s public key, is a 3072-bit RSA key');
  }

  {
    // Replicata: read the published transcript of how the page was
    //   made: sourcery.html, which the page's footer links to, and the
    //   ledgers it is generated from (sourcery.LOGIN.jsonl), all in the
    //   repo's root.
    // Expectata: the secret word that skips the test ([SEC]) is in
    //   none of them, in any case (dreev, README: "at least keep it out
    //   of the sourcery transcript").
    const ledgers = fs.readdirSync(REPO).filter((f) => /^sourcery\./.test(f));
    ok(ledgers.includes('sourcery.html'),
       'the transcript the footer links to is there to read; got '
         + JSON.stringify(ledgers));
    same(ledgers.filter((f) => fs.readFileSync(path.join(REPO, f), 'utf8')
      .toLowerCase().includes(SKIP.toLowerCase())), [],
         'the secret word is in no sourcery file');
  }

  {
    // Replicata: three people have guessed. A stranger opens the page
    //   and does nothing.
    // Expectata: the dot sits mid-square; the lock button is there but
    //   grayed; a name field sits beside it, empty; the answer is
    //   hidden. (No hint sits by the grayed button yet: the sticky
    //   note under the square says what to do.) The page asked the API
    //   for the guesses once and sent nothing, and [POL] it takes no
    //   pulse before the reveal. The browser now carries a lowercase v4
    //   uuid.
    const world = makeWorld();
    world.tick = 100;
    seed(world, others);
    const page = await openPage(world, await profile());
    await until(page, () => gets(world).length === 1,
                'the page asks the API for the guesses');
    const s = await never(page, (z) => z.reveal,
                          'a stranger is shown no answer');
    same(world.pulses, [], 'no pulse is taken before the reveal');
    same(await page.evaluate(() => ['legend', 'star'].map((i) => {
      const el = document.getElementById(i);
      return el ? el.getClientRects().length : 'no such element';
    })), [0, 0], 'the legend and the star are there but not shown before'
                 + ' the reveal');
    ok(s.snym !== null, 'the page has a name field (#snym)');
    same([s.apai, s.bpai], [50, 50], 'the dot starts mid-square');
    same(s.lock, { shown: true, disabled: true },
         'the lock button starts grayed, not hidden');
    same(s.snym, { shown: true, disabled: false, value: '' },
         'the name field starts empty and editable');
    same(s.email, { shown: true, disabled: false, value: '' },
         'the email field starts empty and editable');
    same(await page.$eval('#email', (el) => [el.type, el.required,
                                             el.autocomplete]),
         ['email', false, 'email'],
         'the email field is for an email, which may be left out');
    same([s.hint, s.postit], ['', true],
         'an untouched dot gets no hint by the button: the sticky note'
           + ' says what to do');
    ok(s.consent !== null && s.consent !== '',
       'the page says what recording a guess means');
    ok(!s.reveal && !s.after && s.seals.length === 0,
       'the answer starts hidden');
    ok(DVID_RE.test(s.dvid), 'the browser minted a v4 uuid; got ' + s.dvid);
    same([gets(world).length, posts(world).length], [1, 0],
         'one GET for the guesses, no POST');
    await page.screenshot({ path: path.join(SHOTS, 'desktop-ask.png'),
                            fullPage: true });
    same(await firstPersons(page), [],
         'no first-person pronoun in what a stranger is shown');
    // ...then the stranger reloads.
    // Expectata: the same dvid.
    await page.reload({ waitUntil: 'load' });
    ok((await snap(page)).dvid === s.dvid, 'a reload keeps the dvid');
    closeOut(world, 'a stranger looking');
    await page.close();
  }

  {
    // Replicata: a stranger moves the dot with the arrow keys: right
    //   once (A leans, B still on the fence), then up once (both lean).
    //   With no name typed they press Enter in the name field, then
    //   click Submit, twice; then try a name of spaces; then type a
    //   real name, and delete it again.
    // Expectata: Submit stays grayed until the dot leans on BOTH
    //   poems. Grayed, it gives its reason, and Enter in the name
    //   field does nothing. Once the dot leans on both, Submit is
    //   live, name or no name. Pressed without a name, or with a name
    //   of spaces, it sends nothing, and the name field says that it
    //   is required the way form fields do: it is marked required, it
    //   takes the cursor, it glows, and it shakes once (no shake under
    //   reduced motion). The page adds no words of its own. The glow
    //   goes once there is a name.
    const world = makeWorld();
    const page = await openPage(world, await profile());
    // how the name field stands: whether it is required and filled in
    // right, whether it glows, shakes, or has the cursor
    const field = () => page.evaluate(() => {
      const el = document.getElementById('snym');
      const c = getComputedStyle(el);
      return { required: el.required, valid: el.validity.valid,
               glow: c.boxShadow !== 'none',
               shaking: el.getAnimations().length > 0,
               cursor: document.activeElement === el };
    });
    const s0 = await snap(page);
    same(await field(), { required: true, valid: false, glow: false,
                          shaking: false, cursor: false },
         'the name field is required, and makes no fuss before anyone has'
           + ' tried to submit');
    await press(page, 'ArrowRight');
    const s1 = await snap(page);
    same([s1.apai, s1.bpai, s1.lock.disabled], [51, 50, true],
         'leaning on A alone keeps the lock grayed');
    same(s1.lines.map(reads), [call(51), call(50)],
         'the poem still on the fence reads as 50/50, the other as a lean');
    ok(s1.hint !== '' && s1.hint !== s0.hint,
       'with B on the fence the hint says so');
    same(await firstPersons(page), [],
         'no first-person pronoun in the hint about the fence');
    await page.focus('#snym');
    await page.keyboard.press('Enter');
    const quiet = await field();
    same([quiet.glow, quiet.shaking, posts(world).length], [false, false, 0],
         'Enter in the name field does nothing while Submit is grayed');
    await press(page, 'ArrowUp');
    const s2 = await snap(page);
    same([s2.apai, s2.bpai, s2.lock.disabled, s2.hint], [51, 51, false, ''],
         'leaning on both makes Submit live, name or no name, with no hint');
    same((await field()).glow, false, 'still no fuss before an attempt');
    await lockIn(page);
    same(await field(), { required: true, valid: false, glow: true,
                          shaking: true, cursor: true },
         'Submit without a name: the name field glows, shakes and takes'
           + ' the cursor');
    // (what the browser shows in its bubble by the field)
    const says = () => page.$eval('#snym', (el) => el.validationMessage);
    const emptySays = await says();
    const refused = await snap(page);
    same([posts(world).length, refused.reveal, refused.hint, refused.lock.disabled],
         [0, false, '', false],
         'nothing is sent or revealed, no words are added, and Submit'
           + ' stays live');
    // ...and again, as someone who asked for reduced motion
    await page.emulateMediaFeatures(
      [{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await page.evaluate(() => Promise.all(
      document.getElementById('snym').getAnimations().map((a) => a.finished)));
    await page.focus('#pad');
    await lockIn(page);
    const still1 = await field();
    same([still1.glow, still1.shaking, still1.cursor], [true, false, true],
         'under reduced motion there is no shake; the glow and the cursor'
           + ' remain');
    await page.emulateMediaFeatures(
      [{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
    await page.type('#snym', '   ');
    await lockIn(page);
    const spaces = await field();
    same([spaces.valid, spaces.glow, posts(world).length], [false, true, 0],
         'a name of spaces is no name');
    // ...and gets the same message as no name at all: dreev's one message,
    // not the browser's two ("fill out this field", "match the requested
    // format")
    const spacesSay = await says();
    ok(emptySays !== '' && spacesSay === emptySays,
       'an empty name and a name of spaces get one message; got '
         + JSON.stringify([emptySays, spacesSay]));
    await page.type('#snym', 'Trixie');
    const s4 = await snap(page);
    const named = await field();
    same([s4.lock.disabled, s4.hint, named.valid, named.glow],
         [false, '', true, false],
         'with a name typed, the field is content and the glow goes');
    await page.$eval('#snym', (el) => { el.value = ''; });
    await page.type('#snym', 'x');
    await page.keyboard.press('Backspace');
    const s5 = await snap(page);
    same([s5.snym.value, s5.lock.disabled, s5.hint], ['', false, ''],
         'deleting the name leaves Submit live and adds no words');
    // ...and the arrow keys never rest on the fence.
    await press(page, 'ArrowLeft');
    same((await snap(page)).apai, 49, 'left from 51 skips 50 to 49');
    await press(page, 'ArrowRight');
    same((await snap(page)).apai, 51, 'right from 49 skips 50 to 51');
    await press(page, 'ArrowDown', true);
    same((await snap(page)).bpai, 41, 'shift-down moves ten');
    same(world.calls.map((c) => c.method), ['GET'],
         'none of this sends anything');
    // ...and from a fresh start, up once: B leans, A is on the fence.
    await page.reload({ waitUntil: 'load' });
    await press(page, 'ArrowUp');
    const s6 = await snap(page);
    same([s6.apai, s6.bpai, s6.lock.disabled], [50, 51, true],
         'leaning on B alone keeps the lock grayed');
    ok(s6.hint !== '',
       'with A on the fence there is a hint too; got '
         + JSON.stringify([s1.hint, s6.hint]));
    same(await firstPersons(page), [],
         'no first-person pronoun in the hint about poem A on the fence');
    closeOut(world, 'the gate');
    await page.close();
  }

  {
    // Replicata: the square has no size (as a stylesheet gone wrong
    //   could leave it), and a visitor presses where it should be.
    // Expectata: the page fails loudly, with an error that names the
    //   square (AGENTS.md rule 12). It does not ignore the press.
    const world = makeWorld();
    const page = await openPage(world, await profile());
    await page.addStyleTag({ content: '#pad{width:0}' });
    const spot = await page.$eval('#pad .hit', (el) => {
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      const p = el.parentElement.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2,
               pad: [p.width, p.height] };
    });
    same(spot.pad, [0, 0], 'the square has no size');
    await page.mouse.click(spot.x, spot.y);
    // (the page's error reaches this harness a moment after the click)
    for (let t0 = Date.now(); world.strays.length === 0
                              && Date.now() - t0 < 5000;) {
      await new Promise((r) => setTimeout(r, 20));
    }
    ok(world.strays.length === 1
       && /^page error: .*square has no size/.test(world.strays[0]),
       'a press on a square with no size is an error that says so; got '
         + JSON.stringify(world.strays));
    // ...and the visitor is told: a line appears on the page, in
    //   dreev's words, carrying the diagnostic, which is an LLM's and
    //   so is red. The same goes for a promise that is rejected with
    //   nobody listening.
    const told1 = await page.evaluate(() => {
      const el = document.getElementById('crash');
      const reds = window.llmReds();
      const why = document.getElementById('crashwhy');
      return { shown: el.getClientRects().length > 0, says: el.textContent,
               why: why.textContent,
               red: [el, why].map((x) => reds.includes(getComputedStyle(x).color)) };
    });
    ok(told1.shown && /square has no size/.test(told1.why)
       && told1.says.replace(told1.why, '').trim() !== '',
       'the page shows the error: some words, then the diagnostic; got '
         + JSON.stringify(told1));
    same(told1.red, [false, true],
         'the line\'s own words are not LLM-red; the diagnostic is');
    same(await firstPersons(page), [],
         'no first-person pronoun in the error line');
    // (rejected from a script of the page's own: Chrome reports no
    // unhandled rejection for code that a debugger evaluates)
    await page.addScriptTag({ content:
      'Promise.reject(new Error("a promise nobody caught"))' });
    for (let t0 = Date.now(); world.strays.length === 1
                              && Date.now() - t0 < 5000;) {
      await new Promise((r) => setTimeout(r, 20));
    }
    ok(/a promise nobody caught/.test(
         await page.$eval('#crash', (el) => el.textContent)),
       'a rejected promise that nothing caught shows on the page too');
    world.strays = [];
    closeOut(world, 'a square with no size');
    await page.close();
  }

  {
    // Replicata: a stranger who is no statistician opens the page and
    //   looks at the square before touching it. Then they click it at
    //   72% across and 38% up, then a hair either side of the middle,
    //   then right on the middle, then push the dot into each corner
    //   in turn with the arrow keys.
    // Expectata: the square is centered on the page and big, with the
    //   sentences and the controls under it in one column. Two dashed
    //   lines cross it at the middle of each axis,
    //   marking where the dot may not rest: a click right on one lands
    //   a hair to its side. They lie under the dot and take no clicks.
    //   Inside the square, each corner is labeled, in words, with what
    //   it means: both AI at the top right, both human at the bottom
    //   left, and the two mixed verdicts at the other two. [COR] The
    //   labels are big and faint, a watermark, and each grows stronger
    //   as the dot nears its corner; at full strength it is legible.
    //   The untouched dot invites a drag: a
    //   grab cursor, and a pulse that stops once it has moved. Under
    //   the square two sentences, one per poem, call each 50/50, their
    //   endings covered by a sticky note saying what to do, which
    //   screen readers skip. Once the dot moves, the note goes and
    //   each sentence ends with a verdict, in bold, and a certainty: AI at 72%;
    //   human at 62% for a 38% chance of AI (the number flips, so it
    //   is never under 51).
    const world = makeWorld();
    const page = await openPage(world, await profile());
    const look = () => page.evaluate(() => {
      const $ = (i) => document.getElementById(i);
      const box = (el) => {
        const r = el.getBoundingClientRect();
        return { l: r.left, r: r.right, t: r.top, b: r.bottom };
      };
      const pad = box($('pad'));
      const w = pad.r - pad.l;
      const h = pad.b - pad.t;
      const labels = [...document.querySelectorAll('#pad .corner')].map((el) => {
        const b = box(el);
        const c = getComputedStyle(el);
        // where in the square the label sits, as fractions from its
        // bottom-left corner: [x0, x1] across and [y0, y1] up
        return { text: el.innerText, color: c.color,
                 size: parseFloat(c.fontSize), weight: Number(c.fontWeight),
                 strength: parseFloat(c.opacity),
                 x: [(b.l - pad.l) / w, (b.r - pad.l) / w],
                 y: [(pad.b - b.b) / h, (pad.b - b.t) / h],
                 inset: [b.l - pad.l, pad.r - b.r, b.t - pad.t, pad.b - b.b] };
      });
      const up = getComputedStyle($('pad'), '::before');
      const flat = getComputedStyle($('pad'), '::after');
      const pct = (px, of) => Math.round(parseFloat(px) / of * 100);
      return {
        labels,
        gradient: getComputedStyle($('pad')).backgroundImage,
        outside: document.querySelectorAll('.plot .corners').length,
        // the order things are painted in, bottom to top
        layers: [...$('pad').children].map((el) => el.className.split(' ')[0])
          .filter((name, i, all) => all.indexOf(name) === i),
        // the axis labels, each with its parts in the order written
        axes: [...document.querySelectorAll('.xax, .yax')].map((el) => ({
          axis: el.classList.contains('xax') ? 'x' : 'y',
          text: el.textContent, box: box(el),
          parts: [...el.children].map((k) => {
            const fig = k.querySelector('.fig');
            return { text: k.textContent.trim(), box: box(k),
                     figure: fig ? ['hu', 'ai'].find((c) => fig.classList.contains(c)) : null,
                     stroke: fig ? getComputedStyle(fig).color : null };
          }),
          desk: getComputedStyle(document.body).backgroundColor,
          unheard: el.getAttribute('aria-hidden') === 'true',
          ink: getComputedStyle(el).color })),
        pad, reds: window.llmReds(),
        fence: {
          upright: [up.borderLeftStyle, pct(up.left, w), pct(up.height, h)],
          level: [flat.borderTopStyle, pct(flat.top, h), pct(flat.width, w)],
          inert: up.pointerEvents === 'none' && flat.pointerEvents === 'none',
          under: Number(up.zIndex) < 0 && Number(flat.zIndex) < 0,
        },
        read: box($('read')),
        postit: $('postit') ? box($('postit')) : null,
        // [CEN] where the square and the things under it sit
        frame: { pad: [pad.l, pad.r], view: document.documentElement.clientWidth,
                 under: [$('read'), document.querySelector('.lockrow'),
                         $('state')].map((el) => box(el).l) },
        // the dot's invitation to drag it
        dot: { cursor: getComputedStyle($('dot')).cursor,
               pulsing: getComputedStyle($('dot')).animationName !== 'none' },
      };
    });
    const v = await look();
    ok(Math.abs((v.frame.pad[0] + v.frame.pad[1]) / 2 - v.frame.view / 2) <= 1
       && v.frame.pad[1] - v.frame.pad[0] >= 400,
       '[CEN] the square is centered on the page and at least 400px wide;'
         + ' got ' + JSON.stringify(v.frame));
    ok(v.frame.under.every((l) => Math.abs(l - v.frame.pad[0]) <= 1),
       'the sentences and the controls line up under the square; got '
         + JSON.stringify(v.frame));
    // Which corner a label is in: the one its middle is nearest. It
    // must sit inside the square, within 14px of that corner's two
    // edges, and keep to its own quarter.
    const where = (lab) => (lab.y[0] + lab.y[1] > 1 ? 'top' : 'bottom') + '-'
      + (lab.x[0] + lab.x[1] > 1 ? 'right' : 'left');
    const c = Object.fromEntries(v.labels.map((lab) => [where(lab), lab.text]));
    same(Object.keys(c).sort(),
         ['bottom-left', 'bottom-right', 'top-left', 'top-right'],
         'one label in each corner of the square');
    same(v.outside, 0, 'no labels outside the square');
    same(v.layers.filter((name) => name !== 'hit'),
         ['corner', 'others', 'dot', 'star'],
         '[LEG] the labels lie under everything: other people\'s dots, the'
           + ' visitor\'s own dot, and the star on top');
    ok(v.labels.every((lab) => {
      const [l, r, t, b] = lab.inset;
      return Math.min(l, r, t, b) >= 0 && Math.min(l, r) <= 14
        && Math.min(t, b) <= 14 && lab.x[1] - lab.x[0] < 0.5
        && lab.y[1] - lab.y[0] < 0.5;
    }), 'each label sits inside the square, tucked into its corner; got '
        + JSON.stringify(v.labels.map((lab) => lab.inset)));
    // What a label says, poem by poem. It is read in pieces, split at
    // line breaks and commas, in any order. A clause is the shortest run
    // of pieces that names its poem or poems ("A", "B", or "Both") and a
    // verdict ("AI" or "human"), so a clause may run over a line break
    // ("Both" / "human"). A clause with two verdicts, words left over at
    // the end, or a poem named twice make the label unreadable.
    const claims = (text) => {
      const said = {};
      let clause = '';
      for (const piece of text.split(/[\n,]/).map((x) => x.trim())
                              .filter((x) => x !== '')) {
        clause = (clause + ' ' + piece).trim();
        const poems = /\bBoth\b/.test(clause) ? ['A', 'B']
          : clause.match(/\b[AB]\b/g) || [];
        const verdicts = [/\bAI\b/.test(clause) && 'AI',
                          /\bhuman\b/i.test(clause) && 'human'].filter((x) => x);
        if (verdicts.length > 1) return { unreadable: clause };
        if (poems.length === 0 || verdicts.length === 0) continue;
        for (const poem of poems) {
          if (said[poem] !== undefined) return { twice: poem };
          said[poem] = verdicts[0];
        }
        clause = '';
      }
      if (clause !== '') return { unreadable: clause };
      return Object.fromEntries(Object.entries(said).sort());
    };
    same(claims(c['top-right']), { A: 'AI', B: 'AI' },
         'top right means both AI: ' + JSON.stringify(c['top-right']));
    same(claims(c['bottom-left']), { A: 'human', B: 'human' },
         'bottom left means both human: ' + JSON.stringify(c['bottom-left']));
    same(claims(c['top-left']), { A: 'human', B: 'AI' },
         'top left means A human, B AI: ' + JSON.stringify(c['top-left']));
    same(claims(c['bottom-right']), { A: 'AI', B: 'human' },
         'bottom right means A AI, B human: ' + JSON.stringify(c['bottom-right']));
    // [COR] ...and as big as their quadrants allow (dreev's labels for the
    // mixed corners are two lines each so that they can be): each label
    // is set on the lines it is written in, no more; each lies within
    // its own quadrant; and the widest fills at least 90% of its room.
    ok(asBigAsFits(await cornerFit(page)),
       'the corner labels are as big as their quadrants allow; got '
         + JSON.stringify(await cornerFit(page)));
    // [COR] Big and faint, and then more so (dreev asked twice). Big:
    // at least 24px and bold. Faint: under half strength while the dot
    // is untouched. That is fainter than text is supposed to be: at
    // rest the labels are a watermark, under WCAG's contrast for text,
    // by dreev's ruling.
    ok(v.labels.every((lab) => lab.size >= 24 && lab.weight >= 700),
       'the corner labels are big: 24px or more, and bold; got '
         + JSON.stringify(v.labels.map((lab) => [lab.size, lab.weight])));
    ok(v.labels.every((lab) => lab.strength > 0 && lab.strength < 0.5),
       'the corner labels are faint while the dot is untouched: under half'
         + ' strength; got ' + JSON.stringify(v.labels.map((lab) => lab.strength)));
    // Legibility is kept where a label matters most: at full strength,
    // which it reaches with the dot in its corner. There it needs 3:1
    // contrast with the square behind it (WCAG 1.4.3, for large text),
    // judged where that is lowest (WebAIM, on text over gradients). The
    // square shades evenly from its bottom-left color to its top-right
    // one, so behind a label the least favorable point is one end of
    // its span. A label that is not at full strength is its color
    // mixed with what is behind it.
    const legible = (seen) => {
      const [from, to] = rgbs(seen.gradient);
      const behind = (t) => from.map((ch, i) => ch + (to[i] - ch) * t);
      return seen.labels.map((lab) => {
        const ink = rgbs(lab.color)[0];
        const span = [(lab.x[0] + lab.y[0]) / 2, (lab.x[1] + lab.y[1]) / 2];
        const worst = Math.min(...span.map((t) => contrast(
          ink.map((ch, i) => ch * lab.strength + behind(t)[i] * (1 - lab.strength)),
          behind(t))));
        return { text: lab.text, strength: lab.strength,
                 contrast: +worst.toFixed(2) };
      });
    };
    // The axes are labeled after all, in cartoon, after dreev's sketch:
    // under the square runs poem A's axis, and up its left side poem
    // B's. Each runs from a person, at the human end, to a robot, at
    // the AI end, with the poem's name between and an arrow to each. The
    // labels sit outside the square, inside the page, are for the eye
    // only, and are not LLM-red.
    const ax = Object.fromEntries(v.axes.map((a) => [a.axis, a]));
    same(Object.keys(ax).sort(), ['x', 'y'], 'two axis labels');
    ok(/\bA\b/.test(ax.x.text) && !/\bB\b/.test(ax.x.text)
       && /\bB\b/.test(ax.y.text) && !/\bA\b/.test(ax.y.text),
       'the axis under the square is poem A\'s, the one beside it poem'
         + ' B\'s; got ' + JSON.stringify([ax.x.text, ax.y.text]));
    const middle = (b) => [(b.l + b.r) / 2, (b.t + b.b) / 2];
    const [padW, padH] = [v.pad.r - v.pad.l, v.pad.b - v.pad.t];
    // (the ends of an axis label: where its robot is, and where its
    // person is. Each is a stick figure marked, as the table's cells
    // are, "hu" or "ai".)
    const ends = (a) => {
      const robot = a.parts.find((k) => k.figure === 'ai');
      const person = a.parts.find((k) => k.figure === 'hu');
      return { person: person ? middle(person.box) : null,
               robot: robot ? middle(robot.box) : null };
    };
    const [ex, ey] = [ends(ax.x), ends(ax.y)];
    ok(ex.person !== null && ex.robot !== null
       && ex.person[0] < v.pad.l + padW / 4 && ex.robot[0] > v.pad.r - padW / 4
       && ax.x.box.t >= v.pad.b && ax.x.box.l >= v.pad.l - 1
       && ax.x.box.r <= v.pad.r + 1,
       'poem A\'s axis runs under the square from a person at the left to'
         + ' a robot at the right; got ' + JSON.stringify([ex, ax.x.box, v.pad]));
    ok(ey.person !== null && ey.robot !== null
       && ey.person[1] > v.pad.b - padH / 4 && ey.robot[1] < v.pad.t + padH / 4
       && ax.y.box.r <= v.pad.l && ax.y.box.l >= 0
       && ax.y.box.t >= v.pad.t - 1 && ax.y.box.b <= v.pad.b + 1,
       'poem B\'s axis runs up the left of the square from a person at the'
         + ' bottom to a robot at the top; got '
         + JSON.stringify([ey, ax.y.box, v.pad]));
    ok(v.axes.every((a) => a.unheard && !v.reds.includes(a.ink)),
       'the axis labels are for the eye only, and not LLM-red; got '
         + JSON.stringify(v.axes.map((a) => [a.unheard, a.ink])));
    // The figures are drawn in lines, so each needs 3:1 contrast with
    // the desk behind it (WCAG 1.4.11, for graphics).
    const figures = v.axes.flatMap((a) => a.parts.filter((k) => k.figure)
      .map((k) => [k.figure, +contrast(rgbs(k.stroke)[0], rgbs(a.desk)[0]).toFixed(1)]));
    ok(figures.length === 4 && figures.every(([, c]) => c >= 3),
       'the four figures stand out from the desk; got ' + JSON.stringify(figures));
    same(v.fence, { upright: ['dashed', 50, 100], level: ['dashed', 50, 100],
                    inert: true, under: true },
         'two dashed lines cross the square at the middle of each axis');
    same(v.dot, { cursor: 'grab', pulsing: true },
         'the untouched dot shows a grab cursor and pulses');
    await page.emulateMediaFeatures(
      [{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    same((await look()).dot.pulsing, false,
         'no pulse for someone who asked for reduced motion');
    await page.emulateMediaFeatures(
      [{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
    const s0 = await snap(page);
    ok(s0.lines.every((line, i) => new RegExp('\\b' + 'AB'[i] + '\\b').test(line)
                                   && /50\/50/.test(line)
                                   && !/\bAI\b|human/.test(line)),
       'each sentence names its poem and calls it 50/50; got '
         + JSON.stringify(s0.lines));
    ok(s0.postit, 'a sticky note shows');
    // The note is for the eye. A screen reader gets the two sentences
    // without it.
    const heard = await page.evaluate(() => {
      const note = document.getElementById('postit');
      const hidden = (el) => !!el.closest('[aria-hidden="true"]');
      return { note: hidden(note), says: note.textContent.trim() !== '',
               sentences: ['sa', 'ea', 'sb', 'eb'].map((i) =>
                 hidden(document.getElementById(i))) };
    });
    same(heard, { note: true, says: true,
                  sentences: [false, false, false, false] },
         'screen readers skip the sticky note and get the two sentences');
    // The note lies over the endings of both sentences: each ending's
    // box is inside the note's, with these margins to spare
    // [left, right, top, bottom].
    const cover = await page.evaluate(() => {
      const note = document.getElementById('postit').getBoundingClientRect();
      return ['ea', 'eb'].map((id) => {
        const r = document.getElementById(id).getBoundingClientRect();
        return [r.left - note.left, note.right - r.right,
                r.top - note.top, note.bottom - r.bottom].map(Math.round);
      });
    });
    ok(cover.every((margins) => margins.every((m) => m >= 2)),
       'the note covers the endings of both sentences; got '
         + JSON.stringify(cover));
    // The note belongs with the sentences it covers, not with the name
    // field under it, and spacing says which things go together (the
    // proximity principle). So it starts hard against each sentence's
    // last word, as if lying over the rest, and leaves several times
    // that much room, at least 14px, above the name field.
    const spacing = () => page.evaluate(() => {
      const $ = (i) => document.getElementById(i);
      // the right edge of a sentence's last word
      const inkEnd = (el) => {
        const text = el.firstChild;
        const r = document.createRange();
        r.setStart(text, 0);
        r.setEnd(text, text.textContent.trimEnd().length);
        return r.getBoundingClientRect().right;
      };
      const note = $('postit').getBoundingClientRect();
      const field = $('snym').getBoundingClientRect();
      return { beside: [$('sa'), $('sb')].map((el) =>
                 Math.round(note.left - inkEnd(el))),
               below: Math.round(field.top - note.bottom),
               fieldTop: Math.round(field.top + window.scrollY) };
    });
    const tight = await spacing();
    ok(tight.beside.every((gap) => gap >= -3 && gap <= 6),
       'the note starts hard against the last word of each sentence; got '
         + JSON.stringify(tight));
    ok(tight.below >= 14 && tight.below >= 3 * Math.max(...tight.beside, 1),
       'the note keeps well clear of the name field under it; got '
         + JSON.stringify(tight));
    await aim(page, 72, 38);
    same(await page.$eval('#snym', (el) =>
           Math.round(el.getBoundingClientRect().top + window.scrollY)),
         tight.fieldTop, 'nothing below shifts when the note goes');
    const s1 = await snap(page);
    ok(/\bAI\b/.test(s1.lines[0]) && !/human/.test(s1.lines[0])
       && /\b72%/.test(s1.lines[0]),
       'at 72% the sentence says poem A is AI, 72% certain; got '
         + s1.lines[0]);
    ok(/human/.test(s1.lines[1]) && !/\bAI\b/.test(s1.lines[1])
       && /\b62%/.test(s1.lines[1]),
       'at 38% the sentence says poem B is human, 62% certain; got '
         + s1.lines[1]);
    ok(!s1.postit, 'the sticky note goes once the dot has moved');
    same((await look()).dot.pulsing, false,
         'the pulse stops once the dot has moved');
    // The verdict word in each sentence is bold, and only it.
    const bold = await page.evaluate(() => ['ea', 'eb'].map((i) => {
      const el = document.getElementById(i);
      const b = el.querySelector('b');
      return [b ? b.textContent : null,
              b ? Number(getComputedStyle(b).fontWeight) : 0,
              Number(getComputedStyle(el).fontWeight),
              el.querySelectorAll('b').length];
    }));
    ok(bold[0][0] === 'AI' && bold[1][0] === 'human'
       && bold.every((b) => b[1] >= 600 && b[2] < 600 && b[3] === 1),
       'the verdict word in each sentence is bold, and only it; got '
         + JSON.stringify(bold));
    await aim(page, 49, 51);
    const s2 = await snap(page);
    ok(/human/.test(s2.lines[0]) && /\b51%/.test(s2.lines[0])
       && /\bAI\b/.test(s2.lines[1]) && /\b51%/.test(s2.lines[1]),
       'a hair off the middle reads as 51% certain; got '
         + JSON.stringify(s2.lines));
    // a click right where the dashed lines cross
    const mid = await page.evaluate(() => {
      const r = document.getElementById('pad').getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    });
    await page.mouse.click(mid[0], mid[1]);
    const s25 = await snap(page);
    ok([49, 51].includes(s25.apai) && [49, 51].includes(s25.bpai),
       'a click on the dashed lines lands a hair off them; got '
         + JSON.stringify([s25.apai, s25.bpai]));
    for (let i = 0; i < 6; i++) await press(page, 'ArrowRight', true);
    for (let i = 0; i < 6; i++) await press(page, 'ArrowDown', true);
    const s3 = await snap(page);
    same([s3.apai, s3.bpai], [100, 0], 'the arrow keys reach the corner');
    ok(/\bAI\b/.test(s3.lines[0]) && /\b100%/.test(s3.lines[0])
       && /human/.test(s3.lines[1]) && /\b100%/.test(s3.lines[1]),
       'in the corner both sentences are 100% certain; got '
         + JSON.stringify(s3.lines));
    // Each label grows stronger as the dot nears its corner. With the
    // dot in a corner, that corner's label is at full strength, and
    // legible, in light and dark schemes; the other three are fainter
    // than they were at rest. So for each of the four corners in turn.
    const strength = async () => Object.fromEntries((await look()).labels
      .map((lab) => [where(lab), lab.strength]));
    const calm = Object.fromEntries(v.labels.map((lab) =>
      [where(lab), lab.strength]));
    for (const [a, b, own] of [[100, 0, 'bottom-right'], [0, 100, 'top-left'],
                               [100, 100, 'top-right'], [0, 0, 'bottom-left']]) {
      for (let i = 0; i < 11; i++) {
        await press(page, a ? 'ArrowRight' : 'ArrowLeft', true);
        await press(page, b ? 'ArrowUp' : 'ArrowDown', true);
      }
      const z = await snap(page);
      same([z.apai, z.bpai], [a, b],
           'the arrow keys reach the ' + own + ' corner');
      const now = await strength();
      ok(now[own] >= 0.99 && Object.keys(now)
        .every((k) => k === own || now[k] < calm[k]),
         'with the dot in the ' + own + ' corner its label is at full'
           + ' strength and the others are fainter than at rest; got '
           + JSON.stringify([calm, now]));
      const full = legible(await look()).filter((lab) => lab.strength >= 0.99);
      ok(full.length === 1 && full[0].contrast >= 3,
         'at full strength the ' + own + ' label has 3:1 contrast with the'
           + ' square behind it; got ' + JSON.stringify(full));
    }
    closeOut(world, 'the slider explains itself');
    await page.close();
  }

  {
    // Replicata: Laurie, Gabe and Danny have guessed. Trixie opens the
    //   page, clicks the square at 72% across and 38% up, types her
    //   name, and clicks the lock button. The API takes its time.
    // Expectata: while the save is in flight nothing is revealed and
    //   the lock, the name and the square are frozen. The page sent
    //   ONE request: a POST whose body is exactly her dvid, her
    //   name, her two chances and her browser's time zone, as plain
    //   text (so no preflight).
    //   When the reply lands: the answer is revealed (seal on the AI's
    //   poem, bylines under both), the page says the guess is
    //   recorded, and the sheet has her row. The table lists all four
    //   by name, most accuracy points first, with a small dot for each
    //   of the other three.
    const world = makeWorld();
    world.tz = 'Pacific/Auckland';
    seed(world, others);
    const page = await openPage(world, await profile());
    await until(page, () => gets(world).length === 1,
                'the page asks the API for the guesses');
    await aim(page, 72, 38);
    await page.type('#snym', 'Trixie');
    const asked = (await snap(page)).consent;
    world.hold.POST = defer();
    await lockIn(page);
    const mid = await until(page, () => posts(world).length === 1,
                            'the lock button sends a POST');
    const flying = await never(page, (z) => z.reveal || z.seals.length > 0,
      'nothing is revealed while the save is in flight');
    same([flying.lock.disabled, flying.snym.disabled, flying.email.disabled,
          flying.padDone], [true, true, true, true],
         'lock, name, email and square are frozen while the save is in'
           + ' flight');
    ok(flying.consent !== null && flying.consent !== ''
       && flying.consent !== asked,
       'the consent line gives way to a saving notice; got '
         + JSON.stringify(flying.consent));
    same(posts(world).length, 1, 'exactly one POST');
    const { hush, ...sent } = JSON.parse(posts(world)[0].body);
    same(sent,
         { dvid: mid.dvid, snym: 'Trixie', apai: 72, bpai: 38,
           dvtz: 'Pacific/Auckland' },
         'the POST carries the dvid, the snym, the two chances and the'
           + ' time zone');
    same(unhushed(hush), '',
         '...and the hush of the email field, left empty');
    ok(/^text\/plain/.test(posts(world)[0].type),
       'the POST is plain text, a "simple" request; got '
         + posts(world)[0].type);
    same(sheetRows(world).length, 3, 'the sheet is unchanged meanwhile');
    world.hold.POST.go();
    const s = await until(page, (z) => z.reveal,
                          'the answer is revealed once the save lands');
    same(s.seals, [KEY.ai], 'the seal lands on the AI\'s poem');
    same(s.who, { A: KEY.ai === 'A' ? KEY.aiWho : KEY.huWho,
                  B: KEY.ai === 'B' ? KEY.aiWho : KEY.huWho },
         'both poems get their bylines');
    same(s.rec, REC.recorded,
         'a guess recorded just now gets the status line for that');
    same([s.lock, s.snym, s.email, s.after],
         [{ shown: true, disabled: true },
          { shown: true, disabled: true, value: 'Trixie' },
          { shown: true, disabled: true, value: '' }, true],
         'the lock, the name and the email stay in place, grayed, and the'
           + ' after-matter arrives');
    same(sheetRows(world).map((r) => r.slice(0, 4)).pop(),
         [s.dvid, 'Trixie', 72, 38], 'the sheet has her row');
    const all = others.concat([{ snym: 'Trixie', apai: 72, bpai: 38 }]);
    same(s.names, ranked(all).map((g) => g.snym),
         'the table lists everyone by name, most accuracy points first');
    same(s.otherDots, 3, 'one small dot for each other guesser');
    same(s.summary, '', 'no words above the table');
    same(s.scores, ranked(all).map(accuracy),
         'each row ends with that guess\'s accuracy points');
    same(s.myScore, accuracy({ apai: 72, bpai: 38 }),
         'her own row gives her score');
    // [TAB] The guesses sit in a table of six columns: a name, then for
    // each poem the verdict (AI or human) and the certainty, then the
    // accuracy points. It opens sorted on the last column, most first.
    same([s.heads.length, new Set(s.heads.map((h) => h[0])).size,
          s.heads.every((h) => h[0].trim() !== '')], [6, 6, true],
         'six columns, each with a heading of its own; got '
           + JSON.stringify(s.heads));
    const sortedOn = (col, way) => [0, 1, 2, 3, 4, 5]
      .map((i) => (i === col ? way : 'none'));
    same(s.heads.map((h) => h[1]), sortedOn(5, 'descending'),
         'the table opens sorted on its last column, descending');
    same(s.table.map(told), ranked(all).map(due),
         'each row gives a verdict and a certainty for each poem; got '
           + JSON.stringify(s.table));
    same(told(s.table[s.names.indexOf('Trixie')]),
         s.lines.flatMap(reads).map((c) => c.toLowerCase()),
         'her row says what the two sentences under the square say');
    // A poem's two cells are tinted by which way that guess leaned: red
    // toward AI, emoji-yellow toward human ([YEL]). The name and the
    // accuracy are not
    // tinted. Text on a tint stays legible (4.5:1) and is not LLM-red,
    // being people's guesses in dreev's words. [YOU] Her own row, and
    // only hers, is highlighted: marked as current for screen readers
    // and set in bold, with no "(you)" or other words added.
    same(s.mine, ranked(all).map((g) => g.snym === 'Trixie'),
         'her row alone is marked as her own');
    same(s.table[s.names.indexOf('Trixie')][0], 'Trixie',
         'her name stands alone in its cell, with nothing appended');
    // (a color's tone, by its hue: red around 0 degrees, yellow around
    // 50, green around 120)
    const tone = (css) => {
      const [r, g, b] = rgbs(css)[0];
      const [hi, lo] = [Math.max(r, g, b), Math.min(r, g, b)];
      if (hi - lo < 12) return 'gray';
      const hue = (hi === r ? 60 * ((g - b) / (hi - lo))
        : hi === g ? 60 * ((b - r) / (hi - lo) + 2)
          : 60 * ((r - g) / (hi - lo) + 4) + 360) % 360;
      const deg = (hue + 360) % 360;
      return deg < 20 || deg >= 330 ? 'red' : deg >= 35 && deg < 70 ? 'yellow'
        : deg >= 80 && deg < 170 ? 'green' : 'other: ' + Math.round(deg);
    };
    {
      const paint = await page.evaluate(() => {
        const css = (el) => getComputedStyle(el);
        const trs = [...document.querySelectorAll('#tally tbody tr')];
        return {
          red: window.llmReds()[0],
          rows: trs.map((tr) => [...tr.cells].map((td) =>
            ({ bg: css(td).backgroundColor, ink: css(td).color,
               weight: Number(css(td).fontWeight) }))),
          heads: [...document.querySelectorAll('#tally thead th button')]
            .map((b) => css(b).color),
          reds: document.querySelectorAll('#tally table .llm').length,
        };
      });
      const tints = new Set(paint.rows.flatMap((c) => [c[1].bg, c[3].bg]));
      same(tints.size, 2, 'two tints in all; got ' + [...tints]);
      ranked(all).forEach((g, i) => {
        const c = paint.rows[i];
        same([c[1].bg === c[2].bg, c[3].bg === c[4].bg,
              tone(c[1].bg), tone(c[3].bg)],
             [true, true, g.apai > 50 ? 'red' : 'yellow',
              g.bpai > 50 ? 'red' : 'yellow'],
             g.snym + '\'s cells are tinted by the way each'
               + ' guess leaned; got ' + JSON.stringify(c));
        ok(!tints.has(c[0].bg) && !tints.has(c[5].bg),
           g.snym + '\'s name and accuracy are not tinted');
        ok([1, 2, 3, 4].every((k) =>
          contrast(rgbs(c[k].ink)[0], rgbs(c[k].bg)[0]) >= 4.5),
           g.snym + '\'s tinted cells are legible; got '
             + JSON.stringify(c));
        ok(c.every((cell) => cell.ink !== paint.red),
           'nothing in ' + g.snym + '\'s row is LLM-red');
      });
      ok(paint.heads.every((h) => h !== paint.red),
         'no heading is LLM-red; got ' + JSON.stringify(paint.heads));
      same(paint.rows.map((c) => c.every((cell) => cell.weight >= 600)),
           ranked(all).map((g) => g.snym === 'Trixie'),
           'her row alone is set in bold; got '
             + JSON.stringify(paint.rows.map((c) => c[0].weight)));
      same(paint.reds, 0, 'nothing in the table is LLM-written');
    }
    // A click on a column's heading sorts by that column, ascending,
    // and a second click reverses it. Ties keep their order of arrival.
    // The heading that was clicked keeps the focus.
    const keys = [(g) => g.snym.toLowerCase(), (g) => g.apai > 50,
                  (g) => sure(g.apai), (g) => g.bpai > 50,
                  (g) => sure(g.bpai), accuracy];
    const by = (key, dir) => all.slice().sort((p, q) =>
      dir * ((key(p) > key(q)) - (key(p) < key(q)))).map((g) => g.snym);
    await still(page);
    for (const col of [0, 1, 2, 3, 4, 5]) {
      for (const [way, dir] of [['ascending', 1], ['descending', -1]]) {
        const button = '#tally thead th:nth-child(' + (col + 1) + ') button';
        await page.click(button);
        const z = await snap(page);
        same([z.names, z.heads.map((h) => h[1]), z.foot],
             [by(keys[col], dir), sortedOn(col, way), s.foot],
             'a click on "' + s.heads[col][0] + '" sorts by it, ' + way
               + ', and the average row stays at the bottom');
        same(await page.evaluate((b) => document.activeElement
          === document.querySelector(b), button), true,
             'the heading that was clicked keeps the focus');
      }
    }
    // (the last click left the table as it opened)
    const said = await page.evaluate(() => {
      const hue = (el) => getComputedStyle(el).color;
      const tally = document.getElementById('tally');
      const walker = document.createTreeWalker(tally, NodeFilter.SHOW_TEXT);
      const pctHues = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.textContent.includes('%')) pctHues.push(hue(n.parentElement));
      }
      return { pctHues, red: window.llmReds()[0] };
    });
    // [AVG] Under the rows, set apart from them, the average guess,
    // scored like any guess. Here poem A averages 53% and poem B
    // exactly 50%: on the fence, so its verdict cell is empty and its
    // cells are not tinted.
    const mean = (f) => Math.round(all.reduce((t, g) => t + g[f], 0) / all.length);
    const avg = { apai: mean('apai'), bpai: mean('bpai') };
    same([avg.apai, avg.bpai], [53, 50], 'the averages are 53% and 50%');
    same(s.foot.length, 1, 'one row under the table\'s body');
    ok(s.foot[0][0].trim() !== '', 'the average row says what it is; got '
       + JSON.stringify(s.foot[0]));
    same([told(s.foot[0]), Number(s.foot[0][5])], [due(avg), accuracy(avg)],
         'the average row gives the average guess and its score; got '
           + JSON.stringify(s.foot[0]));
    const apart = await page.evaluate(() => {
      const css = (el) => getComputedStyle(el);
      const cells = (sel) => [...document.querySelector(sel).cells];
      const avgCells = cells('#tally tfoot tr');
      const plain = cells('#tally tbody tr:not([aria-current="true"])');
      return { tints: avgCells.map((td) => css(td).backgroundColor),
               plainName: css(plain[0]).backgroundColor,
               rule: [css(avgCells[0]).borderTopWidth, css(plain[0]).borderTopWidth],
               slant: [css(avgCells[0]).fontStyle, css(plain[0]).fontStyle],
               red: [...document.querySelectorAll('#tally tfoot .llm')].length };
    });
    ok(apart.rule[0] !== apart.rule[1] || apart.slant[0] !== apart.slant[1],
       'the average row is set apart from the rows above it; got '
         + JSON.stringify(apart));
    // (plain: the same background as the score's cell, which is never
    // tinted)
    same([tone(apart.tints[1]), apart.tints[1] === apart.tints[2],
          apart.tints[3] === apart.tints[5], apart.tints[4] === apart.tints[5],
          apart.red],
         ['red', true, true, true, 0],
         'the average row is tinted where it leans and plain where it is'
           + ' on the fence; got ' + JSON.stringify(apart.tints));
    same(said.pctHues.length, 2 * 4 + 2,
         'a certainty for each poem in each row, and in the average row');
    ok(said.pctHues.every((h) => h !== said.red),
       'no certainty in the tally is LLM-red; got ' + JSON.stringify(said));
    // There is no dark mode (dreev, 2026-11-28: "can we just kill dark
    // mode altogether?"): every color on the revealed page is the same
    // whichever color scheme the visitor's system prefers.
    const colors = () => page.evaluate(() => [...document.querySelectorAll('*')]
      .map((el) => {
        const c = getComputedStyle(el);
        return (el.id || el.tagName) + ': ' + [c.color, c.backgroundColor,
          c.borderTopColor, c.backgroundImage, c.fill, c.stroke].join(' | ');
      }));
    const inLight = await colors();
    await page.emulateMediaFeatures(
      [{ name: 'prefers-color-scheme', value: 'dark' }]);
    const inDark = await colors();
    await page.emulateMediaFeatures(
      [{ name: 'prefers-color-scheme', value: 'light' }]);
    const differ = inLight.findIndex((x, k) => x !== inDark[k]);
    ok(differ === -1, 'the page looks the same to a visitor who prefers dark'
       + ' colors; got, for the first element that differs: '
       + JSON.stringify([inLight[differ], inDark[differ]]));
    // [LEG] On the square: her own dot, a bright dot for each other
    // person, and a star where reality is, at the true corner. A
    // legend says which mark is which, each line led by the mark
    // itself.
    const plot = await page.evaluate(() => {
      const $ = (i) => document.getElementById(i);
      const css = (el) => getComputedStyle(el);
      const shown = (el) => !!el && el.getClientRects().length > 0;
      const other = document.querySelector('#others .odot');
      const mark = (el) => (el.querySelector('svg')
        ? css(el.querySelector('svg')).fill : css(el).backgroundColor);
      return {
        star: { shown: shown($('star')),
                at: [parseFloat($('star').style.left),
                     parseFloat($('star').style.bottom)] },
        fills: [mark($('dot')), mark(other), mark($('star'))],
        other: { fill: css(other).backgroundColor, edge: css(other).borderTopColor,
                 edgeWidth: parseFloat(css(other).borderTopWidth),
                 strength: parseFloat(css(other).opacity) },
        legend: { shown: shown($('legend')),
                  lines: [...document.querySelectorAll('#legend li')].map((li) =>
                    ({ text: li.textContent.trim(),
                       mark: li.firstElementChild ? mark(li.firstElementChild) : null,
                       ink: css(li).color })) },
        red: window.llmReds()[0],
        gradient: css($('pad')).backgroundImage,
      };
    });
    same(plot.star, { shown: true, at: TRUE }, 'a star marks the true corner');
    // Other people's dots can sit anywhere on the square, so each must
    // stand out from whatever is behind it: its fill or its edge has
    // 3:1 contrast (WCAG 1.4.11, for graphics) with the square, at both
    // ends of its gradient and between them.
    const [lo, hi] = rgbs(plot.gradient);
    const along = (t) => lo.map((ch, k) => ch + (hi[k] - ch) * t);
    const standout = [0, 0.25, 0.5, 0.75, 1].map((t) => +Math.max(
      contrast(rgbs(plot.other.fill)[0], along(t)),
      contrast(rgbs(plot.other.edge)[0], along(t))).toFixed(1));
    ok(plot.other.strength === 1 && plot.other.edgeWidth >= 1
       && standout.every((x) => x >= 3),
       'other people\'s dots stand out anywhere on the square; got '
         + JSON.stringify([plot.other, standout]));
    same(new Set(plot.fills).size, 3,
         'her dot, the others\' dots and the star are three different'
           + ' colors; got ' + JSON.stringify(plot.fills));
    same([plot.legend.shown, plot.legend.lines.map((l) => l.mark)],
         [true, plot.fills],
         'the legend shows the three marks, in the square\'s own colors');
    // The legend stands to the right of the square, alongside it, where
    // the page is wide enough for that, and under the square and poem
    // A's axis where it is not. Either way all of it is on the screen.
    const legendSits = () => page.evaluate(() => {
      const r = (sel) => document.querySelector(sel).getBoundingClientRect();
      const [pad, legend, xax] = [r('#pad'), r('#legend'), r('.xax')];
      return { beside: legend.left >= pad.right && legend.top >= pad.top
                       && legend.bottom <= pad.bottom,
               under: legend.top >= xax.bottom && legend.left >= pad.left - 1,
               onScreen: legend.left >= 0
                 && legend.right <= document.documentElement.clientWidth };
    });
    same(await legendSits(), { beside: true, under: false, onScreen: true },
         'on a wide screen the legend stands to the right of the square');
    await page.setViewport({ width: ROOMY, height: DESKTOP.height });
    same(await legendSits(), { beside: true, under: false, onScreen: true },
         'at ' + ROOMY + 'px wide there is just room for it beside the square');
    await page.setViewport({ width: ROOMY - 1, height: DESKTOP.height });
    same(await legendSits(), { beside: false, under: true, onScreen: true },
         'a pixel narrower, it goes under the square');
    await page.setViewport(DESKTOP);
    ok(plot.legend.lines.every((l) => l.text !== '' && l.ink !== plot.red)
       && new Set(plot.legend.lines.map((l) => l.text)).size === 3,
       'each line of the legend has words of its own, not LLM-red; got '
         + JSON.stringify(plot.legend.lines));
    // [TRI] The case file below is collapsed, and says so with the
    // standard disclosure triangle, which turns when it opens.
    const tri = () => page.$eval('#after details > summary', (el) => {
      const c = getComputedStyle(el);
      return [c.display, c.listStyleType, el.parentElement.open];
    });
    same(await tri(), ['list-item', 'disclosure-closed', false],
         'collapsed, the case file shows a closed triangle');
    await page.click('#after details > summary');
    same(await tri(), ['list-item', 'disclosure-open', true],
         'expanded, an open one');
    // [PRO] With everything on the page now showing: no text an LLM
    // wrote (the red text) says I, me, my, mine, we, us or our.
    same(await firstPersons(page), [],
         'no first-person pronoun in the LLM-written text of the reveal,'
           + ' the tally and the case file');
    // [TRI] "Consistency about such things in general": every stop in
    // the tab order, from the square to the last link, wears the same
    // focus ring.
    const stops = await page.evaluate(() => {
      document.activeElement.blur();
      window.scrollTo(0, 0);
      return [...document.querySelectorAll(
        'a[href], button, input, summary, [tabindex]')]
        .filter((el) => !el.disabled && el.getClientRects().length > 0).length;
    });
    // (Tab starts from wherever the last click was and passes through
    // the browser's own controls, where the page's body has the focus,
    // on its way round: one press more than there are stops)
    const rings = [];
    for (let i = 0; i < stops + 1; i++) {
      await page.keyboard.press('Tab');
      rings.push(await page.evaluate(() => {
        const el = document.activeElement;
        const c = getComputedStyle(el);
        const again = el.dataset.tabbed === 'yes';
        el.dataset.tabbed = 'yes';
        return { stop: el.id || el.tagName.toLowerCase(), again,
                 ring: [c.outlineStyle, c.outlineWidth, c.outlineOffset,
                        c.outlineColor === c.color ? 'its own color'
                                                   : c.outlineColor] };
      }));
    }
    const odd = rings.filter((r) => r.stop !== 'body' && JSON.stringify(r.ring)
      !== JSON.stringify(['solid', '3px', '2px', 'its own color']));
    ok(stops >= 5 && rings.every((r) => !r.again)
       && rings.filter((r) => r.stop !== 'body').length === stops,
       'Tab visits each of the ' + stops + ' focusable things once; got '
         + JSON.stringify(rings.map((r) => r.stop)));
    same(odd, [], 'every stop in the tab order wears the same focus ring:'
         + ' solid, 3px, 2px off, in its own color');
    await page.screenshot({ path: path.join(SHOTS, 'desktop-revealed.png'),
                            fullPage: true });

    // Replicata (continued): Trixie reloads the page.
    // Expectata: the answer is already revealed, with her dot where
    //   she left it, and the page says the guess on record is from an
    //   earlier visit. Nothing new is sent.
    await page.reload({ waitUntil: 'load' });
    const back = await until(page, (z) => z.reveal,
                             'a returning guesser sees the answer');
    same([back.apai, back.bpai, back.rec], [72, 38, REC.earlier],
         'the returning guesser\'s dot and status come from the record');
    same(back.snym, { shown: true, disabled: true, value: 'Trixie' },
         'the grayed name field shows the name on record');
    same(await firstPersons(page), [],
         'no first-person pronoun in the line about an earlier visit');
    same(posts(world).length, 1, 'returning sends no second POST');

    // Replicata (continued): the operator deletes her row from the
    //   sheet, and she reloads.
    // Expectata: the sheet is the only memory. She is a stranger
    //   again: answer hidden, lock button back.
    world.gas.__ss.sheets.guesses.cells.pop();
    const asks = gets(world).length;
    await page.reload({ waitUntil: 'load' });
    await until(page, () => gets(world).length > asks,
                'the page asks the API for the guesses again');
    const anew = await never(page, (z) => z.reveal,
      'with her row deleted, the answer is hidden again');
    same(anew.lock, { shown: true, disabled: true },
         'with her row deleted, she can guess again');
    closeOut(world, 'Trixie\'s guess');
    await page.close();
  }

  {
    // Replicata: one browser, two tabs, both opened before any guess.
    //   Tab one locks in (72, 38). Tab two, none the wiser, locks in
    //   (10, 90).
    // Expectata: first write wins. Tab two reveals the answer with the
    //   dot at (72, 38), says the guess on record is the earlier one,
    //   and the sheet holds one row.
    const world = makeWorld();
    const prof = await profile();
    const one = await openPage(world, prof);
    const two = await openPage(world, prof);
    await one.bringToFront();
    await aim(one, 72, 38);
    await one.type('#snym', 'Trixie');
    await lockIn(one);
    await until(one, (z) => z.reveal, 'tab one reveals');
    await two.bringToFront();
    await aim(two, 10, 90);
    await two.type('#snym', 'Trixie II');
    await lockIn(two);
    const s = await until(two, (z) => z.reveal, 'tab two reveals');
    same([s.apai, s.bpai, s.rec], [72, 38, REC.earlier],
         'tab two shows the first guess as the one on record');
    same(sheetRows(world).map((r) => r.slice(1, 4)), [['Trixie', 72, 38]],
         'the sheet holds only the first guess');
    closeOut(world, 'two tabs');
    await one.close();
    await two.close();
  }

  {
    // Replicata: a returning guesser on a slow connection: the page's
    //   opening GET is still in flight when they place the dot, type a
    //   name and click the lock button.
    // Expectata: the page waits for the guesses before sending
    //   anything. When they arrive and show this browser already
    //   guessed, the answer is revealed from the record and NO POST is
    //   ever sent.
    const world = makeWorld();
    const prof = await profile();
    const first = await openPage(world, prof);
    const me = (await snap(first)).dvid;
    await first.close();
    seed(world, [{ dvid: me, snym: 'Trixie', apai: 72, bpai: 38 }]);
    world.hold.GET = defer();
    const page = await openPage(world, prof);
    await aim(page, 10, 90);
    await page.type('#snym', 'Trixie');
    await lockIn(page);
    await never(page, (z) => z.reveal || posts(world).length > 0,
                'nothing is sent or revealed before the guesses arrive');
    same(posts(world).length, 0, 'no POST while the opening GET is in flight');
    world.hold.GET.go();
    const s = await until(page, (z) => z.reveal,
                          'the record reveals the answer');
    same([s.apai, s.bpai, s.rec], [72, 38, REC.earlier],
         'the earlier guess is the one shown');
    await never(page, () => posts(world).length > 0,
                'no POST follows the reveal');
    closeOut(world, 'a slow returning guesser');
    await page.close();
  }

  {
    // Replicata: a stranger on a slow connection clicks the lock button
    //   while the page's opening GET is still in flight; the GET then
    //   arrives, listing three earlier guesses.
    // Expectata: the POST goes out only after the GET has landed, so a
    //   late GET can never overwrite the reply to the save. All four
    //   guesses end up in the tally.
    const world = makeWorld();
    seed(world, others);
    world.hold.GET = defer();
    const page = await openPage(world, await profile());
    await aim(page, 72, 38);
    await page.type('#snym', 'Trixie');
    await lockIn(page);
    await never(page, () => posts(world).length > 0,
                'the save waits for the opening GET');
    world.hold.GET.go();
    const s = await until(page, (z) => z.reveal, 'then saves and reveals');
    same([s.rec, s.names.length, s.otherDots], [REC.recorded, 4, 3],
         'the tally has everyone');
    closeOut(world, 'a slow stranger');
    await page.close();
  }

  {
    // Replicata: a stranger locks in a guess, and Google's relay
    //   answers the save with its HTML "Page Not Found" (as it
    //   sometimes does) instead of the script's JSON. The visitor
    //   retries after the relay recovers.
    // Expectata: the answer stays hidden. The page says the save
    //   failed and shows the diagnostic (the 404). The sheet stays
    //   empty until the visitor retries, then the save reveals.
    const world = makeWorld();
    const page = await openPage(world, await profile());
    await aim(page, 72, 38);
    await page.type('#snym', 'Trixie');
    world.net.POST = 'bounce';
    await lockIn(page);
    const s = await until(page, (z) => z.fail, 'a bounced save says so');
    ok(!s.reveal && s.seals.length === 0,
       'a bounced save reveals nothing');
    ok(/404/.test(s.why), 'the failure shows the diagnostic; got ' + s.why);
    same(s.lock.disabled, true, 'the lock stays grayed after a failure');
    same(await firstPersons(page), [],
         'no first-person pronoun in the diagnostic or the retry button');
    ok(!await page.$('#gShow'), 'no button reveals an unconfirmed guess');
    same(sheetRows(world), [], 'the sheet stays empty');
    same(posts(world).length, 1, 'a 404 is reported on the first POST');
    world.net.POST = 'ok';
    await page.click('#retry');
    const t = await until(page, (z) => z.reveal, 'the confirmed retry reveals');
    same([t.rec, t.seals, t.mine, posts(world).length],
         [REC.recorded, [KEY.ai], [true], 2],
         'the manual retry saves the guess and reveals the answer');
    same(sheetRows(world).map((r) => r.slice(1, 4)), [['Trixie', 72, 38]],
         'the sheet holds the original guess once');
    closeOut(world, 'a bounced save');
    await page.close();
  }

  {
    // Replicata: a stranger locks in a guess on a day when Sheets
    //   stores a cell as something other than what it was handed, so
    //   Code.gs refuses the save.
    // Expectata: the server's own words reach the page: the failure
    //   shows Code.gs's diagnostic, whole, down to its marching orders.
    const world = makeWorld();
    const page = await openPage(world, await profile());
    await aim(page, 72, 38);
    await page.type('#snym', 'Trixie');
    world.gas.__world.mangle = (v) => typeof v === 'string'
      ? v.toUpperCase() : v;
    await lockIn(page);
    const s = await until(page, (z) => z.fail, 'a refused save says so');
    ok(/Sheets stored.*TRIXIE.*instead of.*Trixie.*fix it in the sheet/
       .test(s.why) && !s.reveal,
       'the server\'s refusal is shown whole, the answer is not; got '
         + s.why);
    same(posts(world).length, 1, 'a server refusal is reported on the first POST');
    closeOut(world, 'a refused save');
    await page.close();
  }

  {
    // Replicata: the wire dies. A stranger opens the page (the opening
    //   GET fails), places the dot, types a name and locks in (the
    //   POST fails too), then retries once the wire is back.
    // Expectata: the failed save says so with the guess held in place.
    //   The answer stays hidden until the original guess is recorded.
    const world = makeWorld();
    world.net.GET = 'down';
    world.net.POST = 'down';
    const page = await openPage(world, await profile());
    await aim(page, 72, 38);
    await page.type('#snym', 'Trixie');
    await page.type('#email', 'trixie@example.org');
    await lockIn(page);
    const s = await until(page, (z) => z.fail, 'a dead wire says so');
    ok(s.why !== '' && !s.reveal, 'the failure is explained');
    same([s.snym, s.email, s.lock, s.padDone, s.apai, s.bpai],
         [{ shown: true, disabled: true, value: 'Trixie' },
          { shown: true, disabled: true, value: 'trixie@example.org' },
          { shown: true, disabled: true }, true, 72, 38],
         'the locked fields and dot keep the guess intact');
    same(posts(world).length, 2, 'the dead connection gets one automatic retry');
    world.net.GET = 'ok';
    world.net.POST = 'ok';
    await never(page, (z) => z.reveal || !z.fail || posts(world).length > 2,
                'restoring the connection leaves the decision to the visitor');
    await page.click('#retry');
    const t = await until(page, (z) => z.reveal, 'the confirmed retry reveals');
    same([t.rec, t.mine, posts(world).length], [REC.recorded, [true], 3],
         'the manual retry produces one confirmed save');
    same(sheetRows(world).map((r) => [...r.slice(1, 4), unhushed(r[6])]),
         [['Trixie', 72, 38, 'trixie@example.org']],
         'the sheet holds the original prediction, name and email once');
    closeOut(world, 'a dead wire');
    await page.close();
  }

  for (const landed of [false, true]) {
    // Replicata: A submits, gets no reply to either POST, and follows
    //   the advice to reload once the connection is back. The server
    //   either missed the request or recorded it before the reply died.
    // Expectata: the opening GET settles first. A sees the original
    //   guess recorded exactly once without retyping anything. Only a
    //   missing guess needs another POST, with the original ciphertext.
    //   The plaintext email never enters browser storage. Once the
    //   record is confirmed the tab forgets the pending request.
    const world = makeWorld();
    world.net.POST = 'down';
    const page = await openPage(world, await profile());
    await aim(page, 72, 38);
    await page.type('#snym', 'A');
    const email = 'trixie@example.org';
    await page.type('#email', email);
    await lockIn(page);
    const failed = await until(page, (z) => z.fail, 'the lost replies surface');
    const attempts = posts(world);
    same(attempts.length, 2, 'two POSTs failed to return a reply');
    const body = attempts[0].body;
    const { hush, dvid } = JSON.parse(body);
    const storage = () => page.evaluate(() =>
      JSON.stringify([localStorage, sessionStorage]));
    ok(!(await storage()).includes(email), 'no plaintext email in browser storage');
    if (landed) seed(world, [JSON.parse(body)]);
    world.net.POST = 'ok';
    world.hold.GET = defer();
    await page.reload({ waitUntil: 'load' });
    await until(page, () => gets(world).length === 2, 'reload checks for a record');
    await never(page, (z) => z.reveal || posts(world).length > 2,
                'the tab waits for the opening GET before resubmitting');
    world.hold.GET.go();
    const back = await until(page, (z) => z.reveal,
                             'reload confirms the original guess without reentry');
    same([back.dvid, back.snym.value, back.apai, back.bpai, back.mine],
         [failed.dvid, 'A', 72, 38, [true]], 'the original guess is revealed');
    same(posts(world).slice(2).map((c) => c.body), landed ? [] : [body],
         'reload only resends the identical request when the GET finds no record');
    same(sheetRows(world).map((r) => [...r.slice(0, 4), r[6]]),
         [[dvid, 'A', 72, 38, hush]], 'one row with the original encrypted email');
    same(unhushed(hush), email, 'the original email decrypts correctly');
    const saved = await storage();
    ok(!saved.includes(hush) && !saved.includes(email),
       'confirmation clears the pending email and ciphertext from browser storage');
    const count = posts(world).length;
    await page.reload({ waitUntil: 'load' });
    await until(page, (z) => z.reveal, 'another reload finds the confirmed guess');
    same(posts(world).length, count, 'another reload sends no POST');
    closeOut(world, landed ? 'reload after a lost reply'
                           : 'reload after a lost request');
    await page.close();
  }

  {
    // Replicata: session storage is full when A submits on a healthy
    //   connection. Expectata: the write failure is reported in the
    //   console and the guess still reaches the sheet exactly once.
    const world = makeWorld();
    const page = await openPage(world, await profile());
    await page.evaluate(() => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (this === sessionStorage) {
          throw new DOMException('Storage is full', 'QuotaExceededError');
        }
        return setItem.call(this, key, value);
      };
    });
    await aim(page, 72, 38);
    await page.type('#snym', 'A');
    await lockIn(page);
    const t = await until(page, (z) => z.reveal, 'the healthy save reveals');
    same([posts(world).length, sheetRows(world).map((r) => r.slice(1, 4)),
          t.mine], [1, [['A', 72, 38]], [true]],
         'a full session store does not cost the guess');
    ok(world.warnings.some((w) => /quota|storage/i.test(w)),
       'the console reports the session storage failure; got '
         + JSON.stringify(world.warnings));
    closeOut(world, 'session storage full');
    await page.close();
  }

  for (const skip of [false, true]) {
    // Replicata: a save fails. Before the tab reloads on a healthy
    //   connection, either the browser changes hands (a new dvid) or
    //   the visitor deliberately navigates to the secret address.
    // Expectata: neither action sends the old submission. The next
    //   visitor gets a fresh square; the secret address shows results.
    const world = makeWorld();
    world.net.POST = 'down';
    const page = await openPage(world, await profile());
    await aim(page, 72, 38);
    await page.type('#snym', 'A');
    await lockIn(page);
    const first = await until(page, (z) => z.fail, 'the first save failed');
    const before = posts(world).length;
    world.net.POST = 'ok';
    if (!skip) await page.evaluate(() => localStorage.removeItem('tricksy-dvid'));
    await page.goto(skip ? SITE + '?' + SKIP : SITE, { waitUntil: 'load' });
    await until(page, () => gets(world).length === 2, 'the new visit checks the sheet');
    if (skip) await until(page, (z) => z.reveal, 'the secret address reveals');
    const t = await never(page, (z) =>
      z.reveal !== skip || posts(world).length !== before,
      'neither a hand-off nor a skip submits the previous guess');
    same([t.dvid === first.dvid, t.snym.value, t.apai, t.bpai, sheetRows(world)],
         [skip, '', 50, 50, []], 'no old guess on the page or in the sheet');
    closeOut(world, skip ? 'skip with an unconfirmed guess'
                         : 'hand-off with an unconfirmed guess');
    await page.close();
  }

  {
    // Replicata: the opening GET fails, but by the time the stranger
    //   locks in, the API is back.
    // Expectata: the save works and the tally is built from the save's
    //   own reply.
    const world = makeWorld();
    seed(world, others);
    world.net.GET = 'bounce';
    const page = await openPage(world, await profile());
    await aim(page, 72, 38);
    await page.type('#snym', 'Trixie');
    await lockIn(page);
    const s = await until(page, (z) => z.reveal, 'the save reveals');
    same([s.rec, s.names.length], [REC.recorded, 4],
         'the tally comes from the save\'s reply');
    closeOut(world, 'a failed opening GET');
    await page.close();
  }

  // [POL] Polling, tauction's way. In these quals the page's poll
  // period is squeezed to a tenth of a second (world.tick).
  const zed = { dvid: uuid(9), snym: 'Zed', apai: 30, bpai: 80 };
  // Trixie guesses in a world where three others have, and stays on
  // the revealed page
  const revealed = async (world) => {
    seed(world, others);
    const page = await openPage(world, await profile());
    await aim(page, 72, 38);
    await page.type('#snym', 'Trixie');
    await lockIn(page);
    await until(page, (z) => z.reveal && z.names.length === 4,
                'the save reveals four guesses');
    await still(page);
    return page;
  };
  // the tab is hidden behind another, or brought back into view
  const see = (page, state) => page.evaluate((st) => {
    Object.defineProperty(document, 'visibilityState',
                          { configurable: true, get: () => st });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);

  {
    // Replicata: Laurie, Gabe and Danny have guessed. Trixie guesses,
    //   stays on the revealed page, and sorts the table by name. Then
    //   Zed, somewhere else, guesses.
    // Expectata: from the reveal on, the page takes the sheet's pulse
    //   every POLL_MS: it asks the sheet's public CSV face for the
    //   count of guesses. While that count matches the guesses in
    //   hand, the API is left alone. When Zed's guess changes it, the
    //   page reads the API once, and his row and his dot appear, with
    //   the table still sorted by name and the heading she clicked
    //   still in focus.
    const world = makeWorld();
    world.tick = 100;
    const page = await revealed(world);
    await until(page, () => world.pulses.length >= 3,
                'the revealed page takes the pulse again and again');
    const asked = new URL(world.pulses[0]);
    same([asked.origin + asked.pathname, Object.fromEntries(asked.searchParams)],
         ['https://docs.google.com/spreadsheets/d/' + SHEET + '/gviz/tq',
          { tqx: 'out:csv', sheet: 'guesses', headers: '1',
            tq: 'select count(A)' }],
         'the pulse asks the sheet\'s CSV face for the count of guesses');
    same(new Set(world.pulses).size, 1, 'every pulse asks the same thing');
    same(gets(world).length, 1, 'a matching count leaves the API alone');
    await page.click('#tally thead th:first-child button');
    seed(world, [zed]);
    const s = await until(page, (z) => z.names.length === 5,
                          'Zed\'s guess arrives on its own');
    same([s.names, s.otherDots, s.heads[0][1]],
         [['Danny', 'Gabe', 'Laurie', 'Trixie', 'Zed'], 4, 'ascending'],
         'his row and his dot are in, and the table is still sorted by name');
    same([s.summary, s.foot.length], ['', 1],
         'still no words above the table, and one average row under it');
    same(await page.evaluate(() => document.activeElement
      === document.querySelector('#tally thead th button')), true,
         'the heading she clicked is still in focus');
    const taken = world.pulses.length;
    await until(page, () => world.pulses.length >= taken + 3,
                'the pulse goes on');
    same(gets(world).length, 2, 'one API read for the news, none after it');
    closeOut(world, 'news of a new guess');
    await page.close();
  }

  {
    // Replicata: Trixie, on the revealed page, switches to another
    //   tab. Zed guesses. She comes back.
    // Expectata: a hidden tab takes no pulse and hears no news. Back
    //   in view, it catches up.
    const world = makeWorld();
    world.tick = 100;
    const page = await revealed(world);
    await until(page, () => world.pulses.length >= 1, 'a pulse in view');
    await see(page, 'hidden');
    // (a pulse already on its way may still land)
    await new Promise((r) => setTimeout(r, 150));
    const taken = world.pulses.length;
    seed(world, [zed]);
    await never(page, (z) => z.names.length !== 4,
                'a hidden tab hears no news');
    same(world.pulses.length, taken, 'a hidden tab takes no pulse');
    await see(page, 'visible');
    await until(page, (z) => z.names.length === 5,
                'back in view, the page catches up');
    closeOut(world, 'a hidden tab');
    await page.close();
  }

  {
    // Replicata: the same, where the poll period is a whole minute, so
    //   that no tick falls inside the qual.
    // Expectata: coming back to the tab looks for news at once,
    //   without waiting for the next tick.
    const world = makeWorld();
    world.tick = 60000;
    const page = await revealed(world);
    await see(page, 'hidden');
    seed(world, [zed]);
    same(world.pulses, [], 'no tick has come');
    await see(page, 'visible');
    await until(page, (z) => z.names.length === 5,
                'coming back to the tab looks for news at once');
    same(world.pulses.length, 1, 'with one pulse');
    closeOut(world, 'coming back to a tab');
    await page.close();
  }

  for (const weather of ['unshared', 'down']) {
    // Replicata: the sheet's CSV face won't give a pulse: it answers
    //   401 with a login page (a sheet shared with nobody, as curl
    //   sees it), or the fetch fails (a dead wire, and also how a
    //   browser sees an unshared sheet). Trixie is on the revealed
    //   page, and Zed guesses.
    // Expectata: that is weather. The page stays as it was, nothing
    //   throws, the console gets the diagnostic, and the page keeps
    //   trying. A failed pulse is never followed by an API read: that
    //   would spend the quota the pulse exists to save.
    const world = makeWorld();
    world.tick = 100;
    world.net.PULSE = weather;
    const page = await revealed(world);
    await until(page, () => world.pulses.length >= 3,
                'the page keeps taking the pulse');
    seed(world, [zed]);
    const s = await never(page, (z) => z.names.length !== 4 || !z.reveal,
                          'without a pulse there is no news');
    same([s.names.length, gets(world).length], [4, 1],
         'a failed pulse is not followed by an API read');
    ok(world.warnings.length > 0 && world.warnings.every((w) => /pulse|fetch/i.test(w))
       && (weather !== 'unshared' || /401/.test(world.warnings[0])),
       'the console gets the diagnostic; got '
         + JSON.stringify(world.warnings.slice(0, 2)));
    closeOut(world, 'no pulse (' + weather + ')');
    await page.close();
  }

  {
    // Replicata: Trixie is on the revealed page and Zed guesses, but
    //   Google's relay bounces the page's API reads for a while.
    // Expectata: weather again: the page stays as it was and asks
    //   again on each tick. The first read that works brings the news.
    const world = makeWorld();
    world.tick = 100;
    const page = await revealed(world);
    world.net.GET = 'bounce';
    seed(world, [zed]);
    await until(page, () => gets(world).length >= 3,
                'the page asks the API again on each tick');
    const s = await snap(page);
    same([s.names.length, s.reveal], [4, true], 'a bounced read changes nothing');
    world.net.GET = 'ok';
    await until(page, (z) => z.names.length === 5,
                'the first read that works brings the news');
    closeOut(world, 'a bounced poll');
    await page.close();
  }

  {
    // Replicata: nobody has guessed. The wire to the API is dead when
    //   a stranger opens the secret address. Then the wire comes back,
    //   and Zed guesses.
    // Expectata: the revealed page, which said that the guesses can't
    //   be loaded, stops saying so as soon as a read works (the table
    //   is empty: nobody is on record). Then Zed's row and dot arrive.
    const world = makeWorld();
    world.tick = 100;
    world.gas.doGet({ parameter: {} });  // (the sheet has its empty tab)
    world.net.GET = 'down';
    const page = await openPage(world, await profile(), DESKTOP,
                                SITE + '?' + SKIP);
    const t = await until(page, (z) => z.reveal, 'the secret address reveals');
    ok(t.summary !== '' && t.names.length === 0,
       'the tally says the guesses can\'t be loaded; got '
         + JSON.stringify(t.summary));
    world.net.GET = 'ok';
    const u = await until(page, (z) => z.summary === '',
      'once a read works, the page stops saying so');
    same([u.names, u.foot], [[], []],
         'nobody is on record, so the table is empty and has no average');
    seed(world, [zed]);
    await until(page, (z) => z.names.length === 1 && z.otherDots === 1,
                'then Zed\'s guess arrives');
    closeOut(world, 'a failed opening read heals');
    await page.close();
  }

  {
    // Replicata: Laurie, Gabe and Danny have guessed. A stranger who
    //   would rather not guess opens the secret address that skips the
    //   test ([SEC]), then clicks the square.
    // Expectata: the page shows the answer once its opening read
    //   lands: the seal on the AI's poem, both bylines, the star, the
    //   legend, the after-matter, and the table of the three guesses,
    //   most accuracy points first,
    //   with a white dot for each and the average guess under them.
    //   The stranger has no guess: no row is marked as theirs, and
    //   their dot stays where it started, mid-square, without the
    //   pulse or the sticky note that ask for a drag (the square takes
    //   none now: the click leaves it be), so the two sentences under
    //   the square say 50/50 for both poems. The name field (empty) and
    //   Submit stay in place, grayed. The status line is the skip's.
    //   Nothing is sent: one GET, no POST, the sheet as it was. And
    //   from then on the page takes the pulse, as any revealed page
    //   does.
    const world = makeWorld();
    world.tick = 100;
    seed(world, others);
    const page = await openPage(world, await profile(), DESKTOP,
                                SITE + '?' + SKIP);
    const s = await until(page, (z) => z.reveal,
                          'the secret address shows the answer');
    same(s.seals, [KEY.ai], 'the seal lands on the AI\'s poem');
    same(s.who, { A: KEY.ai === 'A' ? KEY.aiWho : KEY.huWho,
                  B: KEY.ai === 'B' ? KEY.aiWho : KEY.huWho },
         'both poems get their bylines');
    same(s.rec, REC.skipped, 'the status line is the one for a skip');
    same([s.lock, s.snym, s.email, s.after],
         [{ shown: true, disabled: true },
          { shown: true, disabled: true, value: '' },
          { shown: true, disabled: true, value: '' }, true],
         'Submit and the empty name and email fields stay in place,'
           + ' grayed, and the after-matter arrives');
    same(await page.evaluate(() => ['legend', 'star']
      .map((i) => document.getElementById(i).getClientRects().length > 0)),
         [true, true], 'the legend and the star are shown');
    same([s.names, s.scores], [ranked(others).map((g) => g.snym),
                               ranked(others).map(accuracy)],
         'the table lists the three guesses, most accuracy points first');
    same([s.mine, s.otherDots, s.foot.length], [[false, false, false], 3, 1],
         'no row is the stranger\'s; a white dot for each of the three; the'
           + ' average guess under them');
    same([s.apai, s.bpai, s.postit], [50, 50, false],
         'the stranger\'s dot stays mid-square, with no sticky note');
    same(await page.evaluate(() => document.getElementById('dot')
      .classList.contains('fresh')), false, 'the dot does not pulse');
    same(s.lines.map(reads), [['50/50'], ['50/50']],
         'the two sentences under the square say 50/50 for both poems');
    const box = await page.evaluate(() => {
      const el = document.getElementById('pad');
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    });
    await page.mouse.click(box.x + box.w * 0.72, box.y + box.h * 0.62);
    const t = await snap(page);
    same([t.apai, t.bpai, t.lock.disabled], [50, 50, true],
         'a click on the square after the skip moves nothing');
    same([gets(world).length, posts(world).length, sheetRows(world).length],
         [1, 0, 3], 'one GET, no POST, the sheet as it was');
    await until(page, () => world.pulses.length >= 2,
                'the page takes the pulse from the reveal on');
    same(await firstPersons(page), [],
         'no first-person pronoun in what the skip shows');
    await page.screenshot({ path: path.join(SHOTS, 'desktop-skip.png'),
                            fullPage: true });
    closeOut(world, 'the secret address');
    await page.close();
  }

  {
    // Replicata: Trixie guesses on her browser, then opens the secret
    //   address there.
    // Expectata: the page she gets on any visit: her dot where she left
    //   it, her name in the grayed field, her row marked as hers, a
    //   white dot for each of the other three, and the status line for
    //   a guess from an earlier visit. Nothing new is sent.
    const world = makeWorld();
    seed(world, others);
    const page = await openPage(world, await profile());
    await until(page, () => gets(world).length === 1,
                'the page asks the API for the guesses');
    await aim(page, 72, 38);
    await page.type('#snym', 'Trixie');
    await lockIn(page);
    await until(page, (z) => z.reveal, 'her save reveals the answer');
    await page.goto(SITE + '?' + SKIP, { waitUntil: 'load' });
    const back = await until(page, (z) => z.reveal && z.names.length === 4,
                             'the secret address shows her the answer');
    same([back.apai, back.bpai, back.rec], [72, 38, REC.earlier],
         'her dot and the status line come from her record');
    same(back.snym, { shown: true, disabled: true, value: 'Trixie' },
         'the grayed name field shows her name');
    const all = others.concat([{ snym: 'Trixie', apai: 72, bpai: 38 }]);
    same([back.mine, back.otherDots],
         [ranked(all).map((g) => g.snym === 'Trixie'), 3],
         'her row alone is marked as hers, and the other three are dots');
    same(posts(world).length, 1, 'the secret address sends no second POST');
    closeOut(world, 'the secret address, after a guess');
    await page.close();
  }

  {
    // Replicata: the wire to the API is dead. A stranger opens the
    //   secret address.
    // Expectata: the answer is shown all the same, once the opening
    //   read has failed, and the tally says that the guesses can't be
    //   loaded. Nothing is sent but the one failed GET.
    const world = makeWorld();
    world.gas.doGet({ parameter: {} });  // (the sheet has its empty tab)
    world.net.GET = 'down';
    const page = await openPage(world, await profile(), DESKTOP,
                                SITE + '?' + SKIP);
    const t = await until(page, (z) => z.reveal,
                          'the secret address shows the answer, read or no read');
    same(t.rec, REC.skipped, 'the status line is the one for a skip');
    ok(t.summary !== null && t.summary !== '' && t.names.length === 0,
       'the tally says the guesses can\'t be loaded; got '
         + JSON.stringify(t.summary));
    same([gets(world).length, posts(world).length], [1, 0],
         'one GET, no POST');
    same(await page.evaluate(() => {
      const notice = document.querySelector('#tally > p');
      return [getComputedStyle(notice).color === window.llmReds()[0],
              notice.querySelectorAll('.llm').length];
    }), [false, 0], 'the notice above the table is not LLM-red');
    same(await firstPersons(page), [],
         'no first-person pronoun in the notice about unloadable guesses');
    closeOut(world, 'the secret address on a dead wire');
    await page.close();
  }

  {
    // Replicata: a stranger on a slow connection opens the secret
    //   address and, while the page's opening GET is still in flight,
    //   places the dot, types a name and clicks Submit. The GET then
    //   arrives, listing three earlier guesses.
    // Expectata: a guess made before the answer was shown is saved, as
    //   from the plain address: nothing is shown or sent until the GET
    //   lands, then one POST, and the reveal is of the recorded guess,
    //   her dot where she put it and her row marked as hers.
    const world = makeWorld();
    seed(world, others);
    world.hold.GET = defer();
    const page = await openPage(world, await profile(), DESKTOP,
                                SITE + '?' + SKIP);
    await aim(page, 72, 38);
    await page.type('#snym', 'Trixie');
    await lockIn(page);
    await never(page, (z) => z.reveal || posts(world).length > 0,
                'nothing is shown or sent while the GET is out');
    world.hold.GET.go();
    const s = await until(page, (z) => z.reveal, 'then the save reveals');
    const all = others.concat([{ snym: 'Trixie', apai: 72, bpai: 38 }]);
    same([s.apai, s.bpai, s.rec, s.mine, posts(world).length],
         [72, 38, REC.recorded, ranked(all).map((g) => g.snym === 'Trixie'), 1],
         'her guess is saved once and shown, her row marked as hers');
    same(sheetRows(world).map((r) => r.slice(1, 4)).pop(), ['Trixie', 72, 38],
         'the sheet has her row');
    closeOut(world, 'the secret address, a guess while the read is out');
    await page.close();
  }

  {
    // Replicata: earlier guessers gave names that are markup:
    //   <img src=x onerror="window.pwned=1"> and <b>bold</b>. A
    //   stranger guesses and reads the tally.
    // Expectata: the names appear as the characters typed. No element
    //   is created from them and no script runs.
    const world = makeWorld();
    const evil = ['<img src=x onerror="window.pwned=1">', '<b>bold</b>'];
    seed(world, evil.map((name, i) => ({ dvid: uuid(i + 1), snym: name, apai: 10, bpai: 90 })));
    const page = await openPage(world, await profile());
    await aim(page, 72, 38);
    await page.type('#snym', 'Trixie');
    await lockIn(page);
    const s = await until(page, (z) => z.reveal, 'the save reveals');
    ok(evil.every((name) => s.names.includes(name)),
       'markup names are listed as typed; got ' + JSON.stringify(s.names));
    same(await page.evaluate(() => [
      document.querySelectorAll('#tally img, #tally b, #tally script').length,
      typeof window.pwned]), [0, 'undefined'],
      'no element is made of a name and no script runs');
    closeOut(world, 'markup names');
    await page.close();
  }

  {
    // Replicata: a stranger with a very long name types 45 characters
    //   into the name field and locks in.
    // Expectata: the field holds no more than the server's SNYM_MAX,
    //   so the page can't ask for what the server would refuse; the 40
    //   characters it holds are recorded as typed.
    const world = makeWorld();
    const SNYM_MAX = vm.runInContext('SNYM_MAX', world.gas);
    const page = await openPage(world, await profile());
    same(await page.$eval('#snym', (el) => el.maxLength), SNYM_MAX,
         'the name field\'s maxlength is the server\'s SNYM_MAX');
    await aim(page, 72, 38);
    const long = 'abcdefghij'.repeat(5).slice(0, 45);
    await page.type('#snym', long);
    // (Enter in the name field submits, as in any form)
    await page.keyboard.press('Enter');
    const s = await until(page, (z) => z.reveal, 'the save reveals');
    same([s.rec, sheetRows(world)[0][1]], [REC.recorded,
         long.slice(0, SNYM_MAX)], 'the longest legal name is recorded');
    closeOut(world, 'a long name');
    await page.close();
  }

  {
    // Replicata: Laurie, Gabe and Danny have guessed, giving no email.
    //   A stranger aims, types the name Trixie and the email
    //   trixie@example.org, and locks in. The page polls a while. Then
    //   she reloads.
    // Expectata: the email leaves the browser only hushed. The POST's
    //   hush is the email exactly as typed, encrypted, and the sheet's
    //   row holds that hush; the email itself is in no request the
    //   page makes, before the save or after it. After the reveal the
    //   email field stays in place, grayed, showing what she typed.
    //   unhush.js, given the private key, reads her email back out of
    //   the API's list, and an empty one for each of the other three.
    //   After the reload the grayed field is empty: the page can't read
    //   a hush.
    const world = makeWorld();
    world.tick = 100;
    seed(world, others);
    const page = await openPage(world, await profile());
    await aim(page, 72, 38);
    await page.type('#snym', 'Trixie');
    await page.type('#email', 'trixie@example.org');
    await lockIn(page);
    const s = await until(page, (z) => z.reveal, 'the save reveals');
    same([s.rec, posts(world).length], [REC.recorded, 1],
         'the guess is recorded, in one POST');
    const { hush } = JSON.parse(posts(world)[0].body);
    same(unhushed(hush), 'trixie@example.org',
         'the POST\'s hush is the email as typed, encrypted');
    same(sheetRows(world).pop()[6], hush, 'the sheet\'s row holds that hush');
    same(s.email, { shown: true, disabled: true, value: 'trixie@example.org' },
         'the email field stays in place, grayed, showing what was typed');
    await until(page, () => world.pulses.length >= 2,
                'the page polls from the reveal on');
    const plain = ['trixie@example.org',
                   encodeURIComponent('trixie@example.org')];
    same(world.wire.filter((w) => plain.some((p) => w.includes(p))), [],
         'the email itself, as typed or as an address carries it, is in no'
           + ' request the page makes');
    same(JSON.parse(world.gas.doGet({ parameter: {} }).body).guesses
      .map((g) => [g.snym, unhushed(g.hush)]),
         [['Laurie', ''], ['Gabe', ''], ['Danny', ''],
          ['Trixie', 'trixie@example.org']],
         'unhush.js reads each guess\'s email out of the API\'s list');
    await page.reload({ waitUntil: 'load' });
    const back = await until(page, (z) => z.reveal,
                             'after a reload the answer is shown');
    same([back.snym.value, back.email],
         ['Trixie', { shown: true, disabled: true, value: '' }],
         'after a reload the grayed email field is empty');
    closeOut(world, 'an email, given');
    await page.close();
  }

  {
    // Replicata: a stranger aims, types the name Trixie and, in the
    //   email field, "trixie at example.org", and presses Submit. Then
    //   she fixes it to "trixie@example.org" and presses Submit again.
    // Expectata: the first press sends nothing. The browser refuses
    //   the way browsers do, and the email field fusses as the name
    //   field does: it is invalid, takes the cursor, glows and shakes
    //   once. Nothing is frozen. The second press sends the guess,
    //   hushing the email as fixed.
    const world = makeWorld();
    const page = await openPage(world, await profile());
    await until(page, () => gets(world).length === 1,
                'the page asks the API for the guesses');
    await aim(page, 72, 38);
    await page.type('#snym', 'Trixie');
    await page.type('#email', 'trixie at example.org');
    await lockIn(page);
    // (at once, as for the name field: the shake lasts .4s)
    same(await page.evaluate(() => {
      const el = document.getElementById('email');
      return { valid: el.validity.valid,
               glow: getComputedStyle(el).boxShadow !== 'none',
               shaking: el.getAnimations().length > 0,
               cursor: document.activeElement === el };
    }), { valid: false, glow: true, shaking: true, cursor: true },
         'the email field is invalid, takes the cursor, glows and shakes');
    const s = await never(page, (z) => z.reveal || posts(world).length > 0,
                          'a malformed email sends nothing');
    same([s.lock.disabled, s.snym.disabled, s.email.disabled, s.padDone],
         [false, false, false, false], 'nothing is frozen');
    await page.$eval('#email', (el) => { el.value = ''; });
    await page.type('#email', 'trixie@example.org');
    await lockIn(page);
    await until(page, (z) => z.reveal, 'the fixed email is saved');
    same([posts(world).length,
          unhushed(JSON.parse(posts(world)[0].body).hush)],
         [1, 'trixie@example.org'], 'one POST, hushing the fixed email');
    closeOut(world, 'a malformed email');
    await page.close();
  }

  {
    // Replicata: a stranger types the longest email address there can
    //   be, 254 characters (RFC 5321 caps a path at 256 octets, its
    //   angle brackets included), and one character more, then locks
    //   in.
    // Expectata: the field holds the 254 characters and no more, and
    //   all 254 are hushed and read back whole: the longest email fits
    //   in what one hush can hold.
    const world = makeWorld();
    const page = await openPage(world, await profile());
    const longest = 'a'.repeat(64) + '@' + 'b'.repeat(63) + '.'
      + 'c'.repeat(63) + '.' + 'd'.repeat(61);
    same(longest.length, 254, 'the longest email is 254 characters');
    same(await page.$eval('#email', (el) => el.maxLength), 254,
         'the email field\'s maxlength is 254');
    await aim(page, 72, 38);
    await page.type('#snym', 'Trixie');
    await page.type('#email', longest + 'd');
    same((await snap(page)).email.value, longest,
         'the field holds 254 characters and no more');
    await lockIn(page);
    await until(page, (z) => z.reveal, 'the save reveals');
    same(unhushed(JSON.parse(posts(world)[0].body).hush), longest,
         'the longest email is hushed and read back whole');
    closeOut(world, 'the longest email');
    await page.close();
  }

  {
    // Replicata: the sheet holds hushes from before the page put a
    //   newline after the email it hushes. One visitor gave
    //   laurie@example.org, another gave no email. Read both with
    //   unhush.js.
    // Expectata: each email as it was typed.
    same(['laurie@example.org', ''].map((email) => unhushed(hushOf(email))),
         ['laurie@example.org', ''],
         'unhush.js reads hushes from before the newline');
  }

  {
    // Replicata: a stranger types a name with spaces around it and a
    //   leading apostrophe ("  't Hooft ") and locks in.
    // Expectata: the sheet and the tally hold exactly those
    //   characters: nothing is trimmed and the apostrophe survives.
    const world = makeWorld();
    const page = await openPage(world, await profile());
    await aim(page, 72, 38);
    await page.type('#snym', "  't Hooft ");
    await lockIn(page);
    const s = await until(page, (z) => z.reveal, 'the save reveals');
    same([sheetRows(world)[0][1], s.names], ["  't Hooft ", ["  't Hooft "]],
         'the name is recorded and listed exactly as typed');
    closeOut(world, 'an awkward name');
    await page.close();
  }

  {
    // Replicata: earlier guessers gave email addresses, or names with
    //   an "@" in them: laurie@sekrit1.example,
    //   Gabe <gabe@sekrit2.example>, @sekrit3 (a handle),
    //   a@sekrit4@sekrit5, and then two with the same part before the
    //   "@", b@sekrit7.example and b@sekrit6.example, in that order. A
    //   stranger guesses as trixie@sekrit8.example, reads the table,
    //   and sorts it by name, one way and then the other.
    // Expectata: the table shows nothing after a name's first "@"
    //   (dreev, 2026-11-28: "in the results table, don't show anything
    //   after the "@" (so we don't show full email addresses)"):
    //   laurie@, Gabe <gabe@, @, a@, b@, b@, trixie@. Nothing after an
    //   "@" is anywhere in the page's markup. The sheet still holds
    //   every name as typed. A sort by name goes by the names as the
    //   table shows them: the two b@ are a tie, so they keep their
    //   order of arrival either way.
    const world = makeWorld();
    const typed = ['laurie@sekrit1.example', 'Gabe <gabe@sekrit2.example>',
                   '@sekrit3', 'a@sekrit4@sekrit5', 'b@sekrit7.example',
                   'b@sekrit6.example'];
    const leans = [[10, 90], [90, 10], [40, 60], [30, 70], [20, 80], [15, 85]];
    seed(world, typed.map((snym, i) => ({ dvid: uuid(i + 1), snym,
                                          apai: leans[i][0], bpai: leans[i][1] })));
    const page = await openPage(world, await profile());
    await aim(page, 72, 38);
    await page.type('#snym', 'trixie@sekrit8.example');
    await lockIn(page);
    const s = await until(page, (z) => z.reveal, 'the save reveals');
    // (a name as the table should show it: up to and including its
    // first "@", or the whole name if it has none)
    const cut = (snym) => (snym.includes('@')
      ? snym.slice(0, snym.indexOf('@') + 1) : snym);
    const all = typed.map((snym, i) => ({ snym, apai: leans[i][0],
                                          bpai: leans[i][1] }))
      .concat([{ snym: 'trixie@sekrit8.example', apai: 72, bpai: 38 }]);
    same(s.names, ranked(all).map((g) => cut(g.snym)),
         'the table shows each name up to its first "@" and nothing after');
    ok(!HTML.includes('sekrit'), 'the seeds\' marker word, sekrit, is'
       + ' nowhere in index.html itself, so finding it in the markup'
       + ' means a leak');
    same(await page.evaluate(() =>
      document.documentElement.outerHTML.includes('sekrit')), false,
         'nothing after an "@" is anywhere in the page\'s markup');
    same(sheetRows(world).map((r) => r[1]), all.map((g) => g.snym),
         'the sheet holds every name as typed');
    await still(page);
    const key = (g) => cut(g.snym).toLowerCase();
    for (const [way, dir] of [['ascending', 1], ['descending', -1]]) {
      await page.click('#tally thead th:nth-child(1) button');
      const z = await snap(page);
      same(z.names.map((n, i) => [n, z.scores[i]]),
           all.slice().sort((p, q) => dir * ((key(p) > key(q)) - (key(p) < key(q))))
             .map((g) => [cut(g.snym), accuracy(g)]),
           'a sort by name, ' + way + ', goes by the names as the table'
             + ' shows them, ties in order of arrival');
    }
    closeOut(world, 'names with an "@"');
    await page.close();
  }

  {
    // Replicata: three people have guessed, leaning both ways on both
    //   poems. A stranger guesses and reads the table's headings.
    // Expectata: each poem's two headings, over its verdicts and its
    //   certainties, are tinted the way reality leans on that poem, in
    //   the tints of the cells under them, so that a cell matching its
    //   heading is a guess that leaned the right way (dreev,
    //   2026-11-28: "color-code the "Poem A" and "Certainty A" column
    //   headers yellow and "Poem B" and "Certainty B" red", which is
    //   how reality leans with the answer as it stands, poem A human
    //   and poem B AI). The name's and the score's headings are not
    //   tinted. A tinted heading is legible on its tint (4.5:1).
    const world = makeWorld();
    seed(world, others);
    const page = await openPage(world, await profile());
    await aim(page, 72, 38);
    await page.type('#snym', 'Trixie');
    await lockIn(page);
    await until(page, (z) => z.reveal, 'the save reveals');
    const h = await page.evaluate(() => {
      const css = (el) => getComputedStyle(el);
      return {
        heads: [...document.querySelectorAll('#tally thead th')].map((th) =>
          ({ bg: css(th).backgroundColor,
             ink: css(th.querySelector('button')).color })),
        rows: [...document.querySelectorAll('#tally tbody tr')].map((tr) =>
          [...tr.cells].map((td) => css(td).backgroundColor)),
      };
    });
    const all = others.concat([{ snym: 'Trixie', apai: 72, bpai: 38 }]);
    // (the tint of a cell, in column col, of a guess that leaned on the
    // poem the way reality does)
    const right = (col, f, truth) => {
      const i = ranked(all).findIndex((g) => (g[f] > 50) === (truth > 50));
      ok(i !== -1, 'someone leaned the right way on ' + f);
      return h.rows[i][col];
    };
    const want = [right(1, 'apai', TRUE[0]), right(3, 'bpai', TRUE[1])];
    same(h.heads.slice(1, 5).map((x) => x.bg), [want[0], want[0], want[1], want[1]],
         'each poem\'s two headings take the tint of a right-way guess\'s'
           + ' cells; got ' + JSON.stringify(h.heads));
    const tints = new Set(h.rows.flatMap((c) => [c[1], c[3]]));
    same(tints.size, 2, 'the cells have two tints in all; got ' + [...tints]);
    ok(!tints.has(h.heads[0].bg) && !tints.has(h.heads[5].bg),
       'the name\'s and the score\'s headings are not tinted; got '
         + JSON.stringify(h.heads));
    ok(h.heads.slice(1, 5).every((x) =>
      contrast(rgbs(x.ink)[0], rgbs(x.bg)[0]) >= 4.5),
       'the tinted headings are legible; got ' + JSON.stringify(h.heads));
    closeOut(world, 'the headings\' tints');
    await page.close();
  }

  {
    // Replicata: four earlier guessers: one exactly right, one leaning
    //   the right way by a hair on both poems, one leaning the wrong
    //   way by a hair, one exactly wrong. A stranger leans the right
    //   way by ten points on both, and reads the tally.
    // Expectata: [ACC] the exactly right guess earns 1000 accuracy
    //   points and 50% on both poems would earn 0. The hairs earn 40
    //   and -40, the stranger 360, and the exactly wrong guess -3000.
    //   Most points first. The average guess is scored the same way.
    const world = makeWorld();
    const lean = (d) => ({ apai: KEY.ai === 'A' ? 50 + d : 50 - d,
                           bpai: KEY.ai === 'B' ? 50 + d : 50 - d });
    seed(world, [['exactly right', 50], ['a hair right', 1],
                 ['a hair wrong', -1], ['exactly wrong', -50]]
      .map(([snym, d], i) => Object.assign({ dvid: uuid(i + 1), snym }, lean(d))));
    const page = await openPage(world, await profile());
    await aim(page, lean(10).apai, lean(10).bpai);
    await page.type('#snym', 'a stranger');
    await lockIn(page);
    const s = await until(page, (z) => z.reveal, 'the save reveals');
    same(s.names.map((snym, i) => [snym, s.scores[i]]),
         [['exactly right', 1000], ['a stranger', 360], ['a hair right', 40],
          ['a hair wrong', -40], ['exactly wrong', -3000]],
         'scores run from 1000 for exactly right, through 0, to -3000');
    same(s.myScore, 360, 'the stranger\'s own row gives the stranger\'s score');
    // ...and the average row gives the average guess and its score.
    const five = [50, 1, -1, -50, 10].map(lean);
    const mean = (f) => Math.round(five.reduce((t, g) => t + g[f], 0) / 5);
    const avg = { apai: mean('apai'), bpai: mean('bpai') };
    same([told(s.foot[0]), Number(s.foot[0][5])], [due(avg), accuracy(avg)],
         'the average row gives the average guess and its score; got '
           + JSON.stringify(s.foot[0]));
    closeOut(world, 'the score\'s scale');
    await page.close();
  }

  {
    // Replicata: a stranger pushes the dot all the way into the true
    //   corner with the arrow keys, and locks in.
    // Expectata: the star lands on the dot, painted over it, for a
    //   score of 1000.
    const world = makeWorld();
    const page = await openPage(world, await profile());
    for (let i = 0; i < 6; i++) {
      await press(page, KEY.ai === 'A' ? 'ArrowRight' : 'ArrowLeft', true);
      await press(page, KEY.ai === 'B' ? 'ArrowUp' : 'ArrowDown', true);
    }
    await page.type('#snym', 'a seer');
    await lockIn(page);
    const s = await until(page, (z) => z.reveal, 'the save reveals');
    same([s.apai, s.bpai, s.myScore], [...TRUE, 1000],
         'the dot is in the true corner, for a score of 1000');
    same(await page.evaluate(() => {
      const star = document.getElementById('star');
      const dot = document.getElementById('dot');
      return [star.getClientRects().length > 0,
              [star.style.left, star.style.bottom].join() === [dot.style.left,
                dot.style.bottom].join(),
              !!(dot.compareDocumentPosition(star)
                 & Node.DOCUMENT_POSITION_FOLLOWING)];
    }), [true, true, true], 'the star sits on the dot, painted over it');
    closeOut(world, 'a guess already at the answer');
    await page.close();
  }

  {
    // Replicata: Trixie guesses on her laptop, then hands it to Danny.
    //   He presses the small control at the foot of the page for
    //   letting someone else guess on this device, and makes his own
    //   guess.
    // Expectata: the control is there but unobtrusive: a text button
    //   in the footer, in small dimmed type. Pressing it reloads the
    //   page as if for a stranger: a new dvid, the answer hidden, the
    //   lock button back. Trixie's guess stays on record and Danny's
    //   is recorded beside it.
    const world = makeWorld();
    const page = await openPage(world, await profile());
    await aim(page, 72, 38);
    await page.type('#snym', 'Trixie');
    await lockIn(page);
    const hers = await until(page, (z) => z.reveal, 'Trixie\'s save reveals');
    const look = await page.$eval('#anew', (el) => {
      const c = getComputedStyle(el);
      return { tag: el.tagName, inFooter: !!el.closest('footer'),
               worded: el.textContent.trim() !== '',
               size: parseFloat(c.fontSize), opacity: parseFloat(c.opacity),
               boxed: c.borderTopWidth !== '0px'
                 || c.backgroundColor !== 'rgba(0, 0, 0, 0)' };
    });
    same([look.tag, look.inFooter, look.worded], ['BUTTON', true, true],
         'a worded button in the footer');
    ok(look.size <= 13 && look.opacity < 1 && !look.boxed,
       'the control is unobtrusive: small, dimmed, unboxed; got '
         + JSON.stringify(look));
    await Promise.all([page.waitForNavigation({ waitUntil: 'load' }),
                       page.click('#anew')]);
    const anew = await never(page, (z) => z.reveal,
      'the page reloads as for a stranger, no answer showing');
    ok(DVID_RE.test(anew.dvid) && anew.dvid !== hers.dvid,
       'the browser has a new dvid; got ' + anew.dvid);
    same([anew.reveal, anew.lock], [false, { shown: true, disabled: true }],
         'the answer is hidden again and the lock button is back');
    await aim(page, 10, 90);
    await page.type('#snym', 'Danny');
    await lockIn(page);
    await until(page, (z) => z.reveal, 'Danny\'s save reveals');
    same(sheetRows(world).map((r) => r.slice(0, 4)),
         [[hers.dvid, 'Trixie', 72, 38], [anew.dvid, 'Danny', 10, 90]],
         'both guesses are on record');
    closeOut(world, 'handing the device over');
    await page.close();
  }

  {
    // Replicata: paste the page's address into a chat app, and open
    //   the page in a browser tab.
    // Expectata: the head carries what a link preview needs: a title,
    //   a description, the page's own address, and the address of a
    //   preview image, which exists as a 1200x630 PNG. The description
    //   is words from the page itself, so nobody had to write new
    //   copy for it. The tab gets an icon: an .ico, an .svg and an
    //   Apple touch icon, all present.
    const world = makeWorld();
    const page = await openPage(world, await profile());
    const head = await page.evaluate(() => {
      const meta = (sel) => {
        const el = document.querySelector('meta[' + sel + ']');
        return el ? el.content : null;
      };
      return {
        title: document.title,
        description: meta('name="description"'),
        og: Object.fromEntries(['title', 'description', 'url', 'image', 'type',
          'image:width', 'image:height']
          .map((k) => [k, meta('property="og:' + k + '"')])),
        card: meta('name="twitter:card"'),
        icons: [...document.querySelectorAll(
          'link[rel="icon"], link[rel="apple-touch-icon"]')]
          .map((l) => l.rel + ' ' + new URL(l.href).pathname).sort(),
        lede: document.querySelector('.lede').textContent,
      };
    });
    same(head.og, { title: head.title, description: head.description,
                    url: SITE, image: SITE + 'preview.png', type: 'website',
                    'image:width': '1200', 'image:height': '630' },
         'Open Graph tags name the title, description, address and image');
    ok(head.description !== null && head.description.length > 20
       && head.lede.includes(head.description),
       'the description is the page\'s own opening words; got '
         + JSON.stringify(head.description));
    same(head.card, 'summary_large_image', 'a large-image card');
    same(head.icons, ['apple-touch-icon /apple-touch-icon.png',
                      'icon /favicon.ico', 'icon /favicon.svg'],
         'the tab icon comes as .ico, .svg and an Apple touch icon');
    const file = (name) => fs.readFileSync(path.join(REPO, name));
    const png = (name) => {
      const b = file(name);
      ok(b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
         name + ' is a PNG');
      return [b.readUInt32BE(16), b.readUInt32BE(20)];
    };
    same(png('preview.png'), [1200, 630], 'the preview image is 1200x630');
    same(png('apple-touch-icon.png'), [180, 180],
         'the Apple touch icon is 180x180');
    ok(file('favicon.ico').subarray(0, 4).equals(Buffer.from('00000100', 'hex')),
       'favicon.ico is an icon file');
    ok(/<svg[\s>]/.test(file('favicon.svg').toString('utf8')),
       'favicon.svg is an SVG');
    closeOut(world, 'link previews and icons');
    await page.close();
  }

  {
    // Replicata: read the colors as a stranger goes through the page.
    //   The page promises that all text outside the poems is
    //   human-written unless it is red. dreev wrote these himself: the
    //   line under the Turing quotation, the name field's placeholder,
    //   the lock button's label,
    //   the line under the button about what locking in means, the
    //   hint about a poem left on the fence,
    //   the notice that a guess is being recorded, the sentence shown
    //   when a save fails, and the status after a save.
    // Expectata: none of those is red, nor is the email field's
    //   placeholder (dreev's too), nor a name or an email the visitor
    //   types. What an LLM wrote still is: the diagnostic inside the
    //   failure sentence.
    const world = makeWorld();
    seed(world, others);
    const page = await openPage(world, await profile());
    const hues = () => page.evaluate(() => {
      const $ = (i) => document.getElementById(i);
      const hue = (el, pseudo) => getComputedStyle(el, pseudo).color;
      const diag = $('why').querySelector('.llm');
      return { red: window.llmReds()[1],  // an LLM's red, on the desk
               lock: hue($('lock')),
               placeholder: hue($('snym'), '::placeholder'),
               emailHolder: hue($('email'), '::placeholder'),
               emailTyped: hue($('email')),
               typed: hue($('snym')), consent: hue($('consent')),
               hint: hue($('hint')),
               why: hue($('why')), retry: hue($('retry')),
               cite: hue(document.querySelector('.epi cite')),
               diag: diag ? { hue: hue(diag), text: diag.textContent } : null };
    });
    let c = await hues();
    ok(c.cite !== c.red, 'the line under the Turing quotation is not'
       + ' LLM-red; got ' + c.cite);
    ok(c.lock !== c.red, 'the lock button\'s label is not LLM-red; got '
       + c.lock);
    ok(c.placeholder !== c.red, 'the placeholder is not LLM-red; got '
       + c.placeholder);
    ok(c.consent !== c.red, 'the consent line is not LLM-red; got '
       + c.consent);
    ok(c.emailHolder !== c.red, 'the email field\'s placeholder is not'
       + ' LLM-red; got ' + c.emailHolder);
    // one arrow key leans poem A and leaves poem B on the fence: the
    // hint is about that
    await press(page, 'ArrowRight');
    c = await hues();
    ok((await snap(page)).hint !== '', 'a poem left on the fence gets a hint');
    ok(c.hint !== c.red, 'the hint about a poem on the fence is not LLM-red;'
       + ' got ' + c.hint);
    await aim(page, 72, 38);
    await page.type('#snym', 'Trixie');
    await page.type('#email', 'trixie@example.org');
    c = await hues();
    ok(c.typed !== c.red, 'a typed name is not LLM-red; got ' + c.typed);
    ok(c.emailTyped !== c.red, 'a typed email is not LLM-red; got '
       + c.emailTyped);
    // locking in, with the reply held back: the notice that the guess
    // is being recorded
    const asked = (await snap(page)).consent;
    world.net.POST = 'bounce';
    world.hold.POST = defer();
    await lockIn(page);
    await until(page, (z) => posts(world).length === 1
                             && z.consent !== asked, 'a saving notice shows');
    c = await hues();
    ok(c.consent !== c.red, 'the notice that the guess is being recorded'
       + ' is not LLM-red; got ' + c.consent);
    // the save bounces: the failure sentence and its diagnostic
    world.hold.POST.go();
    await until(page, (z) => z.fail, 'a bounced save says so');
    c = await hues();
    ok(c.why !== c.red, 'the failure sentence is not LLM-red; got ' + c.why);
    ok(c.retry !== c.red, 'the retry label is not LLM-red; got ' + c.retry);
    ok(c.diag !== null && c.diag.hue === c.red && /404/.test(c.diag.text),
       'the diagnostic inside the failure sentence is LLM-red; got '
         + JSON.stringify(c.diag));
    // ...and after the reveal: the heading, the notes under the table
    // (all but the words of Claude's they quote) and the footer's
    // device-wiping control are dreev's words too.
    world.net.POST = 'ok';
    await page.click('#retry');
    await until(page, (z) => z.reveal, 'the confirmed retry reveals');
    const after = await page.evaluate(() => {
      const hue = (el) => getComputedStyle(el).color;
      const how = document.getElementById('how');
      return { red: window.llmReds()[0],
               heading: hue(document.querySelector('#reveal .verdict')),
               // the notes' own words (text not inside a quotation of
               // Claude's), and the quotations
               notes: [...new Set([...how.querySelectorAll('p, b, i, a')]
                 .filter((el) => !el.closest('.llm')).map(hue))],
               quoted: [...how.querySelectorAll('.llm')].map(hue),
               wipe: hue(document.getElementById('anew')),
               rec: [document.getElementById('rec').textContent,
                     hue(document.getElementById('rec'))],
               // the paragraph that opens the after-matter, and any of
               // an LLM's words that it quotes
               intro: (() => {
                 const block = document.querySelector('#after .note');
                 return { heading: hue(block.querySelector('h2')),
                          words: hue(block.querySelector('p')),
                          quoted: [...block.querySelectorAll('.llm')].map(hue) };
               })(),
               legend: [...document.querySelectorAll('#legend li')].map(hue),
               footRed: window.llmReds()[1] };
    });
    ok(after.heading !== after.red,
       'the reveal\'s heading is not LLM-red; got ' + after.heading);
    ok(after.notes.length > 0 && after.notes.every((h) => h !== after.red)
       && after.quoted.length > 0 && after.quoted.every((h) => h === after.red),
       'the notes under the table are not LLM-red, except the words of'
         + ' Claude\'s they quote; got ' + JSON.stringify([after.notes, after.quoted]));
    ok(after.wipe !== after.footRed,
       'the device-wiping control is not LLM-red; got ' + after.wipe);
    ok(after.rec[0] === REC.recorded && after.rec[1] !== after.red,
       'the record status is not LLM-red; got '
         + JSON.stringify(after.rec));
    // dreev's own introduction to the after-matter is not red; words
    // of Claude's that it quotes are
    ok(after.intro.heading !== after.red && after.intro.words !== after.red
       && after.intro.quoted.every((h) => h === after.red),
       'the introduction to the after-matter is not LLM-red, except what it'
         + ' quotes from Claude; got ' + JSON.stringify(after.intro));
    ok(after.legend.length === 3
       && after.legend.every((h) => h !== after.footRed && h !== after.red),
       'the legend is not LLM-red; got ' + JSON.stringify(after.legend));
    closeOut(world, 'the colors');
    await page.close();
  }

  {
    // Replicata: open the page on a phone (390px wide, touch) and tap
    //   the square.
    // Expectata: nothing overflows sideways; the name field and the
    //   lock button fit across the screen; a tap places the dot.
    const world = makeWorld();
    seed(world, others);
    const page = await openPage(world, await profile(), PHONE);
    await page.$eval('#lock', (el) => el.scrollIntoView({ block: 'center' }));
    const m = await page.evaluate(() => {
      const r = (i) => document.getElementById(i).getBoundingClientRect();
      return { page: document.documentElement.scrollWidth,
               view: window.innerWidth,
               snym: [r('snym').left, r('snym').right],
               lock: [r('lock').left, r('lock').right] };
    });
    ok(asBigAsFits(await cornerFit(page)),
       'on a phone too the corner labels are as big as their quadrants'
         + ' allow; got ' + JSON.stringify(await cornerFit(page)));
    same(await page.evaluate(() => [...document.querySelectorAll('.xax, .yax')]
      .map((el) => el.getBoundingClientRect())
      .map((r) => r.left >= 0 && r.right <= window.innerWidth && r.width > 0)),
         [true, true], 'both axis labels are on the screen on a phone');
    ok(m.page <= m.view, 'no sideways overflow on a phone; got '
       + JSON.stringify(m));
    ok(m.snym[0] >= 0 && m.snym[1] <= m.view && m.lock[0] >= 0
       && m.lock[1] <= m.view && m.snym[1] - m.snym[0] >= 150,
       'name field and lock button fit a phone; got ' + JSON.stringify(m));
    const box = await page.evaluate(() => {
      const el = document.getElementById('pad');
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    });
    await page.touchscreen.tap(box.x + box.w * 0.8, box.y + box.h * 0.3);
    const s = await snap(page);
    same([s.apai, s.bpai], [80, 70], 'a tap places the dot');
    await page.type('#snym', 'Trixie');
    await page.$eval('#lock', (el) => el.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: path.join(SHOTS, 'phone-ask.png') });
    // ...then locks in and reads the table of guesses.
    // Expectata: still nothing overflows sideways, at any moment of the
    //   reveal, the seal's stamp included: the page is never wider
    //   than the screen (else a phone lets it be dragged sideways). The
    //   table fits the screen, or scrolls inside its own box.
    await page.evaluate(() => {
      window.widest = 0;
      const look = () => {
        window.widest = Math.max(window.widest,
                                 document.documentElement.scrollWidth);
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    await lockIn(page);
    await until(page, (z) => z.reveal && z.names.length === 4,
                'the save reveals the table');
    const w = await page.evaluate(async () => {
      await Promise.all(document.getAnimations().map((a) => a.finished));
      const table = document.querySelector('#tally table');
      table.scrollIntoView({ block: 'start' });
      const t = table.getBoundingClientRect();
      return { widest: window.widest, page: document.documentElement.scrollWidth,
               view: window.innerWidth, table: [t.left, t.right],
               scrolls: getComputedStyle(table.parentElement).overflowX };
    });
    ok(w.widest <= 390 && w.page <= 390 && w.view === 390,
       'the page is never wider than the screen during the reveal; got '
         + JSON.stringify(w));
    ok(w.page <= w.view && (w.table[1] <= w.view || w.scrolls === 'auto'),
       'the table fits a phone, or scrolls inside its own box; got '
         + JSON.stringify(w));
    // ...and scrolls the table sideways as far as it goes.
    // Expectata: the names stay in view, so every cell still has its
    //   row's name beside it.
    const kept = await page.evaluate(() => {
      const box = document.querySelector('#tally table').parentElement;
      box.scrollLeft = box.scrollWidth;
      const edge = box.getBoundingClientRect();
      return { scrolled: box.scrollLeft, box: [edge.left, edge.right],
               names: [...document.querySelectorAll('#tally tbody tr')]
                 .map((tr) => tr.cells[0].getBoundingClientRect())
                 .map((r) => [r.left, r.right]) };
    });
    ok(kept.names.every(([l, r]) => l >= kept.box[0] - 1 && r <= kept.box[1]),
       'the names stay in view when the table is scrolled sideways; got '
         + JSON.stringify(kept));
    same(await page.evaluate(() => {
      const r = (sel) => document.querySelector(sel).getBoundingClientRect();
      return [r('#legend').top >= r('.xax').bottom,
              r('#legend').left >= 0 && r('#legend').right <= window.innerWidth];
    }), [true, true], 'on a phone the legend is under the square, on the screen');
    await page.screenshot({ path: path.join(SHOTS, 'phone-revealed.png') });
    closeOut(world, 'a phone');
    await page.close();
  }

  await browser.close();
  console.log('page-quals: ' + passed + ' checks passed');
})().catch((err) => { console.error(err); process.exit(1); });
