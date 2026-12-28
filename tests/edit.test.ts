import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Schema } from 'prosemirror-model';
import { EditorState, TextSelection } from 'prosemirror-state';
import { nextParagraph } from '../src/edit/enter.ts';
import { isKorean, withHangul } from '../src/edit/fonts.ts';
import { errorsIn, lockedCells, tally, tallySheets } from '../src/edit/guard.ts';

// 편집 부품이 쓰는 표시와 같은 이름
const schema = new Schema({
  nodes: { doc: { content: 'p+' }, p: { content: 'text*' }, text: {} },
  marks: { runProperties: { attrs: { props: {} } }, font: { attrs: { family: { default: null } } } },
});
const { font, runProperties } = schema.marks;
const start = (props?: object) =>
  EditorState.create({ doc: schema.node('doc', null, [schema.node('p', null, [schema.text('앞글', props && [runProperties.create({ props })]), schema.text('뒷글')])]) });
const written = (state: EditorState) => {
  const found: [string, unknown, unknown][] = [];
  state.doc.descendants((node) => {
    if (node.isText) found.push([node.text!, node.marks.find(({ type }) => type === font)?.attrs.family, node.marks.find(({ type }) => type === runProperties)?.attrs.props]);
  });
  return found;
};

test('한글 글꼴은 한글 자리에도 적고, 다른 모양은 그대로 둔다', () => {
  const state = start({ fontFamilyEastAsia: '맑은 고딕', caps: true, fontTheme: { eastAsia: 'minor', cs: 'minor' } });
  const next = state.apply(withHangul(state.tr.addMark(2, 5, font.create({ family: '바탕' }))));
  assert.deepEqual(written(next), [
    ['앞', undefined, { fontFamilyEastAsia: '맑은 고딕', caps: true, fontTheme: { eastAsia: 'minor', cs: 'minor' } }],
    ['글', '바탕', { fontFamilyEastAsia: '바탕', caps: true, fontTheme: { cs: 'minor' } }],
    ['뒷글', '바탕', { fontFamilyEastAsia: '바탕' }],
  ]);
});

test('영문 글꼴은 영문에만 적용한다', () => {
  const state = start({ fontFamilyEastAsia: '맑은 고딕' });
  const next = state.apply(withHangul(state.tr.addMark(1, 3, font.create({ family: 'Arial' }))));
  assert.deepEqual(written(next)[0], ['앞글', 'Arial', { fontFamilyEastAsia: '맑은 고딕' }]);
});

test('글을 고르지 않고 고른 한글 글꼴은 다음에 치는 글에 적용된다', () => {
  let state = start();
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 5)));
  state = state.apply(withHangul(state.tr.setStoredMarks([font.create({ family: '궁서' })])));
  state = state.apply(state.tr.insertText('새'));
  assert.deepEqual(written(state).at(-1), ['새', '궁서', { fontFamilyEastAsia: '궁서' }]);
});

test('한글 글꼴 이름', () => {
  for (const name of ['맑은 고딕', 'Malgun Gothic', 'Batang', 'NanumGothic', 'Noto Sans KR', 'Noto Serif CJK KR']) assert.ok(isKorean(name), name);
  for (const name of ['Arial', 'Cambria', 'Noto Sans', 'Times New Roman', '']) assert.ok(!isKorean(name), name);
});

test('저장하기 전후의 글과 표, 그림을 센다', () => {
  const paragraph = (text: string, more: object = {}) => ({ type: 'paragraph', runs: [{ text, ...more }] });
  const model = { blocks: [paragraph('제1조 '), { type: 'table', rows: [{ cells: [{ blocks: [paragraph('칸')] }] }] }, paragraph('', { image: { data: new Uint8Array(3) } })] };
  assert.deepEqual(tally(model), { text: '제1조칸', tables: 1, drawings: 1 });
});

test('문단 끝에서 Enter 를 누르면 목록과 맞춤, 글자 모양을 잇는다', () => {
  const words = new Schema({
    nodes: { doc: { content: 'paragraph+' }, paragraph: { content: 'text*', attrs: { id: { default: null }, style: { default: null }, align: { default: null }, numId: { default: null } } }, text: {} },
    marks: { bold: {}, link: {} },
  });
  const at = (attrs: object, text = '글') => {
    const state = EditorState.create({ doc: words.node('doc', null, [words.node('paragraph', attrs, text ? [words.text(text, [words.mark('bold'), words.mark('link')])] : [])]) });
    return state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1 + text.length)));
  };
  const next = (style: string) => ({ Heading1: 'Normal', Body: 'Body' })[style];
  const change = nextParagraph(at({ id: 'p0', align: 'center', numId: 3 }), next)!;
  assert.deepEqual({ ...change.doc.child(1).attrs }, { id: null, style: null, align: 'center', numId: 3 });
  assert.deepEqual(change.storedMarks!.map(({ type }) => type.name), ['bold']);
  assert.equal(nextParagraph(at({ style: 'Body', align: 'right' }), next)!.doc.child(1).attrs.align, 'right');
  assert.equal(nextParagraph(at({ style: 'Heading1' }), next), undefined);
  assert.equal(nextParagraph(at({ numId: 3 }, ''), next), undefined);
});

test('엑셀에 든 값과 수식, 오류 칸을 센다', () => {
  const none = { merges: [], hyperlinks: [], comments: [], conditionalFormats: [], dataValidations: [], tables: [], drawings: [] };
  const book = {
    sheets: [
      { ...none, name: '실적', drawings: [{}], rows: new Map([[4, new Map([[27, { value: { error: '#DIV/0!' }, formula: 'A1/0' }], [0, { value: '매출' }], [1, { value: null }]])], [0, new Map([[0, { value: 3 }]])]]) },
    ],
  };
  const [counts, ...cells] = tallySheets(book);
  assert.ok(counts.includes('그림과 차트 1'));
  // 빈 칸은 서식만 있는 것이라 세지 않는다.
  assert.deepEqual(cells, ['실적!A1 3', '실적!A5 "매출"', '실적!AB5 "#DIV/0!" =A1/0']);
  assert.deepEqual([...errorsIn(book)], ['실적!AB5 #DIV/0!']);
});

test('잠근 시트에서는 잠긴 칸이 바뀌었는지 안다', () => {
  const none = { merges: [], hyperlinks: [], comments: [], conditionalFormats: [], dataValidations: [], tables: [], drawings: [] };
  const sheet = (locked: unknown, open: unknown, sum: unknown, on = true) => ({ ...none, name: '표', protection: { sheet: on }, rows: new Map([[0, new Map<number, { value: unknown; formula?: string; styleId?: number }>([[0, { value: locked }], [1, { value: open, styleId: 1 }], [2, { value: sum, formula: 'A1+B1' }]])]]) });
  const look = (...given: Parameters<typeof sheet>) => lockedCells(sheet(...given), (id) => (id ? { protection: { locked: false } } : {}));
  assert.equal(look(1, 2, 3), look(1, 5, 6));
  assert.notEqual(look(1, 2, 3), look(4, 2, 6));
  assert.equal(look(1, 2, 3, false), undefined);
});
