import assert from 'node:assert/strict';
import { test } from 'node:test';
import { when } from '../src/when.ts';

test('오늘과 어제는 시각까지, 그 앞은 날짜만 적는다', () => {
  const now = new Date(2026, 0, 1, 9, 30);
  const at = (...parts: [number, number, number, number, number]) => when(new Date(...parts).getTime(), now);
  assert.equal(at(2026, 0, 1, 0, 5), '오늘 00:05');
  assert.equal(at(2025, 11, 31, 23, 59), '어제 23:59');
  assert.equal(at(2025, 11, 30, 23, 59), '2025-12-30');
  assert.equal(when(null, now), '');
});
