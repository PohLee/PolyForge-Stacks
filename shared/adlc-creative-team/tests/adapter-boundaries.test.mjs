import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { buildBrandContextSnapshot, resolveBrandQuestion, validateStaticImage } from '../index.mjs';

test('brand decision references cannot collide across id and version', () => {
  const snapshot = buildBrandContextSnapshot({ projectId: 'project', decisionRefs: [{ id: 'a@b', version: 'c' }],
    facts: [{ projectId: 'project', field: 'name', value: 'X', status: 'approved',
      sourceRef: { id: 'source', version: '1' }, decisionRef: { id: 'a', version: 'b@c' } }] });
  assert.equal(resolveBrandQuestion(snapshot, 'name').disposition, 'needs-source');
});

// node:zlib has no crc32 on every supported Node version.
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]), size = Buffer.alloc(4), check = Buffer.alloc(4);
  size.writeUInt32BE(data.length); check.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, check]);
}

test('static image validation rejects animated PNG and WebP files', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'static-image-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const header = Buffer.alloc(13); header.writeUInt32BE(1, 0); header.writeUInt32BE(1, 4); header[8] = 8; header[9] = 6;
  const png = path.join(dir, 'animated.png');
  await writeFile(png, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('acTL', Buffer.alloc(8)), chunk('IDAT', deflateSync(Buffer.alloc(5))), chunk('IEND', Buffer.alloc(0))]));
  await assert.rejects(validateStaticImage(png), /animated PNG/);
  const webp = Buffer.alloc(30);
  webp.write('RIFF', 0); webp.writeUInt32LE(22, 4); webp.write('WEBP', 8); webp.write('VP8X', 12);
  webp.writeUInt32LE(10, 16); webp[20] = 0x02;
  const file = path.join(dir, 'animated.webp');
  await writeFile(file, webp);
  await assert.rejects(validateStaticImage(file, { decodeImage: async () => ({ width: 1, height: 1 }) }), /animated WebP/);
});
