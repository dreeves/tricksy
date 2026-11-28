// Quals for the pictures the page's <head> points at: the link preview
// and the two bitmaps cut from favicon.svg.
//
// Replicata: change the slider's look (or favicon.svg) and forget to
//   run `npm run pics`.
// Expectata: this fails. The committed pictures are, byte for byte,
//   what pics.js draws from the page and the favicon as they are now.
// A failure prints the resultata: which pictures differ.
//
// It draws them afresh into quals/screenshots/pics/ (gitignored) and
// compares. A fresh drawing is not always the same drawing: about one
// in forty came out with slightly different text edges (3 of some
// 110, measured 2026-11-28; the cause was not found), while a stale
// picture differs every time. So it draws up to three times, and one
// drawing that matches is enough.
//
// Unlike the other quals it needs the network, for the page's fonts.
// A newer Chrome or a changed font can also fail it: either way the
// cure is `npm run pics`, a look at the new pictures, and a commit.
//
// Run: node quals/pics-quals.js   (needs Chrome and the network)
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const REPO = path.join(__dirname, '..');
const FRESH = path.join(__dirname, 'screenshots', 'pics');
const PICS = ['preview.png', 'apple-touch-icon.png', 'favicon.ico'];
const TRIES = 3;

fs.mkdirSync(FRESH, { recursive: true });
// the pictures that a fresh drawing does not reproduce
const stale = () => {
  execFileSync(process.execPath, [path.join(REPO, 'pics.js'), FRESH],
               { stdio: ['ignore', 'ignore', 'inherit'] });
  return PICS.filter((name) => !fs.readFileSync(path.join(FRESH, name))
    .equals(fs.readFileSync(path.join(REPO, name))));
};
let differ = stale();
for (let i = 1; i < TRIES && differ.length > 0; i++) differ = stale();
if (differ.length > 0) {
  console.error('FAIL: the committed pictures are what pics.js draws now\n'
    + '  expected: no picture to differ from a fresh drawing\n'
    + '  got:      ' + differ.join(', ') + ' differing, ' + TRIES
    + ' drawings in a row (the last is in '
    + path.relative(REPO, FRESH) + ')\n'
    + '  Run `npm run pics`, look at the result, and commit it.');
  process.exit(1);
}
console.log('pics-quals: ' + PICS.length + ' checks passed');
