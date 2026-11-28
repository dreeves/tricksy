// CHROME: the path of the Chrome (or Chromium) on this machine, which
// the page quals and pics.js drive headless. Requiring this file fails
// when there is none.
'use strict';
const assert = require('assert');
const fs = require('fs');

const SPOTS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
];
const CHROME = SPOTS.find((p) => fs.existsSync(p));
assert(CHROME !== undefined,
       'no Chrome or Chromium at any of: ' + SPOTS.join(', '));

module.exports = CHROME;
