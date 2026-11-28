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
const CHROME = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((p) => fs.existsSync(p));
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

const defer = () => {
  let go;
  const p = new Promise((r) => { go = r; });
  return { p, go };
};
const uuid = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');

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
    if (url === SITE + 'favicon.ico') return req.respond({ status: 404 });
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
    apai: parseInt(text($('ra')), 10), bpai: parseInt(text($('rb')), 10),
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
    dvid: localStorage.getItem('tricksy-dvid'),
  };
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
  ok(CHROME !== undefined, 'Chrome or Chromium is installed');
  fs.mkdirSync(SHOTS, { recursive: true });
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
  const profile = () => browser.createBrowserContext();

  {
    // Replicata: read index.html's source.
    // Expectata: nothing in it speaks to claude.ai, where the page was
    //   born: no window.claude runtime, no copy about a claude.ai name.
    ok(!/claude\.ai/i.test(HTML), 'index.html never mentions claude.ai');
    ok(!/window\.claude/.test(HTML), 'index.html never touches window.claude');
  }

  {
    // Replicata: three people have guessed. A stranger opens the page
    //   and does nothing.
    // Expectata: the dot sits mid-square; the lock button is there but
    //   grayed, with a hint; a name field sits beside it, empty; the
    //   answer is hidden; the page says how many have guessed (3). It
    //   asked the API for the guesses once and sent nothing. The
    //   browser now carries a lowercase v4 uuid.
    const world = makeWorld();
    seed(world, others);
    const page = await openPage(world, await profile());
    const s = await until(page, (z) => /\b3\b/.test(z.count),
                          'the page says 3 people have guessed');
    ok(s.snym !== null, 'the page has a name field (#snym)');
    same([s.apai, s.bpai], [50, 50], 'the dot starts mid-square');
    same(s.lock, { shown: true, disabled: true },
         'the lock button starts grayed, not hidden');
    same(s.snym, { shown: true, disabled: false, value: '' },
         'the name field starts empty and editable');
    ok(s.hint !== '', 'a grayed lock button says why');
    ok(s.consent !== null && s.consent !== '',
       'the page says what recording a guess means');
    ok(!s.reveal && !s.after && s.seals.length === 0,
       'the answer starts hidden');
    ok(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
       .test(s.dvid), 'the browser minted a v4 uuid; got ' + s.dvid);
    same([gets(world).length, posts(world).length], [1, 0],
         'one GET for the guesses, no POST');
    await page.screenshot({ path: path.join(SHOTS, 'desktop-ask.png'),
                            fullPage: true });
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
    ok(s1.hint !== '' && s1.hint !== s0.hint,
       'with B on the fence the hint says so');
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
    closeOut(world, 'the gate');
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
    same(s.rec, REC.recorded, 'the page says the guess is recorded');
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
    // (Chrome logs each dead request to the console; those are the
    // only page errors allowed here.)
    world.strays = world.strays.filter((x) => !/^page error/.test(x));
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
    // Replicata: read the colors as a stranger goes through the page.
    //   The page promises that all text outside the poems is
    //   human-written unless it is red. dreev wrote four of the strings
    //   around the lock button himself: the name field's placeholder,
    //   the line under the button about what locking in means, the
    //   hint to type a name, and the sentence shown when a save fails.
    // Expectata: none of those four is red, and neither is a name the
    //   visitor types. What an LLM wrote still is: the lock button's
    //   label, the hint about the dot, the count of guessers, the
    //   saving notice that takes the consent line's place, and the
    //   diagnostic inside the failure sentence.
    const world = makeWorld();
    seed(world, others);
    const page = await openPage(world, await profile());
    await until(page, (z) => /\b3\b/.test(z.count), 'three earlier guesses');
    const hues = () => page.evaluate(() => {
      const $ = (i) => document.getElementById(i);
      const hue = (el, pseudo) => getComputedStyle(el, pseudo).color;
      const diag = $('why').querySelector('.llm');
      return { red: hue($('lock')),  // the button's label is an LLM's
               placeholder: hue($('snym'), '::placeholder'),
               typed: hue($('snym')), consent: hue($('consent')),
               count: hue($('count')), hint: hue($('hint')),
               why: hue($('why')),
               diag: diag ? { hue: hue(diag), text: diag.textContent } : null };
    });
    // the dot sits mid-square: the hint is about the dot
    let c = await hues();
    ok((await snap(page)).hint !== '', 'a fresh page shows a hint');
    same(c.hint, c.red, 'the hint about the dot is LLM-red');
    same(c.count, c.red, 'the count of guessers is LLM-red');
    ok(c.placeholder !== c.red, 'the placeholder is not LLM-red; got '
       + c.placeholder);
    ok(c.consent !== c.red, 'the consent line is not LLM-red; got '
       + c.consent);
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
    // locking in, with the reply held back: the saving notice
    const asked = (await snap(page)).consent;
    world.net.POST = 'bounce';
    world.hold.POST = defer();
    await lockIn(page);
    await until(page, (z) => posts(world).length === 1
                             && z.consent !== asked, 'a saving notice shows');
    c = await hues();
    same(c.consent, c.red, 'the saving notice is LLM-red');
    // the save bounces: the failure sentence and its diagnostic
    world.hold.POST.go();
    await until(page, (z) => z.fail, 'a bounced save says so');
    c = await hues();
    ok(c.why !== c.red, 'the failure sentence is not LLM-red; got ' + c.why);
    ok(c.diag !== null && c.diag.hue === c.red && /404/.test(c.diag.text),
       'the diagnostic inside the failure sentence is LLM-red; got '
         + JSON.stringify(c.diag));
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
