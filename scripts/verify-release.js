import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {unzipSync, strFromU8} from 'fflate';
import {verifyCrx} from './crx.js';
import {chromeVersion} from './release-version.js';

export function verifyPackage(bytes, checksums, release) {
  const version = chromeVersion(release);
  const filename = `gh-quickapprove-${release}.zip`;
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (!checksums.split('\n').includes(`${digest}  ${filename}`))
    throw new Error('Release ZIP checksum mismatch.');
  const files = unzipSync(bytes);
  if (!files['manifest.json']) throw new Error('Release ZIP has no root manifest.');
  const manifest = JSON.parse(strFromU8(files['manifest.json']));
  if (manifest.version !== version || manifest.version_name !== release)
    throw new Error('Release ZIP version mismatch.');
  return version;
}

export async function readSignedPackage(release) {
  chromeVersion(release);
  const base = `gh-quickapprove-${release}`;
  const [zip, bytes, checksums, publicKey] = await Promise.all([
    readFile(`dist/submission/${base}.zip`),
    readFile(`dist/submission/${base}.crx`),
    readFile('dist/submission/SHA256SUMS', 'utf8'),
    readFile(new URL('./crx-public.pem', import.meta.url)),
  ]);
  const version = verifyPackage(zip, checksums, release);
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (!checksums.split('\n').includes(`${digest}  ${base}.crx`))
    throw new Error('Release CRX checksum mismatch.');
  verifyCrx(bytes, zip, publicKey);
  return {version, bytes};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await readSignedPackage(process.env.RELEASE_NAME);
  console.log(`Verified signed release ${process.env.RELEASE_NAME}.`);
}
