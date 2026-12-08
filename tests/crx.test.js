import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {test} from 'node:test';
import {zipSync} from 'fflate';
import {signCrx, verifyCrx} from '../scripts/crx.js';

function keys() {
  return generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: {format: 'pem', type: 'spki'},
    privateKeyEncoding: {format: 'pem', type: 'pkcs8'},
  });
}
test('CRX verification checks the pinned key, signature and exact release ZIP', () => {
  const {publicKey, privateKey} = keys();
  const zip = Buffer.from(zipSync({'manifest.json': Buffer.from('{}')}));
  const signed = signCrx(zip, privateKey, publicKey);
  verifyCrx(signed, zip, publicKey);
  const keychainExport = Buffer.from(privateKey).toString('hex') + '\n';
  assert.deepEqual(signCrx(zip, keychainExport, publicKey), signed);
  assert.throws(() => verifyCrx(signed, zip, keys().publicKey), /expected signing key/);
  const tampered = Buffer.from(signed);
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => verifyCrx(tampered, zip, publicKey), /differs/);
  assert.throws(
    () => verifyCrx(tampered, tampered.subarray(tampered.length - zip.length), publicKey),
    /signature/,
  );
});
