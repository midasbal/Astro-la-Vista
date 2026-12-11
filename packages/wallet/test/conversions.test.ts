import assert from 'node:assert/strict';
import { test } from 'node:test';
import { derToCompactLowS, spkiToRawKey, toBase64Url, toHex } from '../src/conversions.ts';

const bytes = (hex: string): Uint8Array => Uint8Array.from(Buffer.from(hex, 'hex'));

const SPKI = '3059301306072a8648ce3d020106082a8648ce3d03010703420004be10f02bbe7a1017c10eb6507fdbcd4038734cf1ca8ca45f2d9f45af8b01dade3684bfc935852d76d56a1d6cf74f27f1dd1b12eaaade6304b02445ed000d9ed3';
const RAW = '04be10f02bbe7a1017c10eb6507fdbcd4038734cf1ca8ca45f2d9f45af8b01dade3684bfc935852d76d56a1d6cf74f27f1dd1b12eaaade6304b02445ed000d9ed3';

test('spki to raw key: a real P-256 key', () => {
  assert.equal(toHex(spkiToRawKey(bytes(SPKI))), RAW);
});

test('spki to raw key: refuses a wrong length, a wrong header and a compressed point', () => {
  assert.throws(() => spkiToRawKey(bytes(SPKI.slice(0, -2))));
  assert.throws(() => spkiToRawKey(bytes('00' + SPKI.slice(2))));
  assert.throws(() => spkiToRawKey(bytes(SPKI.replace('0004be', '0003be'))));
});

// A signature a real key made, whose s is in the high half of the order.
const HIGH_S_DER = '3046022100aefe7fa6d87c31d16a6f84bc4761fa6fc08d6a407ff438f79a1747b0129008ba022100c998100a82e20259bd1257bcd0d887d17faf556ed6e235118ff3ca9e5f604fba';

test('der to compact: a high s is replaced by n minus s, r is kept', () => {
  const out = toHex(derToCompactLowS(bytes(HIGH_S_DER)));
  assert.equal(out.slice(0, 64), 'aefe7fa6d87c31d16a6f84bc4761fa6fc08d6a407ff438f79a1747b0129008ba');
  assert.equal(out.slice(64), '3667eff47d1dfda742eda8432f27782e3d37a53ed035697363c600249d02d597');
});

test('der to compact: a low s is kept, and short integers are padded to 32 bytes', () => {
  const out = toHex(derToCompactLowS(bytes('3006020101020102')));
  assert.equal(out, '00'.repeat(31) + '01' + '00'.repeat(31) + '02');
});

test('der to compact: the result is always 64 bytes with s in the low half', () => {
  const half = 0x7fffffff800000007fffffffffffffffde737d56d38bcf4279dce5617e3192a8n;
  const out = derToCompactLowS(bytes(HIGH_S_DER));
  assert.equal(out.length, 64);
  assert.ok(BigInt('0x' + toHex(out.slice(32))) <= half);
});

test('der to compact: refuses malformed input', () => {
  assert.throws(() => derToCompactLowS(bytes('3006020101020102ff')));
  assert.throws(() => derToCompactLowS(bytes('3005020101020')));
  assert.throws(() => derToCompactLowS(bytes('3006030101020102')));
  assert.throws(() => derToCompactLowS(bytes('3006020100020102')), 'r of zero');
  assert.throws(() => derToCompactLowS(bytes('3006020101020100')), 's of zero');
  assert.throws(() => derToCompactLowS(new Uint8Array()));
  assert.throws(() => derToCompactLowS(bytes('3006028001020102')), 'negative r');
  assert.throws(() => derToCompactLowS(bytes('300702020001020102')), 'padded r');
});

test('base64url: no padding, url alphabet', () => {
  assert.equal(toBase64Url(bytes('fbff')), '-_8');
  assert.equal(toBase64Url(bytes('00')), 'AA');
  assert.equal(toBase64Url(new Uint8Array()), '');
});
