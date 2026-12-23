import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HwpCheck, hasOverlap, type CheckedDocument } from '../src/engines/hwp-check.ts';

const run = (text: string, y: number, more: object = {}) => ({ text, x: 100, y, w: 200, h: 14, fontFamily: '바탕', ...more });

/** 본문 문단과 표의 한 칸이 있는 문서. pages 는 페이지마다 실제로 그려진 조각이다. */
function fake(body: string[], cell: string[], pages: object[][]): CheckedDocument {
  const cellParagraph = (path: string) => cell[JSON.parse(path).at(-1).cellParaIndex];
  return {
    getPageTextLayout: (page) => JSON.stringify({ runs: pages[page] }),
    getPageInfo: () => JSON.stringify({ width: 794, height: 1123 }),
    getParagraphCount: () => body.length,
    getParagraphLength: (_, i) => body[i].length,
    getTextRange: (_, i, from, count) => body[i].slice(from, from + count),
    getCellParagraphCountByPath: () => cell.length,
    getCellParagraphLengthByPath: (_, __, path) => cellParagraph(path).length,
    getTextInCellByPath: (_, __, path, from, count) => cellParagraph(path).slice(from, from + count),
  };
}

const inBody = (i: number, text: string, y: number) => run(text, y, { secIdx: 0, paraIdx: i, charStart: 0 });
const inCell = (i: number, text: string, y: number) =>
  run(text, y, {
    secIdx: 0,
    paraIdx: 0,
    charStart: 0,
    parentParaIdx: 1,
    cellPath: [{ controlIndex: 0, cellIndex: 2, cellParaIndex: i }],
  });

function problems(doc: CheckedDocument, pages: number): number[] {
  const check = new HwpCheck(doc);
  for (let page = 0; page < pages; page++) check.addPage(page);
  return check.finish();
}

test('모두 그려진 문서는 문제가 없다', () => {
  const doc = fake(['제1조', ' '], ['첫 줄', ''], [[inBody(0, '제1조', 0), run('- 1 -', 900)], [inCell(0, '첫 줄', 0)]]);
  assert.deepEqual(problems(doc, 2), []);
});

test('표에서 빠진 문단과 줄을 그 앞 글이 있는 페이지에서 알린다', () => {
  const whole = fake(['제1조'], ['가', '나'], [[inBody(0, '제1조', 0)], [inCell(0, '가', 0)]]);
  assert.deepEqual(problems(whole, 2), [1]);
  const tail = fake(['제1조 목적'], [], [[inBody(0, '제1조', 0)]]);
  assert.deepEqual(problems(tail, 1), [0]);
});

test('글이 포개진 것만 겹침으로 본다', () => {
  assert.equal(hasOverlap([run('위', 0), run('아래', 16)]), false);
  assert.equal(hasOverlap([run('위', 0), run('겹침', 5)]), true);
  assert.equal(hasOverlap([run('왼쪽', 0), { ...run('오른쪽', 0), x: 300 }]), false);
  assert.equal(hasOverlap([run('글', 0), run('  ', 0)]), false);
});

test('페이지 밖으로 나간 글이 있으면 알린다', () => {
  const doc = fake(['제1조', '제2조'], [''], [[inBody(0, '제1조', 0)], [inBody(1, '제2조', 1200)]]);
  assert.deepEqual(problems(doc, 2), [1]);
});
