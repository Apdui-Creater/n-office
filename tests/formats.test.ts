import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { FORMATS } from '../src/formats.ts';

const listed = (file: string): string[] => {
  const [, list] = /const EXTENSIONS: &\[&str\] = &\[([^\]]+)\]/.exec(readFileSync(`src-tauri/src/${file}`, 'utf8'))!;
  return [...list.matchAll(/"(\w+)"/g)].map(([, extension]) => extension);
};

test('안내하는 확장자와 실제로 여는 확장자가 같다', () => {
  assert.deepEqual(FORMATS.flatMap(({ extensions }) => extensions).sort(), [...listed('main.rs'), ...listed('images.rs')].sort());
});
