import assert from 'node:assert/strict';
import test from 'node:test';
import { Caret } from '../src/caret.ts';
import { PieceText, type Box } from '../src/engines/text.ts';
import { around, hides, joined, painted, placeIn, replace, trimmed, wordAt, type Light } from '../src/lights.ts';
import { cut } from '../src/letters.ts';
import { markOf } from '../src/note-links.ts';
import { turnBox } from '../src/turned.ts';

const light = (change: Partial<Light> = {}): Light => ({ id: 1, page: 0, from: 3, to: 5, quote: '계약', before: '', after: '', key: '', color: '#ffe14d', memo: '', ...change });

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

test('두 코드로 적은 글자를 반으로 가르지 않는다', () => {
  // 이모지, 묶음 이모지, 드문 한자, 수학 기호, 덧붙인 부호
  for (const letter of ['😀', '👨‍👩‍👧', '𠮷', '𝑥', 'é']) {
    const text = `가${letter}나`;
    const page = new PieceText([piece(text, 0, 0)]);
    const caret = new Caret({ text, boxes: (from, to) => page.boxes(from, to) });
    const spots = Array.from({ length: text.length * 10 }, (_, x) => caret.near(x, 5)!);
    assert.deepEqual([...new Set(spots)], [0, 1, 1 + letter.length, text.length], letter);
    assert.equal(caret.letter(12, 5), 1);
    const [from, to] = wordAt(text, 1);
    assert.ok(text.slice(from, to).isWellFormed() && text.slice(from, to).includes(letter), letter);
  }
  assert.deepEqual(wordAt('가 😀 나', 2), [2, 4]);
  // 자른 글에는 온전한 글자만 남는다.
  for (const letter of ['😀', '👨‍👩‍👧', '𠮷', 'e\u0301', 'ก\u0e33', '각']) {
    const text = `가${letter}나`;
    const spots = [0, 1, 1 + letter.length, text.length];
    for (let from = -1; from <= text.length; from++)
      for (let to = from; to <= text.length + 1; to++) {
        const start = spots.find((spot) => spot >= from)!;
        const end = spots.findLast((spot) => spot <= to) ?? 0;
        assert.equal(cut(text, from, to), text.slice(start, Math.max(start, end)), `${letter} ${from} ${to}`);
      }
  }
  // 앞뒤 글과 노트의 발췌도 반쪽을 남기면 저장하지 못한다.
  for (let shift = 0; shift < 3; shift++) {
    const text = '가'.repeat(shift) + '😀'.repeat(300);
    const { before, after } = around(text, shift + 100, shift + 102);
    assert.ok(before.isWellFormed() && after.isWellFormed() && markOf(text).excerpt.isWellFormed());
  }
});

test('낱말과 빈칸을 가려 고른다', () => {
  assert.deepEqual(wordAt('제3조 (계약의 해지)', 6), [5, 8]);
  assert.deepEqual(wordAt('제3조 (계약의 해지)', 3), [0, 3]);
  assert.deepEqual(trimmed({ page: 0, from: 0, to: 6 }, ' 계약\n  '), { page: 0, from: 1, to: 3 });
  assert.equal(trimmed({ page: 0, from: 0, to: 2 }, ' \n'), undefined);
});

/** 글로 만든 페이지들. key 는 글 자체로 대신한다. */
const pages = (...texts: string[]) => texts.map((text) => ({ text, key: `k:${text}` }));
/** 그 글에서 처음 나오는 `quote` 를 칠한 것 */
const on = (text: string, quote: string, change: Partial<Light> = {}): Light => {
  const from = text.indexOf(quote);
  return light({ from, to: from + quote.length, quote, key: `k:${text}`, ...around(text, from, from + quote.length), ...change });
};
const places = (lights: Light[]) => lights.map(({ page, from }) => (page === null ? null : [page, from]));

test('칠할 때와 다른 글에는 칠하지 않는다', () => {
  assert.deepEqual(placeIn('이 계약과 그 계약', light({ from: 2, to: 4 })), [2, 4]);
  assert.equal(placeIn('이 계약과 그 계약', light({ from: 5, to: 7 })), undefined);
});

test('문서가 바뀌면 칠한 글을 앞뒤 글까지 보고 다시 찾는다', () => {
  const page = '매수인은 계약금을 이달 말까지 지급한다';
  const other = '해제하면 계약금을 두 배로 돌려준다';
  // 앞에 한 페이지가 들어가 같은 번호에 다른 계약금이 왔다.
  assert.deepEqual(places(replace([on(page, '계약금', { page: 1 })], pages('표지', other, page))), [[2, 5]]);
  // 그 페이지의 다른 곳이 바뀌었다.
  assert.deepEqual(places(replace([on(page, '계약금')], pages(`새 머리말 ${page}`, other))), [[0, 11]]);
  // 앞뒤 글이 맞지 않는 같은 낱말에는 붙이지 않는다.
  assert.deepEqual(places(replace([on(page, '계약금')], pages(other))), [null]);
  // 똑같은 문장이 둘이면 알 수 없다.
  assert.deepEqual(places(replace([on(page, '계약금')], pages(`가 ${page}`, `나 ${page}`))), [null]);
  assert.deepEqual(places(replace([on(page, '계약금')], pages('표지'))), [null]);
  // 똑같은 서식이 여러 장이면, 페이지 수가 그대로일 때만 그 번호에 둔다.
  const forms = pages('표지를 고침', page, page);
  assert.deepEqual(places(replace([on(page, '계약금', { page: 2 })], forms, true)), [[2, 5]]);
  assert.deepEqual(places(replace([on(page, '계약금', { page: 2 })], forms)), [null]);
});

test('암호 문서의 표시는 글이 그대로인 페이지로만 옮긴다', () => {
  const page = '매수인은 계약금을 이달 말까지 지급한다';
  const secret = on(page, '계약금', { quote: '', before: '', after: '' });
  assert.deepEqual(places(replace([secret], pages('표지', page))), [[1, 5]]);
  assert.deepEqual(places(replace([secret], pages(`${page}.`))), [null]);
});

test('눕혀 쓴 글도 글이 흐르는 쪽으로 자리를 잰다', () => {
  const edges = [0, 10, 20, 30];
  const boxes = (turns: number, w: number, h: number) => new PieceText([{ text: '가나다', x: 100, y: 200, w, h, edges, turns }]).boxes(0, 1);
  assert.deepEqual(boxes(0, 30, 12), [{ x: 100, y: 200, w: 10, h: 12 }]);
  assert.deepEqual(boxes(1, 12, 30), [{ x: 100, y: 200, w: 12, h: 10 }]);
  assert.deepEqual(boxes(2, 30, 12), [{ x: 120, y: 200, w: 10, h: 12 }]);
  assert.deepEqual(boxes(3, 12, 30), [{ x: 100, y: 220, w: 12, h: 10 }]);
  // 나란한 두 줄은 잇지 않고, 한 줄에서 이어지는 조각은 잇는다.
  const down = (x: number, y: number) => ({ text: '가나다', x, y, w: 12, h: 30, edges, turns: 1 });
  assert.deepEqual(new PieceText([down(100, 0), down(100, 30), down(85, 0)]).boxes(0, 9), [{ x: 100, y: 0, w: 12, h: 60 }, { x: 85, y: 0, w: 12, h: 30 }]);
});

test('다시 칠하면 새 색이 이기고, 메모는 지우지 않는다', () => {
  const before = [light(), light({ id: 2, from: 10, to: 12 }), light({ id: 3, memo: '확인' })];
  assert.deepEqual(painted(before, light({ id: 4, from: 2, to: 6 })).map(({ id }) => id), [2, 3, 4]);
});

test('흔한 글자를 칠한 긴 페이지에서도 자리를 바로 찾는다', () => {
  const text = `${'0 '.repeat(50_000)}앞글 0 뒷글`;
  const from = text.length - 4;
  const light = { id: 1, page: 0, from: 3, to: 4, quote: '0', before: '앞글 ', after: ' 뒷글', key: '옛', color: '#ffe14d', memo: '' };
  const start = performance.now();
  assert.equal(replace([light], [{ text, key: '새' }])[0].from, from);
  assert.ok(performance.now() - start < 1000);
});

test('펜으로 그으면 흔들려도 댄 글줄만 곧게 칠한다', () => {
  // 두 단으로 된 글. 왼쪽 단의 두 줄 다음에 오른쪽 단의 두 줄이 온다.
  const page = new PieceText([piece('가나다라마', 0, 0), piece('바사아자차', 0, 20), piece('카타파하거', 100, 0), piece('너더러머버', 100, 20)]);
  const caret = new Caret({ text: page.text, boxes: (from, to) => page.boxes(from, to) });
  const [box] = page.boxes(1, 2);
  const [last] = page.boxes(3, 4);
  const row = caret.row(box.x + 1, box.y + 1);
  const ink = (area: { x: number; y: number; w: number; h: number }) => caret.swath(row, area).map(([from, to]) => page.text.slice(from, to));
  assert.deepEqual(ink({ x: box.x, y: 0, w: last.x + last.w - box.x, h: 25 }), ['나다라']);
  // 오른쪽 단까지 그으면 두 곳으로 나누고, 그 사이의 아랫줄은 칠하지 않는다.
  assert.deepEqual(ink({ x: 0, y: 0, w: 300, h: 25 }), ['가나다라마', '카타파하거']);
  assert.deepEqual(ink({ x: 400, y: 0, w: 10, h: 0 }), []);
  assert.equal(caret.row(5, 500), 500);
});

test('글이 없는 곳에 그은 띠는 이어 그으면 하나가 되고, 글에 칠한 것과 섞이지 않는다', () => {
  const band: Box = { x: 100, y: 50, w: 100, h: 14 };
  assert.deepEqual(joined({ x: 180, y: 54, w: 100, h: 14 }, [band]), { x: 100, y: 50, w: 180, h: 14 });
  // 다른 줄이거나 떨어져 있으면 그대로다.
  for (const other of [{ x: 100, y: 70, w: 100, h: 14 }, { x: 300, y: 50, w: 100, h: 14 }]) assert.deepEqual(joined(other, [band]), other);
  // 돌린 문서에서 세로로 선 띠를 가로질러도 잇지 않는다.
  const across = { x: 80, y: 120, w: 100, h: 14 };
  assert.deepEqual(joined(across, [{ x: 100, y: 50, w: 14, h: 200 }]), across);
  assert.equal(hides({ x: 90, y: 53, w: 200, h: 14 }, band), true);
  assert.equal(hides({ x: 150, y: 50, w: 200, h: 14 }, band), false);
  const scanned = light({ id: 1, from: 0, to: 0, quote: '', area: { x: 0.1, y: 0.1, w: 0.5, h: 0.02 } });
  assert.deepEqual(painted([scanned], light({ id: 2, from: 0, to: 9 })).map(({ id }) => id), [1, 2]);
});

test('스캔한 문서가 바뀌면 페이지 수가 그대로일 때만 그은 자리를 지킨다', () => {
  const scanned = light({ page: 1, from: 0, to: 0, quote: '', area: { x: 0.1, y: 0.1, w: 0.5, h: 0.02 } });
  const blank = { text: '', key: '' };
  assert.equal(replace([scanned], [blank, blank], true)[0].page, 1);
  assert.equal(replace([scanned], [blank, blank, blank])[0].page, null);
  assert.equal(replace([scanned], [blank, { text: '글', key: 'k' }], true)[0].page, null);
});
