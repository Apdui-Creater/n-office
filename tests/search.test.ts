import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectOutline } from '../src/outline.ts';
import { find, indexTerms, fold, snippet } from '../src/search.ts';

const pagesOf = (...sources: string[]) => sources.map((source) => ({ source, ...fold(source) }));
const found = (query: string, ...sources: string[]) =>
  find(pagesOf(...sources), query).map(({ page, from, to }) => `${page}:${sources[page].slice(from, to)}`);

test('띄어쓰기와 줄바꿈, 대소문자, 전각을 가리지 않는다', () => {
  assert.deepEqual(found('상장규정', '유가 상장 규정', '상장\n규정 상장규정'), ['0:상장 규정', '1:상장\n규정', '1:상장규정']);
  assert.deepEqual(found('상장 규정', '상장규정'), ['0:상장규정']);
  assert.deepEqual(found('ebitda', 'EBITDA와 ＥＢＩＴＤＡ'), ['0:EBITDA', '0:ＥＢＩＴＤＡ']);
  assert.deepEqual(found('공시', '공시 제도'), ['0:공시']);
  assert.deepEqual(found(' ', '공시'), []);
  assert.deepEqual(found('(주)', '(주) 가나'), ['0:(주)']);
});

test('풀어 쓴 한글도 찾고 원래 글의 자리를 돌려준다', () => {
  const source = `가 ${'상장'.normalize('NFD')} 나`;
  assert.deepEqual(found('상장', source), [`0:${'상장'.normalize('NFD')}`]);
});

test('조문을 찾으면 제목이 먼저 나오고 비슷한 번호는 빠진다', () => {
  const pages = pagesOf('제3조(목적) 제15조에 따라\n제115조(기타)', '제15조(신규상장) 내용\n제15조의2(재상장) 내용');
  const describe = (query: string) => find(pages, query).map((m) => [m.page, pages[m.page].source.slice(m.from, m.to), m.heading]);
  assert.deepEqual(describe('15조'), [[1, '제15조', true], [0, '제15조', false]]);
  assert.deepEqual(describe('제15조의2'), [[1, '제15조의2', true]]);
});

test('앞뒤 글을 한 줄로 보여 준다', () => {
  const [match] = find(pagesOf('첫 줄\n둘째 줄 끝'), '둘째');
  assert.deepEqual(snippet('첫 줄\n둘째 줄 끝', match), ['첫 줄 ', '둘째', ' 줄 끝']);
});

test('편·장·조로 목차를 만들고 인용과 차례는 뺀다', () => {
  const pages = [
    '차례\n제1장 총칙 ........ 1',
    '제1장 총칙\n제1조(목적) 이 규정은\n제2조(정의)에 따라 정한다\n제3조의2(특례) ① 내용\n제4조 삭제',
    '부칙\n제1조(시행일) 이 규정은',
  ];
  assert.deepEqual(
    detectOutline(pages).map(({ title, level, page }) => [title, level, page]),
    [
      ['제1장 총칙', 0, 1],
      ['제1조(목적)', 1, 1],
      ['제3조의2(특례)', 1, 1],
      ['제4조 삭제', 1, 1],
      ['부칙', 0, 2],
      ['제1조(시행일)', 1, 2],
    ],
  );
});

test('조문이 없으면 번호 제목으로 목차를 만든다', () => {
  assert.deepEqual(detectOutline(['Ⅰ. 개요\n1. 배경\n1. 이 문장은 제목이 아니다.\n본문', 'Ⅱ. 결론']), [
    { title: 'Ⅰ. 개요', level: 0, page: 0 },
    { title: '1. 배경', level: 1, page: 0 },
    { title: 'Ⅱ. 결론', level: 0, page: 1 },
  ]);
});

test('색인에서 페이지를 추릴 글: 조문은 제목 꼴도 함께 준다', () => {
  assert.deepEqual(indexTerms('조회 공시'), { wanted: '조회공시', first: '' });
  assert.deepEqual(indexTerms('제15조의2'), { wanted: '15조의2', first: '제15조의2(' });
});
