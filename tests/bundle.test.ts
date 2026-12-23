import { fakeEngine } from './tauri.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JoinedEngine } from '../src/bundle/joined.ts';
import { Deck } from '../src/deck.ts';

const SCREEN = { width: 1920, height: 1080 };

function joined() {
  const first = Object.assign(fakeEngine(['제1조(목적) 가', '제2조(정의) 나', '다']), { limits: [{ text: '글꼴', pages: [1] }, { text: '전체' }] });
  const second = Object.assign(fakeEngine(['a', 'b', 'c', 'd']), {
    pages: Array.from({ length: 4 }, () => ({ width: 1588, height: 800 })),
    hidden: new Set([2]),
    outline: async () => [{ title: '시작', level: 0, page: 1 }],
    text: async () => ({ text: 'a', boxes: () => [{ x: 100, y: 200, w: 10, h: 20 }] }),
  });
  return new JoinedEngine([
    { name: '규정.hwp', engine: first, start: 1 },
    { name: '발표.pptx', engine: second, start: 0 },
    { name: '사진.jpg', engine: fakeEngine(['']), start: 9 },
  ]);
}

test('이어 놓은 페이지를 파일과 그 안의 페이지로 가른다', () => {
  const engine = joined();
  assert.equal(engine.pages.length, 8);
  assert.deepEqual([0, 2, 3, 6, 7].map((page) => engine.placeOf(page)), ['규정.hwp 1페이지', '규정.hwp 3페이지', '발표.pptx 1페이지', '발표.pptx 4페이지', '사진.jpg']);
  assert.deepEqual(engine.limits.map(({ text, pages }) => [text, pages]), [['규정.hwp: 글꼴', [1]], ['규정.hwp: 전체', undefined]]);
});

test('파일마다 너비를 맞추고 글의 자리도 함께 줄인다', async () => {
  const engine = joined();
  assert.deepEqual(engine.pages[3], { width: 794, height: 400 });
  assert.deepEqual((await engine.text(4)).boxes(0, 1), [{ x: 50, y: 100, w: 5, h: 10 }]);
});

test('파일 이름 아래에 목차를 둔다', async () => {
  const engine = joined();
  for (let page = 0; page < engine.pages.length; page++) await engine.text(page);
  assert.deepEqual(
    (await engine.outline()).map(({ title, level, page }) => [title, level, page]),
    [['규정.hwp', 0, 0], ['제1조(목적)', 1, 0], ['제2조(정의)', 1, 1], ['발표.pptx', 0, 3], ['시작', 1, 4], ['사진.jpg', 0, 7]],
  );
});

test('발표는 문서마다 정한 페이지에서 시작하고 숨긴 페이지를 건너뛴다', () => {
  const deck = new Deck(joined(), 0, 'page', SCREEN);
  deck.goToFirst();
  const seen = [deck.position.page];
  while (deck.next(), !deck.position.ended) seen.push(deck.position.page);
  assert.deepEqual(seen, [1, 2, 3, 4, 6, 7]);
});
