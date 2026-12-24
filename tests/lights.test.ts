import assert from 'node:assert/strict';
import test from 'node:test';
import { Caret } from '../src/caret.ts';
import { PieceText, type Box } from '../src/engines/text.ts';
import { painted, placeIn, replace, trimmed, wordAt, type Light } from '../src/lights.ts';
import { turnBox } from '../src/turned.ts';

const light = (change: Partial<Light> = {}): Light => ({ id: 1, page: 0, from: 3, to: 5, quote: '계약', color: '#ffe14d', memo: '', ...change });

/** 글자마다 폭 10, 줄 높이 12. 둘째 줄은 짧다. */
const piece = (text: string, x: number, y: number, starts = false) => ({ text, x, y, w: text.length * 10, h: 12, edges: Array.from({ length: text.length + 1 }, (_, i) => i * 10), starts });
const page = new PieceText([piece('가나다라마바사아', 100, 100), piece('자차', 100, 120), piece('카타파하', 100, 140, true)]);

test('가리킨 곳의 글자를 찾는다', () => {
  const caret = new Caret({ text: page.text, boxes: (from, to) => page.boxes(from, to) });
  assert.equal(caret.near(102, 105), 0);
  assert.equal(caret.near(108, 105), 1);
  // 짧은 줄의 오른쪽 빈 곳은 윗줄이 아니라 그 줄의 끝이다.
  assert.equal(caret.near(170, 126), 10);
  assert.equal(caret.near(500, 145), page.text.length);
  assert.equal(caret.near(0, 0), 0);
  assert.equal(caret.over(105, 105), true);
  assert.equal(caret.over(170, 126), false);
  assert.equal(new Caret({ text: '', boxes: () => [] }).near(1, 1), undefined);
});

test('돌린 페이지에서도 같은 글자를 찾는다', () => {
  const size = { width: 400, height: 300 };
  for (const turns of [1, 2, 3]) {
    const caret = new Caret({ text: page.text, boxes: (from, to) => page.boxes(from, to).map((box) => turnBox(box, size, turns)) });
    const spot = (x: number, y: number): Box => turnBox({ x, y, w: 0, h: 0 }, size, turns);
    for (const [x, y, at] of [[102, 105, 0], [108, 105, 1], [170, 126, 10], [380, 145, page.text.length]]) {
      const { x: across, y: down } = spot(x, y);
      assert.equal(caret.near(across, down), at, `${turns}번 돌림 ${x},${y}`);
    }
  }
});

test('낱말과 빈칸을 가려 고른다', () => {
  assert.deepEqual(wordAt('제3조 (계약의 해지)', 6), [5, 8]);
  assert.deepEqual(wordAt('제3조 (계약의 해지)', 3), [0, 3]);
  assert.deepEqual(trimmed({ page: 0, from: 0, to: 6 }, ' 계약\n  '), { page: 0, from: 1, to: 3 });
  assert.equal(trimmed({ page: 0, from: 0, to: 2 }, ' \n'), undefined);
});

test('문서가 바뀌면 칠한 글을 다시 찾고, 못 찾거나 헷갈리면 자리를 비운다', () => {
  assert.deepEqual(placeIn('이 계약과 그 계약', light({ from: 6 })), [8, 10]);
  assert.equal(placeIn('없음', light()), undefined);
  assert.deepEqual(replace([light()], ['앞에 넣은 계약']).map(({ page, from }) => [page, from]), [[0, 6]]);
  assert.deepEqual(replace([light()], ['표지', '이 계약']).map(({ page, from }) => [page, from]), [[1, 2]]);
  assert.equal(replace([light()], ['표지', '계약', '계약'])[0].page, null);
  assert.equal(replace([light({ quote: '' })], ['계약'])[0].page, null);
});

test('다시 칠하면 새 색이 이기고, 메모는 지우지 않는다', () => {
  const before = [light(), light({ id: 2, from: 10, to: 12 }), light({ id: 3, memo: '확인' })];
  assert.deepEqual(painted(before, light({ id: 4, from: 2, to: 6 })).map(({ id }) => id), [2, 3, 4]);
});
