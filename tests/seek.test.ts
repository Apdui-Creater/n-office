import assert from 'node:assert/strict';
import { test } from 'node:test';
import { along, hitsIn, isCovered, linesIn, rowsOf, scannedPieces, spread, type Leaf, type Piece } from '../src/pdf/seek.ts';
import type { Mark } from '../src/pdf/marks.ts';

const piece = (text: string, x: number, y: number, size = 10, angle = 0): Piece => {
  const w = text.length * size;
  return { text, x, y, angle, w, size, ...spread(text, w, size, new Map([...text].map((letter) => [letter, 1]))) };
};
const leaf = (pieces: Piece[], more: Partial<Leaf> = {}): Leaf => ({ page: '1/0', turns: 0, width: 600, height: 800, pieces, scanned: [], wholes: [], missed: 0, poor: false, ...more });
const mark = (rect: Mark['rect'], turns = 0): Mark => ({ id: 1, on: '1/0', kind: 'cover', turns, rect, text: '', color: '', size: 0 });

test('글자의 폭을 알면 그대로, 모르면 넉넉하게 나눈다', () => {
  const known = spread('AB', 20, 10, new Map([['A', 1.2], ['B', 0.8]]));
  assert.ok(Math.abs(known.right[0] - 12.6) < 0.01 && Math.abs(known.left[1] - 11.4) < 0.01);
  // 양쪽 맞춤으로 벌어진 폭이 빈칸에 있든 글자 사이에 있든 덮는다.
  const wide = spread('가 나', 30, 10, new Map([['가', 1], ['나', 1], [' ', 0.3]]));
  assert.ok(wide.left[2] < 20 && wide.right[2] >= 30);
});

test('조각난 글을 한 줄로 잇고 멀면 칸을 나눈다', () => {
  const [{ row, starts }, ...rest] = rowsOf('1', [piece('1234567', 110, 100), piece('900101-', 40, 100.5), piece('비고', 300, 101)]);
  assert.equal(rest.length, 0);
  assert.equal(row.text, '900101-1234567\t비고');
  assert.deepEqual([row.cells.length, starts], [2, [0, 7, 15]]);
});

test('조각에 걸친 번호와 양식 칸의 번호를 제자리에서 가린다', () => {
  const hits = hitsIn([leaf([piece('번호 900101-', 0, 100), piece('1234567 끝', 100, 100)], { wholes: [{ text: '010-1234-5678', rect: { x: 0.5, y: 0.5, w: 0.2, h: 0.05 } }] })]);
  assert.deepEqual(hits.map(({ kind, text }) => [kind, text]), [['resident', '900101-1234567'], ['phone', '010-1234-5678']]);
  const [{ rects }] = hits;
  assert.equal(rects.length, 2);
  assert.ok(rects[0].x * 600 < 30 && (rects[1].x + rects[1].w) * 600 > 170 && (rects[1].x + rects[1].w) * 600 < 185);
  assert.ok(rects[0].y * 800 < 91 && (rects[0].y + rects[0].h) * 800 > 102);
});

test('글로도 있고 그림에서도 읽은 것은 하나로 보여 주고 자리는 모두 가린다', () => {
  const [hit, ...rest] = hitsIn([leaf([piece('900101-1234567', 40, 100)], { scanned: [piece('900101-1234567', 42, 101)] })]);
  assert.equal(rest.length, 0);
  assert.equal(hit.rects.length, 2);
  assert.ok(!isCovered(hit, [mark(hit.rects[0])]));
  assert.ok(isCovered(hit, [mark(hit.rects[0]), mark(hit.rects[1])]));
});

test('페이지를 돌린 뒤에 가린 것도 알아보고, 조금이라도 드러나면 가린 것이 아니다', () => {
  const [hit] = hitsIn([leaf([piece('010-1234-5678', 40, 100)])]);
  const [{ x, y, w, h }] = hit.rects;
  assert.ok(isCovered(hit, [mark({ x: 1 - y - h, y: x, w: h, h: w }, 1)]));
  assert.ok(!isCovered(hit, [mark({ x: x + w * 0.1, y, w, h })]));
});

test('기운 스캔은 원래 자리로 되돌리고, 그은 자리도 줄을 따라간다', () => {
  const text = '900101-1234567';
  const reading = { text, x: 100, y: 100, w: 400, size: 12, spans: [...text].map((_, i): [number, number] => [i / text.length, (i + 1) / text.length]) };
  const [flat] = scannedPieces({ readings: [reading], tilt: 0, width: 600, height: 800 });
  assert.deepEqual([flat.x, flat.y], [100, 100]);
  const scanned = scannedPieces({ readings: [reading], tilt: 0.03, width: 600, height: 800 });
  const [hit] = hitsIn([leaf([], { scanned })]);
  assert.ok(hit.rects.length > 1 && hit.rects.every(({ h }) => h * 800 < 12 * 1.8));
  const [line] = linesIn(leaf([], { scanned }));
  const parts = along(line, 0.2, 0.8);
  assert.ok(Math.abs((parts.at(-1)!.y - parts[0].y) * 800 - Math.tan(0.03) * 360 * (1 - 1 / parts.length)) < 0.5);
});

test('주민등록번호는 뒷자리의 자리를 따로 알려 준다', () => {
  const within = (text: string, x = 0) => hitsIn([leaf([piece(text, x, 100)])])[0];
  const [whole] = within('번호 900101-1234567 끝').rects;
  const [back, ...rest] = within('번호 900101-1234567 끝').back!;
  assert.equal(rest.length, 0);
  // 앞의 생년월일은 드러나고(x 30~90), 붙임표(x 90~100)의 가운데 앞에서부터 덮어 여섯째 숫자가 잘리지 않으며, 뒤 일곱 자리는 끝까지 덮인다(x 100~170).
  assert.ok(whole.x * 600 < 31 && back.x * 600 > 91 && back.x * 600 < 97 && Math.abs(back.x + back.w - whole.x - whole.w) < 1e-6);
  assert.ok(within('9 0 0 1 0 1 - 1 2 3 4 5 6 7').back![0].x * 600 <= 140);
  assert.equal(within('010-1234-5678').back, undefined);
  // 글자 인식이 숫자를 빠뜨려도 붙임표부터 끝까지 가리고, 나눌 자리를 모르면 모두 가린다.
  const short = within('주민등록번호 880808-28888').back![0];
  assert.ok(short.x * 600 <= 137 && (short.x + short.w) * 600 >= 190);
  assert.equal(within('주민등록번호 771111177777').back, undefined);
  // 줄이 바뀐 번호는 붙임표와 다음 줄을 가린다.
  const [split] = hitsIn([leaf([piece('번호 900101-', 0, 100), piece('1234567 끝', 0, 120)])]);
  assert.equal(split.back!.length, 2);
  assert.ok(split.back![1].y * 800 > 105);
  // 글과 그림 양쪽에서 찾았으면 양쪽의 뒷자리를 모두 가리고, 양식 칸은 나누지 않는다.
  const [both] = hitsIn([leaf([piece('900101-1234567', 40, 100)], { scanned: [piece('900101-1234567', 42, 101)] })]);
  assert.equal(both.back!.length, 2);
  assert.equal(hitsIn([leaf([], { wholes: [{ text: '900101-1234567', rect: { x: 0.5, y: 0.5, w: 0.2, h: 0.05 } }] })])[0].back, undefined);
});
