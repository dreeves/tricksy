// Ship apps-script/Code.gs to the live web app: run the quals, clasp
// push, then redeploy the SAME deployment, so the /exec URL the page
// calls never changes. (The page itself ships by git push alone.)
//
// Run: npm run deploy
'use strict';
const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// The page's API constant is the deployment id's one home
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const m = html.match(
  /const API="(https:\/\/script\.google\.com\/macros\/s\/([\w-]+)\/exec)"/);
assert(m !== null, 'index.html declares const API='
  + '"https://script.google.com/macros/s/<deployment id>/exec"');
const [, API, DEPLOYMENT] = m;

const run = (cmd, args) =>
  execFileSync(cmd, args, { cwd: __dirname, stdio: 'inherit' });
run('npm', ['run', 'quals']);
run('npx', ['clasp', 'push', '--force']);
run('npx', ['clasp', 'deploy', '-i', DEPLOYMENT, '-d', 'tricksy API']);

// Live smoke: the deployed API lists the guesses
(async () => {
  const r = await fetch(API);
  const kind = r.headers.get('content-type') || '(no content type)';
  const body = await r.text();
  assert(r.ok && kind.includes('json'), 'live API HTTP ' + r.status + ' '
    + kind.split(';')[0] + ': ' + JSON.stringify(body.slice(0, 200)));
  const res = JSON.parse(body);
  assert(Array.isArray(res.guesses), 'live API did not list guesses: '
    + JSON.stringify(body.slice(0, 200)));
  console.log('live: ' + res.guesses.length + ' guesses listed by ' + API);
})();
