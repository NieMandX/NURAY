import test from 'node:test';
import assert from 'node:assert/strict';
import {wordPatch} from '../prototype/tiles/geometry-update.js';

test('word patches use little-endian bytes and preserve all other words', () => {
  const apply = wordPatch(Uint32Array.of(0, 0x89abcdef, 2, 0x01020304), 12);
  const bytes = new Uint8Array(12).fill(0x55);
  apply(bytes, 0);
  assert.deepEqual([...bytes], [
    0xef, 0xcd, 0xab, 0x89, 0x55, 0x55, 0x55, 0x55, 4, 3, 2, 1,
  ]);
});

test('unaligned chunks and single-byte reads work in any order, including repeated reads', () => {
  const apply = wordPatch(Uint32Array.of(1, 0x44332211, 2, 0x88776655, 4, 0xff00ccaa), 20);
  const expected = [
    9, 9, 9, 9, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88,
    9, 9, 9, 9, 0xaa, 0xcc, 0, 0xff,
  ];
  for (const [offset, length] of [[17, 3], [6, 5], [12, 4], [3, 4], [6, 5], [0, 20]]) {
    const storage = new Uint8Array(length + 4).fill(9);
    const view = storage.subarray(1, 1 + length);
    apply(view, offset);
    assert.deepEqual([...storage], [9, ...expected.slice(offset, offset + length), 9, 9, 9]);
  }
  for (let offset = expected.length - 1; offset >= 0; offset--) {
    const byte = Uint8Array.of(9);
    apply(byte, offset);
    assert.equal(byte[0], expected[offset], 'absolute byte ' + offset);
  }
});

test('empty patches leave the input untouched', () => {
  const apply = wordPatch(new Uint32Array(), 8);
  const bytes = Uint8Array.of(1, 2, 3);
  apply(bytes, 3);
  assert.deepEqual([...bytes], [1, 2, 3]);
});

test('malformed, unordered, duplicate and out-of-bounds word updates are rejected', () => {
  for (const words of [[1], [0, 1, 2], [1, 2, 0, 3], [1, 2, 1, 3], [2, 1], [0xffffffff, 7]]) {
    assert.throws(() => wordPatch(Uint32Array.from(words), 8), JSON.stringify(words));
  }
  assert.throws(() => wordPatch(Uint32Array.of(1, 7), 7));
});
