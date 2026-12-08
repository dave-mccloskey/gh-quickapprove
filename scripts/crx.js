import {createHash, createPrivateKey, createPublicKey, createVerify} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import crx from 'crx3-utils';
import schema from 'crx3-utils/crx3_pb.js';
import Pbf from 'pbf';

export function signCrx(zip, privatePem, publicPem) {
  // macOS security(1) hex-encodes multiline Keychain values on export.
  const text = privatePem.toString().trim();
  const privateKey = createPrivateKey(
    /^(?:[a-f0-9]{2})+$/i.test(text) ? Buffer.from(text, 'hex') : text,
  );
  if (
    privateKey.asymmetricKeyType !== 'rsa' ||
    privateKey.asymmetricKeyDetails.modulusLength < 2048
  )
    throw new Error('CRX signing requires an RSA key of at least 2048 bits.');
  const der = createPublicKey(privateKey).export({format: 'der', type: 'spki'});
  const signed = new crx.Maker({public_der: der, private: privateKey}, zip).creat();
  verifyCrx(signed, zip, publicPem);
  return signed;
}

export function verifyCrx(bytes, zip, publicPem) {
  if (bytes.length < 12 || bytes.toString('ascii', 0, 4) !== 'Cr24' || bytes.readUInt32LE(4) !== 3)
    throw new Error('Invalid CRX3 preamble.');
  const offset = 12 + bytes.readUInt32LE(8);
  if (offset >= bytes.length || !bytes.subarray(offset).equals(zip))
    throw new Error('CRX payload differs from the release ZIP.');
  const header = schema.CrxFileHeader.read(new Pbf(bytes.subarray(12, offset)));
  const key = createPublicKey(publicPem);
  const der = key.export({format: 'der', type: 'spki'});
  const proof = header.sha256_with_rsa.find((p) => der.equals(p.public_key));
  if (!proof) throw new Error('CRX is missing the expected signing key.');
  const data = header.signed_header_data;
  const id = schema.SignedData.read(new Pbf(data)).crx_id;
  if (!createHash('sha256').update(der).digest().subarray(0, 16).equals(id))
    throw new Error('CRX signing key ID mismatch.');
  // CRX3 signs the original serialized header bytes, including its little-endian length.
  const length = Buffer.alloc(4);
  length.writeUInt32LE(data.length);
  const signature = createVerify('SHA256')
    .update('CRX3 SignedData\0')
    .update(length)
    .update(data)
    .update(zip);
  if (!signature.verify(key, proof.signature)) throw new Error('Invalid CRX signature.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [crxPath, zipPath, publicPath] = process.argv.slice(2);
  verifyCrx(readFileSync(crxPath), readFileSync(zipPath), readFileSync(publicPath));
  console.log('Verified CRX3 signature, signing key ID, and exact ZIP payload.');
}
