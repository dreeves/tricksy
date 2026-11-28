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
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const puppeteer = require('puppeteer-core');
const makeGas = require('./fake-gas');

const REPO = path.join(__dirname, '..');
const SHOTS = path.join(__dirname, 'screenshots');
const SITE = 'https://tricksy.dreev.es/';
const CHROME = require('../chrome');
const DESKTOP = { width: 1200, height: 900 };
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2,
                hasTouch: true };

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
const KEY = JSON.parse(Buffer.from(lift(/const D="([^"]+)"/, 'const D="..."'),
                                   'base64').toString('utf8'));
const brier = (g) => (((g.apai - (KEY.ai === 'A' ? 100 : 0)) / 100) ** 2
                    + ((g.bpai - (KEY.ai === 'B' ? 100 : 0)) / 100) ** 2) / 2;

// The static files the page's <head> points at, by address
const STATIC = Object.fromEntries([
  ['favicon.ico', 'image/x-icon'], ['favicon.svg', 'image/svg+xml'],
  ['apple-touch-icon.png', 'image/png'], ['preview.png', 'image/png'],
].map(([file, type]) => [SITE + file, { file, type }]));
// The score the page shows for a guess: the Brier score scaled and
// flipped, so a perfect guess scores 100 and 50% on both poems scores 0
const accuracy = (g) => Math.round(100 * (1 - 4 * brier(g)));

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
function makeWorld() {
  const gas = makeGas();
  return { gas, net: { GET: 'ok', POST: 'ok' }, hold: { GET: null, POST: null },
           calls: [], strays: [], preflights: 0 };
}
const sheetRows = (world) => world.gas.__ss.sheets.guesses.cells.slice(1);
const seed = (world, guesses) => guesses.forEach((g) => {
  const res = JSON.parse(world.gas.doPost(
    { postData: { contents: JSON.stringify(g) } }).body);
  ok(res.error === undefined, 'seeding ' + JSON.stringify(g) + ' works; got '
     + JSON.stringify(res));
});

let browser;
async function openPage(world, profile, viewport = DESKTOP) {
  const page = await profile.newPage();
  await page.setViewport(viewport);
  page.on('pageerror', (err) => world.strays.push('page error: ' + err));
  await page.setRequestInterception(true);
  page.on('request', async (req) => {
    const url = req.url();
    const method = req.method();
    if (url === SITE) {
      return req.respond({ status: 200,
        contentType: 'text/html; charset=utf-8', body: HTML });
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
    world.strays.push(method + ' ' + url);
    return req.abort('failed');
  });
  await page.goto(SITE, { waitUntil: 'load' });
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
    lock: { shown: shown($('lock')), disabled: $('lock').disabled },
    hint: text($('hint')),
    count: text($('count')),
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
    tally: shown($('tally')) ? text($('tally')) : null,
    names: [...document.querySelectorAll('#tally li')]
      .map((li) => li.firstChild.textContent),
    otherDots: $('others').children.length,
    // a tally line ends with that guess's score; the reveal's first
    // number is this visitor's
    scores: [...document.querySelectorAll('#tally li')]
      .map((li) => Number((li.textContent.match(/(-?\d+)\s*$/) || [])[1])),
    myScore: $('score')
      ? Number((text($('score')).match(/-?\d+/) || [])[0]) : null,
    // the tally's summary states the average guess in two sentences,
    // which sit as plain text between its red spans
    average: [...document.querySelectorAll('#tally > p')]
      .flatMap((el) => [...el.childNodes])
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => n.textContent),
    dvid: localStorage.getItem('tricksy-dvid'),
  };
});

// [PRO] Every first-person pronoun in the LLM-written text now showing,
// with the words around it. LLM-written text is the red text. The
// poems are exempt, and so are words it quotes from someone else
// (whatever sits inside curly quotation marks).
const firstPersons = (page) => page.evaluate(() => {
  const hue = (el) => getComputedStyle(el).color;
  // the two reds: an LLM's text on paper, and on the desk
  const probe = document.body.appendChild(document.createElement('span'));
  probe.className = 'llm';
  const reds = new Set([hue(probe), hue(document.querySelector('footer .llm'))]);
  probe.remove();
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
    // Replicata: read index.html's source.
    // Expectata: nothing in it speaks to claude.ai, where the page was
    //   born: no window.claude runtime, no copy about a claude.ai name.
    ok(!/claude\.ai/i.test(HTML), 'index.html never mentions claude.ai');
    ok(!/window\.claude/.test(HTML), 'index.html never touches window.claude');
    // ...and its script swallows no error (AGENTS.md rule 12): no catch
    //   block, and no .catch handler, is empty.
    const script = HTML.slice(HTML.indexOf('<script>'),
                              HTML.indexOf('</script>'));
    const empties = [/catch\s*(?:\([^)]*\))?\s*\{\s*\}/g,
                     /\.catch\(\s*(?:\([^)]*\)|\w+)\s*=>\s*\{\s*\}\s*\)/g]
      .flatMap((re) => script.match(re) || []);
    same(empties, [], 'no empty catch in the page\'s script');
  }

  {
    // Replicata: three people have guessed. A stranger opens the page
    //   and does nothing.
    // Expectata: the dot sits mid-square; the lock button is there but
    //   grayed, with a hint; a name field sits beside it, empty; the
    //   answer is hidden; the page says how many have guessed (3). It
    //   (No hint sits by the grayed button yet: the sticky note under
    //   the square says what to do.) It
    //   asked the API for the guesses once and sent nothing. The
    //   browser now carries a lowercase v4 uuid.
    const world = makeWorld();
    seed(world, others);
    const page = await openPage(world, await profile());
    const s = await until(page, (z) => /\b3\b/.test(z.count),
                          'the page says 3 people have guessed');
    same(await page.$eval('#arrow', (el) => el.getClientRects().length), 0,
         'no arrow before there is an answer to point at');
    ok(s.snym !== null, 'the page has a name field (#snym)');
    same([s.apai, s.bpai], [50, 50], 'the dot starts mid-square');
    same(s.lock, { shown: true, disabled: true },
         'the lock button starts grayed, not hidden');
    same(s.snym, { shown: true, disabled: false, value: '' },
         'the name field starts empty and editable');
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
         'no first-person pronoun in the count of guessers');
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
    //   Then types a name of spaces, then a real name, then deletes it.
    // Expectata: the lock button stays grayed until the dot leans on
    //   BOTH poems AND the name has a non-space character, and grays
    //   again when the name goes. While grayed it gives a reason, and
    //   the reason for a missing name differs from the reasons about
    //   the dot. Ready, it gives none.
    const world = makeWorld();
    const page = await openPage(world, await profile());
    const s0 = await snap(page);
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
    await press(page, 'ArrowUp');
    const s2 = await snap(page);
    same([s2.apai, s2.bpai, s2.lock.disabled], [51, 51, true],
         'leaning on both with no name keeps the lock grayed');
    ok(s2.hint !== '' && s2.hint !== s1.hint && s2.hint !== s0.hint,
       'with only the name missing the hint is about the name; got '
         + JSON.stringify([s0.hint, s1.hint, s2.hint]));
    await page.type('#snym', '   ');
    const s3 = await snap(page);
    same([s3.lock.disabled, s3.hint], [true, s2.hint],
         'a name of spaces is no name');
    await page.type('#snym', 'Trixie');
    const s4 = await snap(page);
    same([s4.lock.disabled, s4.hint], [false, ''],
         'a leaning dot and a name arm the lock');
    await page.$eval('#snym', (el) => { el.value = ''; });
    await page.type('#snym', 'x');
    await page.keyboard.press('Backspace');
    const s5 = await snap(page);
    same([s5.snym.value, s5.lock.disabled, s5.hint], ['', true, s2.hint],
         'deleting the name grays the lock again');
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
    ok(s6.hint !== '' && s6.hint !== s1.hint && s6.hint !== s2.hint,
       'with A on the fence the hint says so, in words of its own; got '
         + JSON.stringify([s1.hint, s2.hint, s6.hint]));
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
    world.strays = [];
    closeOut(world, 'a square with no size');
    await page.close();
  }

  {
    // Replicata: a stranger who is no statistician opens the page and
    //   looks at the square before touching it. Then they click it at
    //   72% across and 38% up, then a hair either side of the middle,
    //   then right on the middle, then push the dot into a corner with
    //   the arrow keys.
    // Expectata: the square has no axis labels, tick marks or grid, and
    //   no crosshair following the dot. Two dashed lines cross it at
    //   the middle of each axis, marking where the dot may not rest: a
    //   click right on one lands a hair to its side. They lie under the
    //   dot and take no clicks. Inside the square, each corner is
    //   labeled, in words, legibly in light and dark schemes, with what it
    //   means: both AI at the top right, both human at the bottom
    //   left, and the two mixed verdicts at the other two. Under the
    //   square two sentences, one per poem, call each 50/50, their
    //   endings covered by a sticky note saying what to do. dreev's paragraph
    //   of instructions is not shown. Once the dot moves, the note
    //   goes and each sentence ends with a verdict and a certainty:
    //   AI at 72%; human at 62% for a 38% chance of AI (the number
    //   flips, so it is never under 51).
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
        return { text: el.textContent, color: c.color, halo: c.textShadow,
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
        axes: document.querySelectorAll('.yax, .xax').length,
        fence: {
          upright: [up.borderLeftStyle, pct(up.left, w), pct(up.height, h)],
          level: [flat.borderTopStyle, pct(flat.top, h), pct(flat.width, w)],
          inert: up.pointerEvents === 'none' && flat.pointerEvents === 'none',
          under: Number(up.zIndex) < 0 && Number(flat.zIndex) < 0,
          grid: up.backgroundImage,
        },
        crosshair: !!$('vl') || !!$('hl'),
        howto: !!$('howto'),
        read: box($('read')),
        postit: $('postit') ? box($('postit')) : null,
      };
    });
    const v = await look();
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
         ['others', 'corner', 'arrow', 'dot'],
         'labels are painted over other people\'s dots, under the arrow and'
           + ' the visitor\'s own dot');
    ok(v.labels.every((lab) => {
      const [l, r, t, b] = lab.inset;
      return Math.min(l, r, t, b) >= 0 && Math.min(l, r) <= 14
        && Math.min(t, b) <= 14 && lab.x[1] - lab.x[0] < 0.5
        && lab.y[1] - lab.y[0] < 0.5;
    }), 'each label sits inside the square, tucked into its corner; got '
        + JSON.stringify(v.labels.map((lab) => lab.inset)));
    ok(/\bAI\b/.test(c['top-right']) && !/human/i.test(c['top-right']),
       'top right means both AI; got ' + c['top-right']);
    ok(/human/i.test(c['bottom-left']) && !/\bAI\b/.test(c['bottom-left']),
       'bottom left means both human; got ' + c['bottom-left']);
    ok(/\bA\b[^,]*human.*\bB\b[^,]*\bAI\b/i.test(c['top-left']),
       'top left means A human, B AI; got ' + c['top-left']);
    ok(/\bA\b[^,]*\bAI\b.*\bB\b[^,]*human/i.test(c['bottom-right']),
       'bottom right means A AI, B human; got ' + c['bottom-right']);
    // Legibility, by the rule the research turned up: text needs 4.5:1
    // contrast against what is behind it, judged where that is lowest
    // (WebAIM, on text over gradients), or a halo in a contrasting
    // tone (the EU data visualisation guide). The square shades evenly
    // from its bottom-left color to its top-right one, so behind a
    // label the least favorable point is one end of its span.
    const legible = (seen) => {
      const [from, to] = rgbs(seen.gradient);
      const behind = (t) => from.map((ch, i) => ch + (to[i] - ch) * t);
      return seen.labels.map((lab) => {
        const ink = rgbs(lab.color)[0];
        const span = [(lab.x[0] + lab.y[0]) / 2, (lab.x[1] + lab.y[1]) / 2];
        const plain = Math.min(...span.map((t) => contrast(ink, behind(t))));
        const halo = rgbs(lab.halo)[0];
        return { text: lab.text, plain: +plain.toFixed(1),
                 haloed: halo ? +contrast(ink, halo).toFixed(1) : 0 };
      });
    };
    for (const scheme of ['light', 'dark']) {
      await page.emulateMediaFeatures(
        [{ name: 'prefers-color-scheme', value: scheme }]);
      const read = legible(await look());
      ok(read.every((lab) => lab.plain >= 4.5 || lab.haloed >= 4.5),
         'in a ' + scheme + ' scheme every label has 4.5:1 contrast with'
           + ' the square behind it or with its halo; got '
           + JSON.stringify(read));
    }
    await page.emulateMediaFeatures(
      [{ name: 'prefers-color-scheme', value: 'light' }]);
    same(v.axes, 0, 'no axis labels');
    same(v.fence, { upright: ['dashed', 50, 100], level: ['dashed', 50, 100],
                    inert: true, under: true, grid: 'none' },
         'two dashed lines cross the square at the middle of each axis');
    same(v.crosshair, false, 'no crosshair follows the dot');
    same(v.howto, false, 'the paragraph of instructions is not shown');
    const s0 = await snap(page);
    ok(s0.lines.every((line, i) => new RegExp('\\b' + 'AB'[i] + '\\b').test(line)
                                   && /50\/50/.test(line)
                                   && !/\bAI\b|human/.test(line)),
       'each sentence names its poem and calls it 50/50; got '
         + JSON.stringify(s0.lines));
    ok(s0.postit, 'a sticky note shows');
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
    //   name and her two chances, as plain text (so no preflight).
    //   When the reply lands: the answer is revealed (seal on the AI's
    //   poem, bylines under both), the page says the guess is
    //   recorded, and the sheet has her row. The tally lists all four
    //   by name, best Brier score first, with a small dot for each of
    //   the other three.
    const world = makeWorld();
    seed(world, others);
    const page = await openPage(world, await profile());
    await until(page, (z) => /\b3\b/.test(z.count), 'three earlier guesses');
    await aim(page, 72, 38);
    await page.type('#snym', 'Trixie');
    const asked = (await snap(page)).consent;
    world.hold.POST = defer();
    await lockIn(page);
    const mid = await until(page, () => posts(world).length === 1,
                            'the lock button sends a POST');
    const flying = await never(page, (z) => z.reveal || z.seals.length > 0,
      'nothing is revealed while the save is in flight');
    same([flying.lock.disabled, flying.snym.disabled, flying.padDone],
         [true, true, true],
         'lock, name and square are frozen while the save is in flight');
    ok(flying.consent !== null && flying.consent !== ''
       && flying.consent !== asked,
       'the consent line gives way to a saving notice; got '
         + JSON.stringify(flying.consent));
    same(posts(world).length, 1, 'exactly one POST');
    same(JSON.parse(posts(world)[0].body),
         { dvid: mid.dvid, snym: 'Trixie', apai: 72, bpai: 38 },
         'the POST carries the dvid, the snym and the two chances');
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
    same([s.rec, REC.recorded], ['', ''],
         'a guess recorded just now gets no status line');
    ok(REC.earlier !== '' && REC.none !== '',
       'the other two statuses keep their lines');
    same([s.lock.shown, s.snym.shown, s.after], [false, false, true],
         'lock and name leave, the after-matter arrives');
    same(sheetRows(world).map((r) => r.slice(0, 4)).pop(),
         [s.dvid, 'Trixie', 72, 38], 'the sheet has her row');
    const all = others.concat([{ snym: 'Trixie', apai: 72, bpai: 38 }]);
    same(s.names, all.slice().sort((p, q) => brier(p) - brier(q))
                     .map((g) => g.snym),
         'the tally lists everyone by name, best Brier score first');
    same(s.otherDots, 3, 'one small dot for each other guesser');
    ok(/\b4\b/.test(s.tally), 'the tally counts 4 guesses');
    same(s.scores, all.slice().sort((p, q) => brier(p) - brier(q)).map(accuracy),
         'each tally line ends with that guess\'s score');
    same(s.myScore, accuracy({ apai: 72, bpai: 38 }),
         'the reveal states her score');
    // The tally states each guess the way the two sentences under the
    // square state hers: a verdict and a certainty per poem. Her own
    // line carries those two sentences word for word. Being people's
    // guesses in dreev's words, not an LLM's prose, they aren't red.
    const sorted = all.slice().sort((p, q) => brier(p) - brier(q));
    const said = await page.evaluate(() => {
      const hue = (el) => getComputedStyle(el).color;
      const tally = document.getElementById('tally');
      const walker = document.createTreeWalker(tally, NodeFilter.SHOW_TEXT);
      const pctHues = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.textContent.includes('%')) pctHues.push(hue(n.parentElement));
      }
      return {
        pctHues, red: hue(tally.querySelector('.llm')),
        // each line's plain text: one sentence per poem, then the score
        // under the name the reveal gives it
        plain: [...tally.querySelectorAll('li')].map((li) =>
          [...li.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE)
            .map((n) => n.textContent)),
        reveal: document.getElementById('score').textContent,
      };
    });
    said.lines = said.plain.map((nodes) => nodes.slice(0, 2));
    const termed = said.plain.map((nodes) =>
      nodes[2].replace(/-?\d+/, '').trim());
    ok(termed[0] !== '' && termed.every((term) => term === termed[0])
       && said.reveal.includes(termed[0]),
       'every tally line calls the score what the reveal calls it; got '
         + JSON.stringify([termed, said.reveal]));
    same(said.lines.map((sentences) => sentences.map(reads)),
         sorted.map((g) => [call(g.apai), call(g.bpai)]),
         'each tally line gives a verdict and a certainty for each poem');
    same(said.lines[sorted.findIndex((g) => g.snym === 'Trixie')], s.lines,
         'her own line is the two sentences under the square, word for word');
    const mean = (f) => Math.round(all.reduce((t, g) => t + g[f], 0) / all.length);
    // (here poem B's average rounds to 50%: the average guess calls
    // that 50/50, the way any guess on the fence reads)
    same([mean('apai'), mean('bpai')], [53, 50], 'the averages are 53% and 50%');
    same(s.average.map(reads), [call(53), call(50)],
         'the average guess reads the same way as any one guess');
    same(said.pctHues.length,
         2 * 4 + ['apai', 'bpai'].filter((f) => mean(f) !== 50).length,
         'a certainty for each poem on each line, and in the average');
    ok(said.pctHues.every((h) => h !== said.red),
       'no certainty in the tally is LLM-red; got ' + JSON.stringify(said));
    // [ARR] On the square, a big arrow runs from her dot to the actual
    // answer: the corner label that is true, which is marked out from
    // the other three. The arrow starts at her dot's rim, stops at the
    // label's edge, and heads toward the true corner. No ring marks
    // the corner, and no sentence sends her looking for one.
    const arrow = await page.evaluate(() => {
      const $ = (i) => document.getElementById(i);
      const pad = $('pad').getBoundingClientRect();
      const pc = (r) => ({ l: (r.left - pad.left) / pad.width * 100,
                           r: (r.right - pad.left) / pad.width * 100,
                           t: (r.top - pad.top) / pad.height * 100,
                           b: (r.bottom - pad.top) / pad.height * 100 });
      const line = document.querySelector('#arrow line');
      const xy = ['x1', 'y1', 'x2', 'y2'].map((a) => Number(line.getAttribute(a)));
      return {
        shown: $('arrow').getClientRects().length > 0,
        box: document.querySelector('#arrow svg').getAttribute('viewBox'),
        from: xy.slice(0, 2), to: xy.slice(2),
        headed: /url\(/.test(getComputedStyle(line).markerEnd),
        stroke: parseFloat(getComputedStyle(line).strokeWidth),
        answers: [...document.querySelectorAll('#pad .corner.true')]
          .map((el) => Object.assign({ text: el.textContent },
                                     pc(el.getBoundingClientRect()))),
        ring: !!$('truth'),
        score: $('score').textContent,
      };
    });
    const T = { x: KEY.ai === 'A' ? 100 : 0, y: KEY.ai === 'B' ? 0 : 100 };
    const far = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
    same([arrow.shown, arrow.box, arrow.headed, arrow.answers.length, arrow.ring],
         [true, '0 0 100 100', true, 1, false],
         'an arrow with a head shows, one corner label is marked true, and'
           + ' there is no ring');
    ok(arrow.stroke >= 2, 'the arrow is big; got stroke ' + arrow.stroke);
    const answer = arrow.answers[0];
    ok(/\bA\b[^,]*human.*\bB\b[^,]*\bAI\b/i.test(answer.text) === (KEY.ai === 'B')
       && Math.abs((answer.l + answer.r) / 2 - T.x) < 50
       && Math.abs((answer.t + answer.b) / 2 - T.y) < 50,
       'the label marked true is the true corner\'s; got '
         + JSON.stringify(answer));
    ok(far(arrow.from, [72, 100 - 38]) < 9 && far(arrow.from, [72, 100 - 38]) > 3,
       'the arrow starts at her dot\'s rim; got ' + JSON.stringify(arrow.from));
    ok(arrow.to[0] >= answer.l - 5 && arrow.to[0] <= answer.r + 5
       && arrow.to[1] >= answer.t - 5 && arrow.to[1] <= answer.b + 5
       && !(arrow.to[0] > answer.l && arrow.to[0] < answer.r
            && arrow.to[1] > answer.t && arrow.to[1] < answer.b),
       'the arrow stops at the true label\'s edge; got '
         + JSON.stringify([arrow.to, answer]));
    ok(far(arrow.to, [T.x, T.y]) < far(arrow.from, [T.x, T.y]),
       'the arrow heads toward the true corner');
    ok(!/\b(ring|corner)\b/i.test(arrow.score),
       'the reveal no longer speaks of a ring in a corner; got ' + arrow.score);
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
    same(await firstPersons(page), [],
         'no first-person pronoun in the line about an earlier visit');
    same(posts(world).length, 1, 'returning sends no second POST');

    // Replicata (continued): the operator deletes her row from the
    //   sheet, and she reloads.
    // Expectata: the sheet is the only memory. She is a stranger
    //   again: answer hidden, lock button back.
    world.gas.__ss.sheets.guesses.cells.pop();
    await page.reload({ waitUntil: 'load' });
    await until(page, (z) => /\b3\b/.test(z.count), 'three guesses again');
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
    //   sometimes does) instead of the script's JSON.
    // Expectata: the answer stays hidden. The page says the save
    //   failed and shows the diagnostic (the 404). It offers to show
    //   the answer anyway; taking the offer reveals it and says the
    //   guess wasn't recorded. The sheet stays empty.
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
         'no first-person pronoun in the diagnostic or the offer');
    await page.click('#gShow');
    const t = await until(page, (z) => z.reveal, 'the offer reveals');
    same([t.rec, t.seals], [REC.none, [KEY.ai]],
         'the page admits the guess was not recorded');
    same(sheetRows(world), [], 'the sheet stays empty');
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
    closeOut(world, 'a refused save');
    await page.close();
  }

  {
    // Replicata: the wire dies. A stranger opens the page (the opening
    //   GET fails), places the dot, types a name and locks in (the
    //   POST fails too), then asks to see the answer anyway.
    // Expectata: the page is usable throughout; the failed save says
    //   so; the reveal says the guess wasn't recorded and that other
    //   people's guesses can't be loaded.
    const world = makeWorld();
    world.net.GET = 'down';
    world.net.POST = 'down';
    const page = await openPage(world, await profile());
    await aim(page, 72, 38);
    await page.type('#snym', 'Trixie');
    await lockIn(page);
    const s = await until(page, (z) => z.fail, 'a dead wire says so');
    ok(s.why !== '' && !s.reveal, 'the failure is explained');
    await page.click('#gShow');
    const t = await until(page, (z) => z.reveal, 'the offer reveals');
    same(t.rec, REC.none, 'the guess was not recorded');
    ok(t.tally !== null && t.tally !== '' && t.names.length === 0,
       'the tally says the guesses can\'t be loaded; got '
         + JSON.stringify(t.tally));
    same(await firstPersons(page), [],
         'no first-person pronoun in the lines about an unrecorded guess'
           + ' and unloadable guesses');
    closeOut(world, 'a dead wire');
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
    await lockIn(page);
    const s = await until(page, (z) => z.reveal, 'the save reveals');
    same([s.rec, sheetRows(world)[0][1]], [REC.recorded,
         long.slice(0, SNYM_MAX)], 'the longest legal name is recorded');
    closeOut(world, 'a long name');
    await page.close();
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
    // Replicata: four earlier guessers: one exactly right, one leaning
    //   the right way by a hair on both poems, one leaning the wrong
    //   way by a hair, one exactly wrong. A stranger leans the right
    //   way by ten points on both, and reads the tally.
    // Expectata: a score is the Brier score scaled and flipped, so the
    //   exactly right guess scores 100 and 50% on both poems would
    //   score 0. The hairs score 4 and -4, the stranger 36, and the
    //   exactly wrong guess -300. Best score first.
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
         [['exactly right', 100], ['a stranger', 36], ['a hair right', 4],
          ['a hair wrong', -4], ['exactly wrong', -300]],
         'scores run from 100 for exactly right, through 0, to -300');
    same(s.myScore, 36, 'the reveal states the stranger\'s score');
    // ...and the tally's summary states the average guess the same way
    // as any one guess.
    const five = [50, 1, -1, -50, 10].map(lean);
    const avg = (f) => Math.round(five.reduce((t, g) => t + g[f], 0) / 5);
    same(s.average.map(reads), [call(avg('apai')), call(avg('bpai'))],
         'the average guess reads as a verdict and a certainty per poem');
    closeOut(world, 'the score\'s scale');
    await page.close();
  }

  {
    // Replicata: a stranger pushes the dot all the way into the true
    //   corner with the arrow keys, and locks in.
    // Expectata: the true corner's label is marked out as the answer,
    //   and there is no arrow, the dot being already there.
    const world = makeWorld();
    const page = await openPage(world, await profile());
    for (let i = 0; i < 6; i++) {
      await press(page, KEY.ai === 'A' ? 'ArrowRight' : 'ArrowLeft', true);
      await press(page, KEY.ai === 'B' ? 'ArrowUp' : 'ArrowDown', true);
    }
    await page.type('#snym', 'a seer');
    await lockIn(page);
    const s = await until(page, (z) => z.reveal, 'the save reveals');
    same([s.apai, s.bpai, s.myScore],
         [KEY.ai === 'A' ? 100 : 0, KEY.ai === 'B' ? 100 : 0, 100],
         'the dot is in the true corner, for a score of 100');
    same(await page.evaluate(() => [
      document.querySelectorAll('#pad .corner.true').length,
      document.getElementById('arrow').getClientRects().length]), [1, 0],
      'the answer is marked and no arrow is drawn');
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
    const anew = await until(page, (z) => /\b1\b/.test(z.count),
                             'the page reloads, one guess on record');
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
    //   hint to type a name, the notice that a guess is being recorded,
    //   and the sentence shown when a save fails.
    // Expectata: none of those is red, and neither is a name the
    //   visitor types. What an LLM wrote still is: the hint about a
    //   poem left on the fence, the count of guessers, and the
    //   diagnostic inside the failure sentence.
    const world = makeWorld();
    seed(world, others);
    const page = await openPage(world, await profile());
    await until(page, (z) => /\b3\b/.test(z.count), 'three earlier guesses');
    const hues = () => page.evaluate(() => {
      const $ = (i) => document.getElementById(i);
      const hue = (el, pseudo) => getComputedStyle(el, pseudo).color;
      const diag = $('why').querySelector('.llm');
      return { red: hue(document.querySelector('footer .llm')),  // an LLM's line
               lock: hue($('lock')),
               placeholder: hue($('snym'), '::placeholder'),
               typed: hue($('snym')), consent: hue($('consent')),
               count: hue($('count')), hint: hue($('hint')),
               why: hue($('why')),
               cite: hue(document.querySelector('.epi cite')),
               diag: diag ? { hue: hue(diag), text: diag.textContent } : null };
    });
    let c = await hues();
    same(c.count, c.red, 'the count of guessers is LLM-red');
    ok(c.cite !== c.red, 'the line under the Turing quotation is not'
       + ' LLM-red; got ' + c.cite);
    ok(c.lock !== c.red, 'the lock button\'s label is not LLM-red; got '
       + c.lock);
    ok(c.placeholder !== c.red, 'the placeholder is not LLM-red; got '
       + c.placeholder);
    ok(c.consent !== c.red, 'the consent line is not LLM-red; got '
       + c.consent);
    // one arrow key leans poem A and leaves poem B on the fence: the
    // hint is about that, and an LLM's
    await press(page, 'ArrowRight');
    c = await hues();
    ok((await snap(page)).hint !== '', 'a poem left on the fence gets a hint');
    same(c.hint, c.red, 'the hint about a poem on the fence is LLM-red');
    // the dot leans but there is no name: the hint is about the name
    await aim(page, 72, 38);
    c = await hues();
    ok((await snap(page)).hint !== '', 'a leaning dot with no name shows'
       + ' a hint');
    ok(c.hint !== c.red, 'the hint to type a name is not LLM-red; got '
       + c.hint);
    await page.type('#snym', 'Trixie');
    c = await hues();
    ok(c.typed !== c.red, 'a typed name is not LLM-red; got ' + c.typed);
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
    ok(c.diag !== null && c.diag.hue === c.red && /404/.test(c.diag.text),
       'the diagnostic inside the failure sentence is LLM-red; got '
         + JSON.stringify(c.diag));
    // ...and after the reveal: the sentence giving the accuracy score
    // and the footer's device-wiping control are dreev's words too.
    await page.click('#gShow');
    await until(page, (z) => z.reveal, 'the offer reveals');
    const after = await page.evaluate(() => {
      const hue = (el) => getComputedStyle(el).color;
      const score = document.getElementById('score');
      const plain = [...score.childNodes]
        .filter((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
      return { red: hue(document.getElementById('how')),
               score: hue(score), scoreSays: plain.map((n) => n.textContent),
               lean: hue(score.querySelector('.llm')),
               wipe: hue(document.getElementById('anew')),
               footRed: hue(document.querySelector('footer .llm')) };
    });
    ok(after.score !== after.red && after.scoreSays.length === 1
       && /-?\d+/.test(after.scoreSays[0]),
       'the sentence giving the score is not LLM-red; got '
         + JSON.stringify(after));
    same(after.lean, after.red, 'the sentence about leaning is LLM-red');
    ok(after.wipe !== after.footRed,
       'the device-wiping control is not LLM-red; got ' + after.wipe);
    closeOut(world, 'the colors');
    await page.close();
  }

  {
    // Replicata: open the page on a phone (390px wide, touch) and tap
    //   the square.
    // Expectata: nothing overflows sideways; the name field and the
    //   lock button fit across the screen; a tap places the dot.
    const world = makeWorld();
    const page = await openPage(world, await profile(), PHONE);
    await page.$eval('#lock', (el) => el.scrollIntoView({ block: 'center' }));
    const m = await page.evaluate(() => {
      const r = (i) => document.getElementById(i).getBoundingClientRect();
      return { page: document.documentElement.scrollWidth,
               view: window.innerWidth,
               snym: [r('snym').left, r('snym').right],
               lock: [r('lock').left, r('lock').right] };
    });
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
    closeOut(world, 'a phone');
    await page.close();
  }

  await browser.close();
  console.log('page-quals: ' + passed + ' checks passed');
})().catch((err) => { console.error(err); process.exit(1); });
