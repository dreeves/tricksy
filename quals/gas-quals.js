// Quals for apps-script/Code.gs, the API in front of the Google Sheet
// of guesses. The REAL Code.gs runs on an in-memory fake spreadsheet
// (fake-gas.js). Every qual starts ex nihilo from a new spreadsheet and
// is framed as a bug report would be: replicata (the steps), expectata
// (what should happen). A failure prints the resultata.
//
// Vocabulary (defined atop Code.gs): a GUESS is one visitor's verdict,
// with fields dvid (their browser's uuid), snym (the name they typed),
// apai and bpai (poem A's / poem B's probability of being AI, in whole
// percent), tini (when the server recorded it), dvtz (their browser's
// time zone) and hush (the email they gave, if any, encrypted for
// dreev's eyes only).
//
// Run: node quals/gas-quals.js
'use strict';
const vm = require('vm');
const makeGas = require('./fake-gas');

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

const get = (gas) => reply(gas.doGet({ parameter: {} }));
const post = (gas, body) => reply(gas.doPost({ postData: {
  contents: typeof body === 'string' ? body : JSON.stringify(body) } }));
// A spreadsheet the API has never touched, and one whose "guesses" tab
// a first request has already built
const virgin = () => makeGas();
const fresh = () => { const gas = makeGas(); get(gas); return gas; };
const peek = (gas, expr) => vm.runInContext(expr, gas);

const reply = (out) => {
  ok(out.mime === 'application/json',
     'every reply is served as JSON; got mime ' + out.mime);
  return JSON.parse(out.body);
};
// the guesses tab's cells, header row included
const cells = (gas) => gas.__ss.sheets.guesses.cells;
// A refusal from Code.gs's own asserts reads "Error: ..." and names
// what was wrong; a crash (TypeError and friends) is not a refusal.
const refused = (res, naming, label) => {
  ok(typeof res.error === 'string' && /^Error: /.test(res.error)
     && naming.test(res.error) && res.guesses === undefined,
     label + '\n  expected: a refusal matching ' + naming
       + '\n  got:      ' + JSON.stringify(res));
};

// A dvid is a lowercase v4 uuid, as crypto.randomUUID() mints
const uuid = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
// A hush is 512 characters of base64 (see Code.gs), and Code.gs can
// check only its shape. So these stand in for real ones: base64 of 384
// copies of the byte n, a different hush for each n.
const hushOf = (n) => Buffer.alloc(384, n).toString('base64');
const trixie = { dvid: uuid(1), snym: 'Trixie', apai: 72, bpai: 38,
                 dvtz: 'America/Los_Angeles', hush: hushOf(1) };
const danny = { dvid: uuid(2), snym: 'Danny', apai: 10, bpai: 90,
                dvtz: 'Europe/Vienna', hush: hushOf(2) };
const HEAD = ['dvid', 'snym', 'apai', 'bpai', 'tini', 'dvtz', 'hush'];
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

{
  // Replicata: deploy the script on a new spreadsheet, one with no
  //   "guesses" tab, and GET the guesses. Then GET again.
  // Expectata: nobody has guessed, and the first request leaves behind
  //   a "guesses" tab whose first row is the schema, bold and frozen,
  //   on a grid ROWS deep. No human builds it. The second request
  //   finds it and builds nothing.
  const gas = virgin();
  same(Object.keys(gas.__ss.sheets), [], 'a new spreadsheet has no tabs');
  same(get(gas), { guesses: [] }, 'GET on a new spreadsheet lists no'
       + ' guesses');
  same(Object.keys(gas.__ss.sheets), ['guesses'],
       'the first GET builds the "guesses" tab');
  const sh = gas.__ss.sheets.guesses;
  same(sh.cells, [HEAD], 'a new tab holds the header row and nothing else');
  same(peek(gas, 'HEAD'), HEAD,
       'the schema is dvid, snym, apai, bpai, tini, dvtz, hush');
  ok(sh.frozenRows === 1, 'a new tab\'s header row is frozen');
  ok(sh.weights[1] === 'bold', 'a new tab\'s header row is bold');
  ok(sh.maxRows === peek(gas, 'ROWS') && sh.maxRows === 10000,
     'a new tab\'s grid is ROWS = 10000 rows deep; got ' + sh.maxRows);
  same(get(gas), { guesses: [] }, 'a second GET still lists no guesses');
  ok(gas.__ss.sheets.guesses === sh && sh.cells.length === 1,
     'a second GET finds the tab and builds nothing');
}

{
  // Replicata: on a new spreadsheet, the very first request is a POST
  //   of Trixie's guess.
  // Expectata: the tab is built on the way, and her guess is row 2.
  const gas = virgin();
  const res = post(gas, trixie);
  same(res.guesses.map((g) => g.snym), ['Trixie'],
       'a first-ever POST is recorded');
  same(cells(gas).map((r) => r[1]), ['snym', 'Trixie'],
       'under a header row built on the way');
}

{
  // Replicata: guesses are on record. The operator deletes the
  //   "guesses" tab in the Sheet (which is the whole of a schema
  //   migration). The page then GETs, and Danny guesses.
  // Expectata: the next request builds a fresh, empty tab, and Danny's
  //   guess is its row 2. Nobody runs anything by hand.
  const gas = fresh();
  post(gas, trixie);
  delete gas.__ss.sheets.guesses;
  same(get(gas), { guesses: [] },
       'with the tab deleted, GET lists no guesses');
  same(cells(gas), [HEAD], 'a fresh tab stands where the old one was');
  same(post(gas, danny).guesses.map((g) => g.snym), ['Danny'],
       'the next guess is the fresh tab\'s first');

  // Replicata (continued): the operator instead RENAMES the tab, to
  //   keep it for posterity ("guesses-old").
  // Expectata: a fresh "guesses" tab is built beside it, and the
  //   renamed tab keeps its rows.
  gas.__ss.sheets['guesses-old'] = gas.__ss.sheets.guesses;
  delete gas.__ss.sheets.guesses;
  same(get(gas), { guesses: [] },
       'with the tab renamed, GET lists no guesses');
  same(gas.__ss.sheets['guesses-old'].cells.map((r) => r[1]),
       ['snym', 'Danny'], 'the renamed tab keeps its rows');
  same(cells(gas), [HEAD], 'a fresh tab is built beside it');
}

{
  // Replicata: on a set-up spreadsheet, POST Trixie's guess (72% A,
  //   38% B).
  // Expectata: the reply lists exactly that guess, stamped with the
  //   server's time; row 2 of the sheet holds it, the chances as
  //   numbers, everything else as the exact strings.
  const gas = fresh();
  const t0 = new Date().toISOString();
  const res = post(gas, trixie);
  const t1 = new Date().toISOString();
  ok(res.error === undefined, 'a valid guess is not refused; got '
     + JSON.stringify(res));
  ok(res.guesses.length === 1, 'the reply lists one guess');
  const g = res.guesses[0];
  same([g.dvid, g.snym, g.apai, g.bpai, g.dvtz, g.hush],
       [trixie.dvid, 'Trixie', 72, 38, 'America/Los_Angeles', hushOf(1)],
       'the reply carries the guess as sent');
  ok(ISO.test(g.tini) && t0 <= g.tini && g.tini <= t1,
     'the guess is stamped with the server\'s ISO time; got ' + g.tini);
  same(Object.keys(g), HEAD, 'a listed guess has exactly the schema\'s'
       + ' fields');
  same(cells(gas), [HEAD, [trixie.dvid, 'Trixie', 72, 38, g.tini,
                           'America/Los_Angeles', hushOf(1)]],
       'row 2 holds the guess, chances as numbers');
  same(get(gas), res, 'GET afterwards lists the same guess');
}

{
  // Replicata: POST a guess from one browser, then POST a DIFFERENT
  //   guess under the same dvid (a second tab that never saw the first).
  // Expectata: first write wins. The second reply lists the first
  //   guess, and the sheet still has one data row.
  const gas = fresh();
  const first = post(gas, trixie);
  const second = post(gas, { dvid: trixie.dvid, snym: 'Trixie again',
                             dvtz: 'Asia/Tokyo', hush: hushOf(9),
                             apai: 5, bpai: 95 });
  same(second, first, 'a second guess under the same dvid changes nothing');
  ok(cells(gas).length === 2, 'the sheet still holds one guess');
}

{
  // Replicata: POST a guess, lose the reply, POST the same guess again.
  // Expectata: the retry is harmless: same reply, still one row.
  const gas = fresh();
  const first = post(gas, trixie);
  same(post(gas, trixie), first, 'a retried save returns the same list');
  ok(cells(gas).length === 2, 'a retried save adds no row');
}

{
  // Replicata: two browsers each POST a guess.
  // Expectata: two rows, in arrival order, and each reply lists every
  //   guess so far.
  const gas = fresh();
  const one = post(gas, trixie);
  const two = post(gas, danny);
  same(one.guesses.map((g) => g.snym), ['Trixie'],
       'the first reply lists the first guess');
  same(two.guesses.map((g) => g.snym), ['Trixie', 'Danny'],
       'the second reply lists both, in arrival order');
  same(cells(gas).map((r) => r[1]), ['snym', 'Trixie', 'Danny'],
       'the sheet holds both in arrival order');
}

{
  // Replicata: POST guesses at the legal extremes: chances 0, 49, 51
  //   and 100; a 1-character name and a 40-character one; a name with
  //   padding spaces; a name in another script.
  // Expectata: each is recorded exactly as sent.
  const gas = fresh();
  const legal = [
    { dvid: uuid(1), snym: 'x', apai: 0, bpai: 100, dvtz: 'UTC',
      hush: hushOf(1) },
    { dvid: uuid(2), snym: 'n'.repeat(40), apai: 49, bpai: 51,
      dvtz: 'America/Argentina/Buenos_Aires', hush: hushOf(2) },
    { dvid: uuid(3), snym: '  padded  ', apai: 100, bpai: 0,
      dvtz: 'Etc/GMT+5', hush: hushOf(3) },
    { dvid: uuid(4), snym: 'Ζωή 🐝', apai: 51, bpai: 49,
      dvtz: 'America/Port-au-Prince', hush: hushOf(4) },
  ];
  legal.forEach((g) => {
    const res = post(gas, g);
    ok(res.error === undefined, 'legal guess ' + JSON.stringify(g)
       + ' is recorded; got ' + JSON.stringify(res));
  });
  same(get(gas).guesses.map((g) => [g.dvid, g.snym, g.apai, g.bpai, g.dvtz,
                                    g.hush]),
       legal.map((g) => [g.dvid, g.snym, g.apai, g.bpai, g.dvtz, g.hush]),
       'legal extremes are listed exactly as sent');
  ok(peek(gas, 'SNYM_MAX') === 40, 'SNYM_MAX is 40');
}

{
  // Replicata: POST each of these malformed guesses to a set-up
  //   spreadsheet that already holds Trixie's.
  // Expectata: each is refused in words naming the bad field, and the
  //   sheet is left exactly as it was. Nothing is trimmed, rounded,
  //   defaulted or otherwise fixed up.
  const gas = fresh();
  post(gas, trixie);
  const before = JSON.stringify(cells(gas));
  const but = (changes) => Object.assign({}, danny, changes);
  const without = (f) => { const g = but({}); delete g[f]; return g; };
  const shape = /exactly the fields dvid, snym, apai, bpai, dvtz, hush/;
  const bad = [
    ['null', 'null', shape],
    ['an array', '[]', shape],
    ['a number', '5', shape],
    ['a string', '"guess"', shape],
    ['an empty object', {}, shape],
    ['no dvid', without('dvid'), shape],
    ['no snym', without('snym'), shape],
    ['no apai', without('apai'), shape],
    ['no bpai', without('bpai'), shape],
    ['no dvtz', without('dvtz'), shape],
    ['no hush', without('hush'), shape],
    ['an extra field', but({ tini: '2026-11-27T00:00:00.000Z' }), shape],
    ['a non-string dvid', but({ dvid: 7 }), /\bdvid\b/],
    ['an uppercase dvid',
     but({ dvid: 'ABCDEF00-0000-4000-8000-000000000002' }), /\bdvid\b/],
    ['an overlong dvid', but({ dvid: danny.dvid + '0' }), /\bdvid\b/],
    ['a dvid that is no uuid', but({ dvid: 'danny' }), /\bdvid\b/],
    ['a version-1 uuid',
     but({ dvid: '00000000-0000-1000-8000-000000000002' }), /\bdvid\b/],
    ['an empty dvid', but({ dvid: '' }), /\bdvid\b/],
    ['a non-string snym', but({ snym: 42 }), /\bsnym\b/],
    ['an empty snym', but({ snym: '' }), /\bsnym\b/],
    ['a snym of spaces', but({ snym: '   ' }), /\bsnym\b/],
    ['a 41-character snym', but({ snym: 'n'.repeat(41) }), /\bsnym\b/],
    ['apai on the fence', but({ apai: 50 }), /\bapai\b/],
    ['bpai on the fence', but({ bpai: 50 }), /\bbpai\b/],
    ['apai below 0', but({ apai: -1 }), /\bapai\b/],
    ['bpai above 100', but({ bpai: 101 }), /\bbpai\b/],
    ['a fractional apai', but({ apai: 72.5 }), /\bapai\b/],
    ['apai as a string', but({ apai: '72' }), /\bapai\b/],
    ['bpai as null', but({ bpai: null }), /\bbpai\b/],
    ['bpai as a boolean', but({ bpai: true }), /\bbpai\b/],
    ['a non-string dvtz', but({ dvtz: 5 }), /\bdvtz\b/],
    ['an empty dvtz', but({ dvtz: '' }), /\bdvtz\b/],
    ['a dvtz that is no time zone', but({ dvtz: 'nowhere at all' }),
     /\bdvtz\b/],
    ['a dvtz that is a formula', but({ dvtz: '=1+1' }), /\bdvtz\b/],
    ['an overlong dvtz', but({ dvtz: 'A/' + 'x'.repeat(63) }), /\bdvtz\b/],
    ['a non-string hush', but({ hush: 5 }), /\bhush\b/],
    ['an empty hush', but({ hush: '' }), /\bhush\b/],
    ['a hush one character short', but({ hush: hushOf(2).slice(1) }),
     /\bhush\b/],
    ['a hush one character long', but({ hush: hushOf(2) + 'A' }),
     /\bhush\b/],
    ['a hush ending in base64 padding',
     but({ hush: hushOf(2).slice(1) + '=' }), /\bhush\b/],
    ['a hush in the URL-safe alphabet',
     but({ hush: '-' + hushOf(2).slice(1) }), /\bhush\b/],
    ['a hush with a line break in it',
     but({ hush: hushOf(2).slice(0, 256) + '\n' + hushOf(2).slice(257) }),
     /\bhush\b/],
    ['an email in the clear', but({ hush: 'danny@example.org' }),
     /\bhush\b/],
  ];
  bad.forEach(([what, body, naming]) => {
    refused(post(gas, body), naming, 'a guess with ' + what
            + ' is refused');
    ok(JSON.stringify(cells(gas)) === before,
       'a guess with ' + what + ' leaves the sheet untouched');
  });
  // ...and a body that isn't JSON at all dies in the parser, loudly
  const res = post(gas, 'a=72&b=38');
  ok(typeof res.error === 'string' && /^SyntaxError/.test(res.error),
     'a non-JSON body is refused by the parser; got '
       + JSON.stringify(res));
  ok(JSON.stringify(cells(gas)) === before,
     'a non-JSON body leaves the sheet untouched');
}

{
  // Replicata: POST guesses under names that Sheets would reinterpret
  //   if they were typed into a cell: a formula, numbers, a boolean,
  //   dates, a leading apostrophe; plus markup and punctuation.
  // Expectata: each name comes back from GET, and sits in the sheet,
  //   as exactly the characters sent. No formula runs, "007" stays
  //   "007", and the apostrophe survives.
  const gas = fresh();
  const names = ['=1+1', '=IMPORTXML("http://x.test","//a")', '+1+1',
                 '007', '1e5', '-3.5', ' 42 ', 'TRUE', 'false', '3/4',
                 '2026-11-28', "'t Hooft", "''", 'a,b', 'say "hi"',
                 '<img src=x onerror=alert(1)>', 'two\nlines', '\ttab'];
  names.forEach((name, i) => {
    const res = post(gas, { dvid: uuid(i + 1), snym: name, apai: 60,
                            bpai: 40, dvtz: 'UTC', hush: hushOf(i + 1) });
    ok(res.error === undefined, 'name ' + JSON.stringify(name)
       + ' is recorded; got ' + JSON.stringify(res));
  });
  same(get(gas).guesses.map((g) => g.snym), names,
       'tricky names are listed as the exact characters sent');
  same(cells(gas).slice(1).map((r) => r[1]), names,
       'tricky names sit in the sheet as the exact characters sent');
  same(cells(gas).slice(1).map((r) => [typeof r[0], typeof r[2],
                                       typeof r[3], typeof r[4], r[5],
                                       typeof r[6]]),
       names.map(() => ['string', 'number', 'number', 'string', 'UTC',
                        'string']),
       'dvids, timestamps, time zones and hushes stay strings, chances'
         + ' stay numbers');
}

{
  // Replicata: POST guesses whose hushes begin with "+" and with "/",
  //   as base64 can. Sheets reads a leading "+" as a formula if it is
  //   typed into a cell.
  // Expectata: each hush comes back from GET, and sits in the sheet,
  //   as exactly the characters sent.
  const gas = fresh();
  const hushes = [hushOf(0xf8), hushOf(0xff)];
  same(hushes.map((h) => h[0]), ['+', '/'],
       'the two hushes begin with "+" and "/"');
  hushes.forEach((hush, i) => {
    const res = post(gas, Object.assign({}, trixie, { dvid: uuid(i + 1),
                                                      hush }));
    ok(res.error === undefined, 'a hush beginning with ' + hush[0]
       + ' is recorded; got ' + JSON.stringify(res));
  });
  same(get(gas).guesses.map((g) => g.hush), hushes,
       'such hushes are listed as the exact characters sent');
  same(cells(gas).slice(1).map((r) => r[6]), hushes,
       'such hushes sit in the sheet as the exact characters sent');
}

{
  // Replicata: POST a guess on a day when Sheets stores a cell as
  //   something other than what it was handed (modeled here by
  //   upper-casing every string as it lands).
  // Expectata: the save is refused, quoting what was stored and what
  //   was sent, rather than reporting success for an altered guess.
  const gas = fresh();
  gas.__world.mangle = (v) => typeof v === 'string' ? v.toUpperCase() : v;
  refused(post(gas, trixie), /Sheets stored.*TRIXIE.*instead of.*Trixie/,
          'a guess that Sheets altered on the way in is refused');
}

{
  // Replicata: POST a guess, a refused guess, and a guess while another
  //   execution holds the script lock.
  // Expectata: every write to the sheet happens with the lock held; the
  //   lock is released after a success and after a refusal; and a busy
  //   lock is a refusal, not a second writer.
  const gas = fresh();
  gas.__world.writes.length = 0;  // the tab's own birth isn't a guess
  post(gas, trixie);
  ok(gas.__world.writes.length === 1
     && gas.__world.writes.every((w) => w.locked),
     'a guess is written under the script lock; got '
       + JSON.stringify(gas.__world.writes));
  ok(gas.__world.lock.held === false, 'the lock is released after a save');
  gas.__world.mangle = () => 'mangled';
  post(gas, danny);
  gas.__world.mangle = (v) => v;
  ok(gas.__world.lock.held === false,
     'the lock is released after a refusal thrown while it was held');
  gas.__world.lock.held = true;  // another execution is mid-write
  const res = post(gas, { dvid: uuid(3), snym: 'Gabe', apai: 20, bpai: 80,
                          dvtz: 'Africa/Lagos', hush: hushOf(3) });
  ok(typeof res.error === 'string' && /Lock timeout/.test(res.error),
     'a busy lock refuses the save; got ' + JSON.stringify(res));
  ok(gas.__world.lock.held === true,
     'a refused waiter does not release the other execution\'s lock');
}

{
  // Replicata: fill the tab's grid to its last row, then POST one more
  //   guess.
  // Expectata: the save is refused, saying the tab is full and what to
  //   do about it; the full sheet is untouched. A repeat of a recorded
  //   guess still gets its list back.
  const gas = fresh();
  const tini = '2026-11-27T00:00:00.000Z';
  const sh = gas.__ss.sheets.guesses;
  for (let n = 1; n < sh.maxRows; n++) {
    sh.cells.push([uuid(n), 'n' + n, 60, 40, tini, 'UTC', hushOf(1)]);
  }
  ok(sh.cells.length === sh.maxRows, 'the grid is full');
  const before = JSON.stringify(sh.cells);
  refused(post(gas, { dvid: uuid(sh.maxRows), snym: 'late', apai: 60,
                      bpai: 40, dvtz: 'UTC', hush: hushOf(2) }),
          /"guesses" tab is full \(10000 rows\).*add rows/,
          'a guess past the grid\'s last row is refused with marching'
            + ' orders');
  ok(JSON.stringify(sh.cells) === before, 'a full sheet is left untouched');
  ok(post(gas, { dvid: uuid(1), snym: 'n1', apai: 60, bpai: 40,
                 dvtz: 'UTC', hush: hushOf(1) }).guesses.length
     === sh.maxRows - 1, 'an earlier guesser still gets the list back');
}

{
  // Replicata: someone renames a header cell in the sheet by hand
  //   ("name" becomes "who"), then the page GETs and POSTs.
  // Expectata: both refuse, quoting the header found and the header
  //   expected, because every row is read by position.
  const gas = fresh();
  post(gas, trixie);
  cells(gas)[0][1] = 'who';
  const drift = /schema drift.*\[dvid, who, apai, bpai, tini, dvtz, hush\].*\[dvid, snym, apai, bpai, tini, dvtz, hush\]/;
  refused(get(gas), drift, 'GET refuses a hand-edited header row');
  refused(post(gas, danny), drift, 'POST refuses a hand-edited header row');
  ok(cells(gas).length === 2, 'no guess is written under a drifted header');
}

{
  // Replicata: someone hand-edits the sheet's rows: blanks out a row in
  //   the middle; types a word into a chance; puts a chance on the
  //   fence; pastes a second row under an existing dvid.
  // Expectata: for each, GET refuses and names the offending row (or
  //   the shared dvid), instead of listing rows that aren't guesses.
  const tini = '2026-11-27T00:00:00.000Z';
  const seeded = () => {
    const gas = fresh();
    cells(gas).push([uuid(1), 'Trixie', 72, 38, tini, 'UTC', hushOf(1)],
                    [uuid(2), 'Danny', 10, 90, tini, 'UTC', hushOf(2)],
                    [uuid(3), 'Gabe', 20, 80, tini, 'UTC', hushOf(3)]);
    return gas;
  };
  let gas = seeded();
  same(get(gas).guesses.map((g) => g.snym), ['Trixie', 'Danny', 'Gabe'],
       'well-formed hand-entered rows are listed');
  gas = seeded();
  cells(gas)[2] = ['', '', '', '', '', '', ''];
  refused(get(gas), /row 3 of the "guesses" tab/,
          'a blank row between guesses is refused by row number');
  gas = seeded();
  cells(gas)[3][2] = 'seventy';
  refused(get(gas), /row 4 of the "guesses" tab.*\bapai\b/,
          'a chance that is a word is refused by row number and field');
  gas = seeded();
  cells(gas)[1][3] = 50;
  refused(get(gas), /row 2 of the "guesses" tab.*\bbpai\b/,
          'a hand-entered chance on the fence is refused');
  gas = seeded();
  cells(gas)[2][5] = 'Mars/Olympus Mons';
  refused(get(gas), /row 3 of the "guesses" tab.*\bdvtz\b/,
          'a hand-typed time zone that is no time zone is refused');
  gas = seeded();
  cells(gas)[2][6] = '';
  refused(get(gas), /row 3 of the "guesses" tab.*\bhush\b/,
          'a row whose hush was left blank is refused by row number and'
            + ' field');
  gas = seeded();
  cells(gas)[3][0] = uuid(1);
  refused(get(gas), /share the dvid 00000000-0000-4000-8000-000000000001/,
          'two rows under one dvid are refused, naming it');
  refused(post(gas, danny), /share the dvid/,
          'POST refuses the same corrupted sheet');
}

{
  // Replicata: the operator keeps notes in column H, the first column
  //   right of the schema's, filled down well past the last guess (to
  //   row 50). Then a new guess arrives.
  // Expectata: the notes are invisible to the API: GET lists only the
  //   real guesses, and the new guess lands in the row right under the
  //   last one, not under the notes.
  const gas = fresh();
  post(gas, trixie);
  const sh = gas.__ss.sheets.guesses;
  for (let r = 0; r < 50; r++) {
    while (sh.cells.length <= r) sh.cells.push([]);
    while (sh.cells[r].length < 8) sh.cells[r].push('');
    sh.cells[r][7] = 'note ' + (r + 1);
  }
  same(get(gas).guesses.map((g) => g.snym), ['Trixie'],
       'side-column notes below the guesses are not guesses');
  const res = post(gas, danny);
  same(res.guesses.map((g) => g.snym), ['Trixie', 'Danny'],
       'a guess is recorded beside the notes');
  same(sh.cells[2].slice(0, 2), [danny.dvid, 'Danny'],
       'the new guess lands in row 3, right under the last guess');
  ok(sh.cells[2][7] === 'note 3' && sh.cells[49][7] === 'note 50',
     'the notes are untouched');
}

{
  // Replicata: the tab as the code before hush built it: six columns,
  //   holding Trixie's and Danny's guesses. The code with hush is
  //   deployed and the page GETs. Then the operator migrates the tab
  //   by hand: types "hush" into G1 and pastes a hush into each
  //   guess's cell in column G. The page GETs again, and Gabe guesses.
  // Expectata: before the migration, GET refuses with schema drift,
  //   quoting the header found (no hush) and the header expected.
  //   After it, GET lists both old guesses with their hushes, and
  //   Gabe's guess lands in row 4, under them.
  const gas = fresh();
  const tini = '2026-11-27T00:00:00.000Z';
  const sh = gas.__ss.sheets.guesses;
  sh.cells = [HEAD.slice(0, 6),
              [uuid(1), 'Trixie', 72, 38, tini, 'UTC'],
              [uuid(2), 'Danny', 10, 90, tini, 'UTC']];
  refused(get(gas), /schema drift.*\[dvid, snym, apai, bpai, tini, dvtz, \].*\[dvid, snym, apai, bpai, tini, dvtz, hush\]/,
          'an unmigrated six-column tab is refused as schema drift');
  sh.cells[0].push('hush');
  sh.cells[1].push(hushOf(1));
  sh.cells[2].push(hushOf(2));
  same(get(gas).guesses.map((g) => [g.snym, g.hush]),
       [['Trixie', hushOf(1)], ['Danny', hushOf(2)]],
       'the migrated tab lists the old guesses with their hushes');
  same(post(gas, { dvid: uuid(3), snym: 'Gabe', apai: 20, bpai: 80,
                   dvtz: 'Africa/Lagos', hush: hushOf(3) })
         .guesses.map((g) => g.snym), ['Trixie', 'Danny', 'Gabe'],
       'a new guess joins them');
  same(sh.cells[3].slice(0, 2), [uuid(3), 'Gabe'],
       'the new guess lands in row 4');
}

console.log('gas-quals: ' + passed + ' checks passed');
