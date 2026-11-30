// hushkey.js: makes the key pair that hushes (encrypts) the emails
// visitors give. See hush in index.html.
//
// Run: node hushkey.js <private key file>
//
// The private key goes to the file named, which must not exist yet,
// readable by its owner alone. It is the one thing that can read the
// emails, so keep it out of this repo, and keep a copy: losing it loses
// them. The public key is printed, as the base64 of its SPKI form,
// which is what index.html's HUSHKEY holds.
//
// The scheme is RSA-OAEP with SHA-256 under a 3072-bit key. A hush is
// then 384 bytes, which is 512 characters of base64 (the shape Code.gs
// checks), and holds up to 384 - 2*32 - 2 = 318 bytes of email, more
// than the longest address there can be (254).
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');

const args = process.argv.slice(2);
assert(args.length === 1, 'usage: node hushkey.js <private key file>');
const { publicKey, privateKey } =
  crypto.generateKeyPairSync('rsa', { modulusLength: 3072 });
// (wx: never overwrite a key file, which may already be the only way
// to read some emails)
fs.writeFileSync(args[0], privateKey.export({ type: 'pkcs8', format: 'pem' }),
                 { flag: 'wx', mode: 0o600 });
console.log(publicKey.export({ type: 'spki', format: 'der' })
  .toString('base64'));
