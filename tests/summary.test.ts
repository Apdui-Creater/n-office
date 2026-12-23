import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarize, toText } from '../src/summary.ts';

const LAW = [
  '신탁 운용 규정\n차례\n제1조(목적) ........ 1\n제2조(보고) ........ 2\n제3조(책임) ........ 2',
  [
    '신탁 운용 규정',
    '제1조(목적) 이 규정은 신탁재산의 운용과 관리에 필요한 절차를 정함을 목적으로 한다.',
    '제2조(보고) ① 수탁자는 신탁재산의 운용 결과를 분기마다 수익자에게 보고하여야 한다. 다만, 수익자가 동의한 경우에는 생략할 수 있다.',
    '② 수탁자는 신탁재산의 운용 결과를 분기마다 수익자에게 서면으로 보고하여야 한다.',
  ].join('\n'),
  [
    '신탁 운용 규정',
    '제3조(책임) 수탁자가 고의로 신탁재산에 손해를 끼친 때에는 그 손해를 배상하여야 한다.',
    '제4조(기록) 수탁자는 신탁재산의 거래 기록을 1.5년 이상 보관하여야 한다.',
    '제5조(변경) 수익자는 신탁재산의 운용 방법을 바꾸도록 수탁자에게 요구할 수 있다.',
  ].join('\n'),
];

test('문장은 원문 그대로이고, 적어 둔 자리에서 찾을 수 있다', () => {
  const { sentences, pages } = summarize(LAW, 'long');
  assert.ok(sentences.length > 0);
  for (const { text, page, from, to } of [...sentences, ...pages.filter((s) => s !== undefined)]) {
    assert.ok(LAW[page].slice(from, to).replace(/\s+/g, ' ').includes(text), text);
  }
});

test('차례와 되풀이되는 머리말은 고르지 않는다', () => {
  const { sentences, pages } = summarize(LAW, 'long');
  assert.equal(pages[0], undefined);
  assert.ok(sentences.every(({ text }) => !text.includes('....') && text !== '신탁 운용 규정'));
});

test('조문 번호를 붙이고, 같은 조의 예외를 함께 알린다', () => {
  const { sentences } = summarize(LAW, 'long');
  const report = sentences.find(({ article }) => article === '제2조(보고)');
  assert.match(report?.exception ?? '', /^다만, 수익자가 동의한/);
  assert.match(toText(summarize(LAW, 'long'), '규정.hwp'), /제2조\(보고\) .*\(2페이지\)\r\n {2}예외: 다만/);
});

test('짧은 문서에서 수를 억지로 채우지 않고, 비슷한 문장은 하나만 남긴다', () => {
  const { sentences } = summarize(LAW, 'long');
  assert.ok(sentences.length <= 3);
  assert.equal(sentences.filter(({ text }) => text.includes('분기마다')).length <= 1, true);
});

test('문장이 없는 발표 자료는 낱말이 넉넉한 줄을 쓴다', () => {
  const { sentences } = summarize(['인수금융 제안\n인수금융 시장 규모와 성장 배경', '인수금융 조건과 상환 구조 비교\n질의'], 'short');
  assert.ok(sentences.length >= 1);
});

test('글이 없는 문서도 오류 없이 빈 결과를 낸다', () => {
  assert.deepEqual(summarize(['', ''], 'normal'), { sentences: [], keywords: [], pages: [undefined, undefined] });
});
