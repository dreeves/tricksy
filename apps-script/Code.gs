// Tricksy API: a Google Apps Script web app bound to the spreadsheet
// that holds everyone's guesses. GET lists the guesses; POST records
// one and replies with the list. The page (index.html) is its only
// client.
//
// Vocabulary: a GUESS is one visitor's pair of chances, in percent,
// that poem A and poem B are AI-generated: a and b, whole numbers from
// 0 to 100, never 50 (the page makes everyone lean). It is filed under
// id, a uuid the visitor's browser mints once and keeps, and name,
// whatever the visitor typed. at is when the server recorded it.
//
// Deploying: `npm run deploy` from the repo (clasp). The /exec URL
// never changes.

const TAB = 'guesses';
// The header row IS the schema: every row is read by position.
const HEAD = ['id', 'name', 'a', 'b', 'at'];
// How deep setup() makes the tab's grid. A guess needs a grid row to
// land in, so this is how many rows the tab can hold before record()
// refuses.
const ROWS = 10000;
const NAME_MAX = 40;
// What crypto.randomUUID() mints: a lowercase version-4 uuid
const ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// What Date.prototype.toISOString() returns
const AT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function doGet() {
  return respond(function () {
    return { guesses: load(tab()) };
  });
}

function doPost(e) {
  return respond(function () {
    const req = JSON.parse(e.postData.contents);
    assert(req !== null && typeof req === 'object' && !Array.isArray(req)
           && Object.keys(req).sort().join() === 'a,b,id,name',
           'the request is not a JSON object with exactly the fields'
           + ' id, name, a, b: ' + JSON.stringify(req).slice(0, 80));
    const guess = { id: req.id, name: req.name, a: req.a, b: req.b,
                    at: new Date().toISOString() };
    checkGuess(guess, 'the request');
    return withLock(function () { return record(guess); });
  });
}

// Apps Script can't set an HTTP status, and a throw that escapes
// doGet/doPost is served as an HTML error page. So every failure is
// caught here, at the one exit, and sent as { error: words } for the
// page to judge.
function respond(work) {
  let reply;
  try { reply = work(); } catch (err) { reply = { error: String(err) }; }
  return ContentService.createTextOutput(JSON.stringify(reply))
    .setMimeType(ContentService.MimeType.JSON);
}

// One writer at a time: record() reads the tab, decides, then writes,
// and two executions interleaving there could both record under one id
// or both aim at the same row.
function withLock(work) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try { return work(); } finally { lock.releaseLock(); }
}

// Throws unless g is a guess. whose names the suspect in the message:
// "the request", or a row of the tab.
function checkGuess(g, whose) {
  assert(typeof g.id === 'string' && ID_RE.test(g.id),
         whose + ': id is not a lowercase version-4 uuid');
  assert(typeof g.name === 'string' && g.name.length <= NAME_MAX
         && /\S/.test(g.name),
         whose + ': name is not a string of 1 to ' + NAME_MAX
         + ' characters, at least one of them not a space');
  ['a', 'b'].forEach(function (f) {
    assert(Number.isInteger(g[f]) && g[f] >= 0 && g[f] <= 100
           && g[f] !== 50,
           whose + ': ' + f + ' is not a whole number from 0 to 100'
           + ' other than 50');
  });
  assert(typeof g.at === 'string' && AT_RE.test(g.at),
         whose + ': at is not an ISO timestamp');
}

function tab() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(TAB);
  assert(sh !== null, 'no "' + TAB + '" tab in this spreadsheet: run'
         + ' setup() from the Apps Script editor');
  return sh;
}

// Every guess in the tab, in arrival order. Only the schema's columns
// are read, so columns added to the right (notes, formulas) are
// invisible here, and rows that are blank in the schema's columns
// below the last guess are not guesses. Anything else that isn't a
// guess (a blank row between guesses, a hand-typed word where a chance
// goes, two rows under one id) is refused by name, never skipped.
function load(sh) {
  const grid = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1),
                           HEAD.length).getValues();
  const head = grid[0].map(String);
  assert(head.join() === HEAD.join(),
         'schema drift: the "' + TAB + '" tab\'s header row is ['
         + head.join(', ') + '] but this code expects ['
         + HEAD.join(', ') + ']');
  const depth = grid.map(function (row) {
    return row.some(function (v) { return v !== ''; });
  }).lastIndexOf(true) + 1;
  const guesses = grid.slice(1, depth).map(function (row, i) {
    const g = {};
    HEAD.forEach(function (h, c) { g[h] = row[c]; });
    checkGuess(g, 'row ' + (i + 2) + ' of the "' + TAB + '" tab');
    return g;
  });
  const ids = guesses.map(function (g) { return g.id; });
  const twin = ids.find(function (id, i) { return ids.indexOf(id) !== i; });
  assert(twin === undefined, 'rows of the "' + TAB + '" tab share the id '
         + twin + ': delete all but one in the sheet');
  return guesses;
}

// Sheets reads a string handed to setValues the way it reads typing:
// "=1+1" would run as a formula and "007" would become the number 7.
// A leading apostrophe is its "this is text" escape, consumed on the
// way in, so every string is sent behind one. Numbers go as they are.
function literal(v) {
  return typeof v === 'string' ? "'" + v : v;
}

// Record a guess and reply with every guess. FIRST WRITE WINS: a guess
// arriving under an id that already has one changes nothing, and the
// reply lists the one on record. So a retried save is harmless, and a
// second tab of the same browser can't overwrite the first tab's
// guess. Call only inside withLock.
function record(guess) {
  const sh = tab();
  const guesses = load(sh);
  if (!guesses.some(function (g) { return g.id === guess.id; })) {
    const row = guesses.length + 2;
    assert(row <= sh.getMaxRows(), 'the "' + TAB + '" tab is full ('
           + sh.getMaxRows() + ' rows): add rows at the bottom of the'
           + ' sheet');
    const sent = HEAD.map(function (h) { return guess[h]; });
    const cells = sh.getRange(row, 1, 1, HEAD.length);
    cells.setValues([sent.map(literal)]);
    const stored = cells.getValues()[0];
    assert(JSON.stringify(stored) === JSON.stringify(sent),
           'Sheets stored row ' + row + ' of the "' + TAB + '" tab as '
           + JSON.stringify(stored) + ' instead of '
           + JSON.stringify(sent) + ': fix it in the sheet');
    guesses.push(guess);
  }
  return { guesses: guesses };
}

// Run once from the Apps Script editor (function dropdown -> setup ->
// Run). The first run asks for permission to edit this spreadsheet;
// that grant is what lets the web app write on visitors' behalf.
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  assert(ss.getSheetByName(TAB) === null, 'this spreadsheet already has'
         + ' a "' + TAB + '" tab: rename or delete it before running'
         + ' setup()');
  const sh = ss.insertSheet(TAB);
  sh.insertRowsAfter(sh.getMaxRows(), ROWS - sh.getMaxRows());
  sh.getRange(1, 1, 1, HEAD.length).setValues([HEAD])
    .setFontWeight('bold');
  sh.setFrozenRows(1);
}
