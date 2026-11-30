// unhush.js: reads the emails visitors gave out of their hushes (see
// hush in index.html), with dreev's private key: the file hushkey.js
// wrote. The guesses come from the live API.
//
// Run: node unhush.js <private key file>
//
// Prints one line per guess, in the order they arrived: the name and
// the email, as JSON. The email is empty when the visitor gave none.
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// unhush(hush, key): the email in a hush, read with the private key
// (its PEM text), without the newline that the page puts after it (see
// hush in index.html; hushes made before the page did that have none).
// Throws unless the key is the one the hush was made for.
function unhush(hush, key) {
  return crypto.privateDecrypt({
    key, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256',
  }, Buffer.from(hush, 'base64')).toString('utf8').replace(/\n$/, '');
}
module.exports = { unhush };

if (require.main === module) {
  const args = process.argv.slice(2);
  assert(args.length === 1, 'usage: node unhush.js <private key file>');
  const key = fs.readFileSync(args[0]);
  const api = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8')
    .match(/const API="([^"]+)"/);
  assert(api !== null, 'index.html declares no API');
  fetch(api[1]).then((r) => r.json()).then((res) => {
    assert(res.error === undefined, 'the API refused: ' + res.error);
    res.guesses.forEach((g) => {
      let email;
      try {
        email = unhush(g.hush, key);
      } catch (err) {
        throw new Error('the hush of guess ' + g.dvid + ' ('
                        + JSON.stringify(g.snym) + '): ' + err.message);
      }
      console.log(JSON.stringify([g.snym, email]));
    });
  });
}
