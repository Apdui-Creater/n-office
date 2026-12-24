import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Box } from '../src/engines/text.ts';
import type { Engine } from '../src/engines/types.ts';
import { turnBox, TurnedEngine } from '../src/turned.ts';

const PAGE = { width: 200, height: 300 };
const WORD: Box = { x: 10, y: 20, w: 50, h: 12 };

function engine(count: number) {
  const pages = Array.from({ length: count }, () => ({ ...PAGE }));
  const made: Engine = {
    pages,
    complete: false,
    limits: [],
    render: async () => () => {},
    text: async () => ({ text: '글', boxes: () => [WORD] }),
    outline: async () => [],
    close: () => {},
  };
  return { made, more: () => (pages.push({ ...PAGE }), made.onProgress!()) };
}

test('돌린 자리는 페이지 안에 있고, 네 번 돌리면 제자리다', () => {
  assert.deepEqual(turnBox(WORD, PAGE, 1), { x: 268, y: 10, w: 12, h: 50 });
  assert.deepEqual(turnBox(WORD, PAGE, 2), { x: 140, y: 268, w: 50, h: 12 });
  assert.deepEqual(turnBox(WORD, PAGE, 3), { x: 20, y: 140, w: 12, h: 50 });
  const again = turnBox(turnBox(WORD, PAGE, 1), { width: 300, height: 200 }, 3);
  assert.deepEqual(again, WORD);
});

test('고른 페이지만 돌리고, 전체를 돌리면 나중에 정해진 페이지도 돌아간다', () => {
  const { made, more } = engine(3);
  const turned = new TurnedEngine(made);
  assert.equal(turned.changed, false);
  turned.turn(1, [1]);
  assert.deepEqual(turned.pages.map(({ width }) => width), [200, 300, 200]);
  more();
  assert.equal(turned.pages[3].width, 200);
  turned.turn(-1);
  assert.deepEqual(turned.pages.map(({ width }) => width), [300, 200, 300, 300]);
  more();
  assert.equal(turned.pages[4].width, 300);
  assert.deepEqual(turned.turns, { pages: [3, 0, 3, 3], rest: 3 });
  turned.reset();
  assert.equal(turned.changed, false);
  assert.equal(turned.pages.length, 5);
});

test('이미 읽은 글도 지금 방향에 맞는 자리를 알려 준다', async () => {
  const turned = new TurnedEngine(engine(1).made);
  const text = await turned.text(0);
  assert.deepEqual(text.boxes(0, 1), [WORD]);
  turned.turn(2);
  assert.deepEqual(text.boxes(0, 1), [turnBox(WORD, PAGE, 2)]);
});

test('청중 화면이 같은 모양으로 연다', () => {
  const mine = new TurnedEngine(engine(2).made);
  mine.turn(1, [0]);
  assert.deepEqual(new TurnedEngine(engine(2).made, mine.turns).pages, mine.pages);
});
