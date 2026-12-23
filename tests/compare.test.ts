import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitClauses, splitParagraphs } from '../src/compare/clauses.ts';
import { changes, compare, type Row } from '../src/compare/diff.ts';

const marked = (text: string, ranges: [number, number][]) => ranges.map(([from, to]) => text.slice(from, to));
const brief = (rows: Row[]) => rows.map(({ kind, before, after }) => `${kind} ${before?.number || before?.section || '-'} ${after?.number || after?.section || '-'}`);
const law = (...pages: string[]) => splitClauses(pages)!;

test('바뀐 낱말만 찾고 띄어쓰기와 줄바꿈은 견주지 않음', () => {
  const a = '회사는 매월 10일까지 보고서를 제출한다.';
  const b = '회사는 매월 15일까지\n보고서를 감사에게 제출 한다.';
  const { removed, added } = changes(a, b);
  assert.deepEqual(marked(a, removed), ['10일까지']);
  assert.deepEqual(marked(b, added), ['15일까지', '감사에게']);
  assert.deepEqual(changes('가. 보관한다.', '가. 보관한다.\n나. 폐기한다.').removed, []);
  assert.deepEqual(changes('보고 하여야 한다', '보고하여야\n한다'), { removed: [], added: [], spots: [] });
});

test('같은 자리를 빼면 두 글이 같아짐', () => {
  let seed = 7;
  const random = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  for (let round = 0; round < 300; round++) {
    const words = Array.from({ length: 12 }, () => ['가나', '다라마', '바', '사아자', '하여야', '하여'][random(6)]);
    const other = words.flatMap((word) => (random(4) ? [word] : random(2) ? [] : [word, '보내야']));
    const [a, b] = [words.join(' '), other.join(' ')];
    const { removed, added } = changes(a, b);
    const without = (text: string, ranges: [number, number][]) => ranges.reduceRight((left, [from, to]) => left.slice(0, from) + left.slice(to), text).replace(/\s+/g, '');
    assert.equal(without(a, removed), without(b, added), `${a} / ${b}`);
  }
});

test('조문이 끼어들어 번호가 밀려도 같은 조문끼리 견줌', () => {
  const a = law('규정\n제1조(목적) 이 규정은 업무를 정한다.\n제2조(보고) 매월 보고한다.\n제3조(감사) 감사는 해마다 한다.\n제4조(폐지) 이 조는 없어진다.');
  const b = law('규정\n제1조(목적) 이 규정은 업무를 정한다.\n제2조(정의) 용어의 뜻은 다음과 같다.\n제3조(보고) 매주 보고한다.\n제4조(감사) 감사는 해마다 한다.');
  const rows = compare(a, b, true);
  assert.deepEqual(brief(rows), ['same - -', 'same 제1조 제1조', 'added - 제2조', 'changed 제2조 제3조', 'changed 제3조 제4조', 'removed 제4조 -']);
});

test('차례, 머리말, 페이지 번호, 줄 앞에 온 인용은 조문으로 보지 않음', () => {
  const body = ['제1조(목적) 이 규정은', '제2조(정의) 뜻은', '제3조(보고) 보고는', '제4조(감사) 감사는'];
  const pages = ['차례\n제1조(목적) 1\n제2조(정의) 2\n제3조(보고) 3\n제4조(감사) 4\n부칙 5', ...body.map((line, i) => `업무 규정\n${line} 정한다.\n앞의\n${i === 3 ? '제2조(정의)\n를 따른다.\n' : ''}다음\n- ${i + 1} -`), '업무 규정\n부칙\n제1조(시행일) 오늘부터 시행한다.\n끝\n- 5 -'];
  const made = law(...pages);
  assert.deepEqual(made.map(({ section, number, name }) => [section, number, name].join('|')), ['||머리말과 꼬리말', '||', '|제1조|목적', '|제2조|정의', '|제3조|보고', '|제4조|감사', '부칙||', '부칙|제1조|시행일']);
  assert.match(made[5].text, /제2조\(정의\)\n를 따른다/);
  assert.ok(made.slice(2).every(({ text }) => !/업무 규정|- \d -/.test(text)));
});

test('원본에서의 자리를 앎', () => {
  const pages = ['제1조(목적) 이 규정은\n뜻을', '정한다.\n제2조 삭제'];
  const [first, second] = law(...pages);
  assert.equal(first.text, '제1조(목적) 이 규정은\n뜻을\n정한다.');
  for (const clause of [first, second]) for (const { at, length, page, from } of clause.pieces) assert.equal(clause.text.slice(at, at + length), pages[page].slice(from, from + length));
});

test('조문이 없는 문서는 문단으로 견줌', () => {
  const a = ['사업 개요\n매출은 100억 원이다.\n인력은 20명이다.'];
  const b = ['사업 개요\n새로 넣은 문단\n매출은 120억 원이다.\n인력은 20명이다.'];
  assert.equal(splitClauses(a), undefined);
  assert.deepEqual(compare(splitParagraphs(a), splitParagraphs(b), false).map((row) => row.kind), ['same', 'added', 'changed', 'same']);
});

test('점선이 든 줄과 숫자만 있는 줄도 견줌', () => {
  const contract = (price: string, total: string) => [`제1조(대금) 대금은 다음과 같다.\n계약금 ........ ${price}\n잔금 …… 500\n${total}`, `${total}\n제2조(기간) 1년으로 한다.`];
  const [row] = compare(law(...contract('100원', '3,000')), law(...contract('900원', '7,000')), true);
  assert.deepEqual(marked(row.before!.text, row.removed), ['100원', '3,000\n3,000']);
  const slides = (...totals: string[]) => splitParagraphs(totals.map((total, i) => `매출\n${total}\n${i + 1}`));
  const rows = compare(slides('120', '340', '560', '780'), slides('120', '390', '560', '780'), false);
  assert.deepEqual(rows.filter(({ kind }) => kind !== 'same').map(({ before, after }) => [before?.text, after?.text]).flat().filter(Boolean), ['340', '390']);
});

test('머리말이 바뀐 것은 한 번만 알림', () => {
  const pages = (head: string) => [1, 2, 3, 4].map((n) => `${head} ${n}\n제${n}조(이름${n}) 내용 ${n}이다.\n가\n나\n다`);
  assert.deepEqual(brief(compare(law(...pages('대외비')), law(...pages('공개')), true)).filter((row) => !row.startsWith('same')), ['changed - -']);
});

test('삭제로 바뀐 조문은 한 건으로 나옴', () => {
  const rows = compare(law('제1조(목적) 목적이다.\n제2조(보관) 자료는 3년 동안 보관한다.\n제3조(보고) 보고한다.'), law('제1조(목적) 목적이다.\n제2조 삭제 <2026. 1. 1.>\n제3조(보고) 보고한다.'), true);
  assert.deepEqual(brief(rows), ['same 제1조 제1조', 'changed 제2조 제2조', 'same 제3조 제3조']);
});

test('조문이 많고 모두 달라도 오래 걸리지 않음', () => {
  const many = (seed: number) => law(Array.from({ length: 1000 }, (_, i) => `제${i + 1}조(${seed}이름${i}) ${Array.from({ length: 60 }, (_, k) => String.fromCharCode(0xac00 + ((i * 131 + k * 977 * seed) % 11000))).join('')} 한다.`).join('\n'));
  const [a, b] = [many(3), many(7)];
  const started = performance.now();
  assert.equal(compare(a, b, true).length, 2000);
  assert.ok(performance.now() - started < 3000, `${performance.now() - started}ms`);
});
