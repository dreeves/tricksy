// Quals for apps-script/Code.gs, the API in front of the Google Sheet
// of guesses. The REAL Code.gs runs on an in-memory fake spreadsheet
// (fake-gas.js). Every qual starts ex nihilo from a new spreadsheet and
// is framed as a bug report would be: replicata (the steps), expectata
// (what should happen). A failure prints the resultata.
//
// Vocabulary: a "guess" is one visitor's pair of chances, in percent,
// that poem A and poem B are AI-generated, plus who and when.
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

// A spreadsheet nobody has run setup() on, and one somebody has
const virgin = () => makeGas();
const fresh = () => { const gas = makeGas(); gas.setup(); return gas; };
const peek = (gas, expr) => vm.runInContext(expr, gas);

const reply = (out) => {
  ok(out.mime === 'application/json',
     'every reply is served as JSON; got mime ' + out.mime);
  return JSON.parse(out.body);
};
const get = (gas) => reply(gas.doGet({ parameter: {} }));
const post = (gas, body) => reply(gas.doPost({ postData: {
  contents: typeof body === 'string' ? body : JSON.stringify(body) } }));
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

// Browser ids are lowercase v4 uuids, as crypto.randomUUID() mints
const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const trixie = { id: id(1), name: 'Trixie', a: 72, b: 38 };
const danny = { id: id(2), name: 'Danny', a: 10, b: 90 };
const HEAD = ['id', 'name', 'a', 'b', 'at'];
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

{
  // Replicata: deploy the script on a new spreadsheet; before anyone
  //   runs setup(), GET the guesses, then POST one.
  // Expectata: both refuse, saying which tab is missing and to run
  //   setup(); nothing creates the tab behind the operator's back.
  const gas = virgin();
  refused(get(gas), /"guesses" tab.*setup\(\)/,
          'GET before setup() refuses with marching orders');
  refused(post(gas, trixie), /"guesses" tab.*setup\(\)/,
          'POST before setup() refuses with marching orders');
  same(Object.keys(gas.__ss.sheets), [],
       'a refused request creates no tab');
}

{
  // Replicata: run setup() on a new spreadsheet.
  // Expectata: a "guesses" tab whose first row is the schema, bold and
  //   frozen, on a grid ROWS deep; and nobody has guessed.
  const gas = fresh();
  const sh = gas.__ss.sheets.guesses;
  same(sh.cells, [HEAD], 'setup() writes the header row and nothing else');
  same(peek(gas, 'HEAD'), HEAD, 'the schema is id, name, a, b, at');
  ok(sh.frozenRows === 1, 'setup() freezes the header row');
  ok(sh.weights[1] === 'bold', 'setup() bolds the header row');
  ok(sh.maxRows === peek(gas, 'ROWS') && sh.maxRows === 10000,
     'setup() grows the grid to ROWS = 10000 rows; got ' + sh.maxRows);
  same(get(gas), { guesses: [] }, 'GET on a new tab lists no guesses');
}

{
  // Replicata: run setup(), record a guess, run setup() again.
  // Expectata: the second setup() throws, naming the existing tab, and
  //   the recorded guess is untouched.
  const gas = fresh();
  post(gas, trixie);
  const before = JSON.stringify(cells(gas));
  let threw = '';
  try { gas.setup(); } catch (err) { threw = String(err); }
  ok(/^Error: .*already has a "guesses" tab/.test(threw),
     'a second setup() refuses; got ' + JSON.stringify(threw));
  ok(JSON.stringify(cells(gas)) === before,
     'a refused setup() leaves the guesses alone');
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
  same([g.id, g.name, g.a, g.b], [trixie.id, 'Trixie', 72, 38],
       'the reply carries the guess as sent');
  ok(ISO.test(g.at) && t0 <= g.at && g.at <= t1,
     'the guess is stamped with the server\'s ISO time; got ' + g.at);
  same(Object.keys(g), HEAD, 'a listed guess has exactly the schema\'s'
       + ' fields');
  same(cells(gas), [HEAD, [trixie.id, 'Trixie', 72, 38, g.at]],
       'row 2 holds the guess, chances as numbers');
  same(get(gas), res, 'GET afterwards lists the same guess');
}

{
  // Replicata: POST a guess from one browser, then POST a DIFFERENT
  //   guess under the same id (a second tab that never saw the first).
  // Expectata: first write wins. The second reply lists the first
  //   guess, and the sheet still has one data row.
  const gas = fresh();
  const first = post(gas, trixie);
  const second = post(gas, { id: trixie.id, name: 'Trixie again',
                             a: 5, b: 95 });
  same(second, first, 'a second guess under the same id changes nothing');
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
  same(one.guesses.map((g) => g.name), ['Trixie'],
       'the first reply lists the first guess');
  same(two.guesses.map((g) => g.name), ['Trixie', 'Danny'],
       'the second reply lists both, in arrival order');
  same(cells(gas).map((r) => r[1]), ['name', 'Trixie', 'Danny'],
       'the sheet holds both in arrival order');
}

{
  // Replicata: POST guesses at the legal extremes: chances 0, 49, 51
  //   and 100; a 1-character name and a 40-character one; a name with
  //   padding spaces; a name in another script.
  // Expectata: each is recorded exactly as sent.
  const gas = fresh();
  const legal = [
    { id: id(1), name: 'x', a: 0, b: 100 },
    { id: id(2), name: 'n'.repeat(40), a: 49, b: 51 },
    { id: id(3), name: '  padded  ', a: 100, b: 0 },
    { id: id(4), name: 'Ζωή 🐝', a: 51, b: 49 },
  ];
  legal.forEach((g) => {
    const res = post(gas, g);
    ok(res.error === undefined, 'legal guess ' + JSON.stringify(g)
       + ' is recorded; got ' + JSON.stringify(res));
  });
  same(get(gas).guesses.map((g) => [g.id, g.name, g.a, g.b]),
       legal.map((g) => [g.id, g.name, g.a, g.b]),
       'legal extremes are listed exactly as sent');
  ok(peek(gas, 'NAME_MAX') === 40, 'NAME_MAX is 40');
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
  const shape = /exactly the fields id, name, a, b/;
  const bad = [
    ['null', 'null', shape],
    ['an array', '[]', shape],
    ['a number', '5', shape],
    ['a string', '"guess"', shape],
    ['an empty object', {}, shape],
    ['no id', without('id'), shape],
    ['no name', without('name'), shape],
    ['no a', without('a'), shape],
    ['no b', without('b'), shape],
    ['an extra field', but({ at: '2026-11-27T00:00:00.000Z' }), shape],
    ['a non-string id', but({ id: 7 }), /\bid\b/],
    ['an uppercase id',
     but({ id: 'ABCDEF00-0000-4000-8000-000000000002' }), /\bid\b/],
    ['an overlong id', but({ id: danny.id + '0' }), /\bid\b/],
    ['an id that is no uuid', but({ id: 'danny' }), /\bid\b/],
    ['a version-1 uuid',
     but({ id: '00000000-0000-1000-8000-000000000002' }), /\bid\b/],
    ['an empty id', but({ id: '' }), /\bid\b/],
    ['a non-string name', but({ name: 42 }), /\bname\b/],
    ['an empty name', but({ name: '' }), /\bname\b/],
    ['a name of spaces', but({ name: '   ' }), /\bname\b/],
    ['a 41-character name', but({ name: 'n'.repeat(41) }), /\bname\b/],
    ['a on the fence', but({ a: 50 }), /\ba\b/],
    ['b on the fence', but({ b: 50 }), /\bb\b/],
    ['a below 0', but({ a: -1 }), /\ba\b/],
    ['b above 100', but({ b: 101 }), /\bb\b/],
    ['a fractional a', but({ a: 72.5 }), /\ba\b/],
    ['a as a string', but({ a: '72' }), /\ba\b/],
    ['b as null', but({ b: null }), /\bb\b/],
    ['b as a boolean', but({ b: true }), /\bb\b/],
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
    const res = post(gas, { id: id(i + 1), name, a: 60, b: 40 });
    ok(res.error === undefined, 'name ' + JSON.stringify(name)
       + ' is recorded; got ' + JSON.stringify(res));
  });
  same(get(gas).guesses.map((g) => g.name), names,
       'tricky names are listed as the exact characters sent');
  same(cells(gas).slice(1).map((r) => r[1]), names,
       'tricky names sit in the sheet as the exact characters sent');
  same(cells(gas).slice(1).map((r) => [typeof r[0], typeof r[2],
                                       typeof r[3], typeof r[4]]),
       names.map(() => ['string', 'number', 'number', 'string']),
       'ids and timestamps stay strings, chances stay numbers');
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
  gas.__world.writes.length = 0;  // setup()'s own writes aren't requests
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
  const res = post(gas, { id: id(3), name: 'Gabe', a: 20, b: 80 });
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
  const at = '2026-11-27T00:00:00.000Z';
  const sh = gas.__ss.sheets.guesses;
  for (let n = 1; n < sh.maxRows; n++) {
    sh.cells.push([id(n), 'n' + n, 60, 40, at]);
  }
  ok(sh.cells.length === sh.maxRows, 'the grid is full');
  const before = JSON.stringify(sh.cells);
  refused(post(gas, { id: id(sh.maxRows), name: 'late', a: 60, b: 40 }),
          /"guesses" tab is full \(10000 rows\).*add rows/,
          'a guess past the grid\'s last row is refused with marching'
            + ' orders');
  ok(JSON.stringify(sh.cells) === before, 'a full sheet is left untouched');
  ok(post(gas, { id: id(1), name: 'n1', a: 60, b: 40 }).guesses.length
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
  const drift = /schema drift.*\[id, who, a, b, at\].*\[id, name, a, b, at\]/;
  refused(get(gas), drift, 'GET refuses a hand-edited header row');
  refused(post(gas, danny), drift, 'POST refuses a hand-edited header row');
  ok(cells(gas).length === 2, 'no guess is written under a drifted header');
}

{
  // Replicata: someone hand-edits the sheet's rows: blanks out a row in
  //   the middle; types a word into a chance; puts a chance on the
  //   fence; pastes a second row under an existing id.
  // Expectata: for each, GET refuses and names the offending row (or
  //   the shared id), instead of listing rows that aren't guesses.
  const at = '2026-11-27T00:00:00.000Z';
  const seeded = () => {
    const gas = fresh();
    cells(gas).push([id(1), 'Trixie', 72, 38, at], [id(2), 'Danny', 10, 90, at],
                    [id(3), 'Gabe', 20, 80, at]);
    return gas;
  };
  let gas = seeded();
  same(get(gas).guesses.map((g) => g.name), ['Trixie', 'Danny', 'Gabe'],
       'well-formed hand-entered rows are listed');
  gas = seeded();
  cells(gas)[2] = ['', '', '', '', ''];
  refused(get(gas), /row 3 of the "guesses" tab/,
          'a blank row between guesses is refused by row number');
  gas = seeded();
  cells(gas)[3][2] = 'seventy';
  refused(get(gas), /row 4 of the "guesses" tab.*\ba\b/,
          'a chance that is a word is refused by row number and field');
  gas = seeded();
  cells(gas)[1][3] = 50;
  refused(get(gas), /row 2 of the "guesses" tab.*\bb\b/,
          'a hand-entered chance on the fence is refused');
  gas = seeded();
  cells(gas)[3][0] = id(1);
  refused(get(gas), /share the id 00000000-0000-4000-8000-000000000001/,
          'two rows under one id are refused, naming the id');
  refused(post(gas, danny), /share the id/,
          'POST refuses the same corrupted sheet');
}

{
  // Replicata: the operator keeps notes in column F, filled down well
  //   past the last guess (to row 50). Then a new guess arrives.
  // Expectata: the notes are invisible to the API: GET lists only the
  //   real guesses, and the new guess lands in the row right under the
  //   last one, not under the notes.
  const gas = fresh();
  post(gas, trixie);
  const sh = gas.__ss.sheets.guesses;
  for (let r = 0; r < 50; r++) {
    while (sh.cells.length <= r) sh.cells.push([]);
    while (sh.cells[r].length < 6) sh.cells[r].push('');
    sh.cells[r][5] = 'note ' + (r + 1);
  }
  same(get(gas).guesses.map((g) => g.name), ['Trixie'],
       'side-column notes below the guesses are not guesses');
  const res = post(gas, danny);
  same(res.guesses.map((g) => g.name), ['Trixie', 'Danny'],
       'a guess is recorded beside the notes');
  same(sh.cells[2].slice(0, 2), [danny.id, 'Danny'],
       'the new guess lands in row 3, right under the last guess');
  ok(sh.cells[2][5] === 'note 3' && sh.cells[49][5] === 'note 50',
     'the notes are untouched');
}

console.log('gas-quals: ' + passed + ' checks passed');
