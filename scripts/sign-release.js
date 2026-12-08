import {createHash} from 'node:crypto';
import {appendFile, readFile, writeFile} from 'node:fs/promises';
import {signCrx} from './crx.js';
import {verifyPackage} from './verify-release.js';
import {chromeVersion} from './release-version.js';

const release = process.env.RELEASE_NAME;
chromeVersion(release);
const base = `gh-quickapprove-${release}`;
const zip = await readFile(`dist/release/${base}.zip`);
const sums = 'dist/release/SHA256SUMS';
verifyPackage(zip, await readFile(sums, 'utf8'), release);
const signed = signCrx(
  zip,
  process.env.CRX_SIGNING_PRIVATE_KEY,
  await readFile(new URL('./crx-public.pem', import.meta.url)),
);
await writeFile(`dist/release/${base}.crx`, signed);
await appendFile(sums, `${createHash('sha256').update(signed).digest('hex')}  ${base}.crx\n`);
console.log(`Signed and verified ${base}.crx against the configured public key.`);
