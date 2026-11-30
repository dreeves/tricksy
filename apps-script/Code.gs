// Tricksy API: a Google Apps Script web app bound to the spreadsheet
// that holds everyone's guesses. GET lists the guesses; POST records
// one and replies with the list. The page (index.html) is its only
// client.
//
// Vocabulary. A GUESS is one visitor's verdict on the two poems. Its
// fields are the sheet's columns and the API's field names, most of
// them tauction's words:
//   dvid  device id: a uuid the visitor's browser mints once and keeps
//   snym  the name the visitor typed, shown to everyone who guesses
//   apai  A's probability of being AI: the visitor's chance, in whole
//         percent, that poem A is AI-generated
//   bpai  B's probability of being AI, likewise
//   tini  time-initial: when the server recorded the guess
//   dvtz  device time zone: the IANA name the visitor's browser
//         reports, such as America/Los_Angeles (dreev's word, for the
//         one location clue the page collects)
//   hush  the email the visitor gave, if any, hushed: encrypted in
//         their browser with dreev's public key (HUSHKEY in
//         index.html), so that only dreev's private key can read it.
//         An empty field is encrypted too, so nobody else can tell who
//         gave an email. (`node unhush.js <key file>` decrypts them.)
// apai and bpai run from 0 to 100 and are never 50 (the page makes
// everyone lean).
//
// Deploying: `npm run deploy` from the repo (clasp). The /exec URL
// never changes.

const TAB = 'guesses';
// The header row IS the schema: every row is read by position.
const HEAD = ['dvid', 'snym', 'apai', 'bpai', 'tini', 'dvtz', 'hush'];
// How deep a newborn tab's grid is made. A guess needs a grid row to
// land in, so this is how many rows the tab can hold before record()
// refuses.
const ROWS = 10000;
const SNYM_MAX = 40;
// What crypto.randomUUID() mints: a lowercase version-4 uuid
const DVID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// What Date.prototype.toISOString() returns
const TINI_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
// The shape of an IANA time zone name, as browsers report them: UTC,
// Europe/Vienna, America/Argentina/Buenos_Aires, Etc/GMT+5,
// America/Port-au-Prince. (The shape, not the list: a name the list
// doesn't hold still passes.)
const DVTZ_RE = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/;
const DVTZ_MAX = 64;
// The shape of a hush: what RSA-OAEP makes under a 3072-bit key, 384
// bytes, in base64, which is exactly 512 characters with no padding.
// (The shape, not the sense: only dreev's private key can tell a real
// hush from noise.)
const HUSH_RE = /^[A-Za-z0-9+\/]{512}$/;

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
           && Object.keys(req).sort().join()
              === 'apai,bpai,dvid,dvtz,hush,snym',
           'the request is not a JSON object with exactly the fields'
           + ' dvid, snym, apai, bpai, dvtz, hush: '
           + JSON.stringify(req).slice(0, 80));
    const guess = { dvid: req.dvid, snym: req.snym, apai: req.apai,
                    bpai: req.bpai, tini: new Date().toISOString(),
                    dvtz: req.dvtz, hush: req.hush };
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
// and two executions interleaving there could both record under one dvid
// or both aim at the same row.
function withLock(work) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try { return work(); } finally { lock.releaseLock(); }
}

// Throws unless g is a guess. whose names the suspect in the message:
// "the request", or a row of the tab.
function checkGuess(g, whose) {
  assert(typeof g.dvid === 'string' && DVID_RE.test(g.dvid),
         whose + ': dvid is not a lowercase version-4 uuid');
  assert(typeof g.snym === 'string' && g.snym.length <= SNYM_MAX
         && /\S/.test(g.snym),
         whose + ': snym is not a string of 1 to ' + SNYM_MAX
         + ' characters, at least one of them not a space');
  ['apai', 'bpai'].forEach(function (f) {
    assert(Number.isInteger(g[f]) && g[f] >= 0 && g[f] <= 100
           && g[f] !== 50,
           whose + ': ' + f + ' is not a whole number from 0 to 100'
           + ' other than 50');
  });
  assert(typeof g.tini === 'string' && TINI_RE.test(g.tini),
         whose + ': tini is not an ISO timestamp');
  assert(typeof g.dvtz === 'string' && g.dvtz.length <= DVTZ_MAX
         && DVTZ_RE.test(g.dvtz),
         whose + ': dvtz is not a time zone name of at most ' + DVTZ_MAX
         + ' characters');
  assert(typeof g.hush === 'string' && HUSH_RE.test(g.hush),
         whose + ': hush is not 512 characters of base64 (an email'
         + ' encrypted for dreev)');
}

// The guesses tab, built by whichever request first finds it missing:
// the header row (bold, frozen) on a grid ROWS deep. So a schema
// migration is one act in the Sheet, deleting the tab (or renaming it,
// to keep it for posterity), and the next request starts a fresh one.
// The same goes for a tab deleted by accident: nothing here can tell
// the two apart.
function tab() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(TAB);
  if (sh === null) {
    sh = ss.insertSheet(TAB);
    sh.insertRowsAfter(sh.getMaxRows(), ROWS - sh.getMaxRows());
    sh.getRange(1, 1, 1, HEAD.length).setValues([HEAD])
      .setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

// Every guess in the tab, in arrival order. Only the schema's columns
// are read, so columns added to the right (notes, formulas) are
// invisible here, and rows that are blank in the schema's columns
// below the last guess are not guesses. Anything else that isn't a
// guess (a blank row between guesses, a hand-typed word where a chance
// goes, two rows under one dvid) is refused by name, never skipped.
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
  const dvids = guesses.map(function (g) { return g.dvid; });
  const twin = dvids.find(function (d, i) { return dvids.indexOf(d) !== i; });
  assert(twin === undefined, 'rows of the "' + TAB + '" tab share the dvid '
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
// arriving under a dvid that already has one changes nothing, and the
// reply lists the one on record. So a retried save is harmless, and a
// second tab of the same browser can't overwrite the first tab's
// guess. Call only inside withLock.
function record(guess) {
  const sh = tab();
  const guesses = load(sh);
  if (!guesses.some(function (g) { return g.dvid === guess.dvid; })) {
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
