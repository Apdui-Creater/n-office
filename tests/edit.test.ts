import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import JSZip from 'jszip';
import { history, undo } from 'prosemirror-history';
import { Schema } from 'prosemirror-model';
import { EditorState, TextSelection, type Transaction } from 'prosemirror-state';
import { copyText } from '../src/copy.ts';
import { nextParagraph } from '../src/edit/enter.ts';
import { withHangul } from '../src/edit/fonts.ts';
import { isKorean } from '../src/edit/korean.ts';
import { decode, emptyHeaders, errorsIn, lockedCells, partName, tally, tallySheets, tallySlides, whyNotOpened } from '../src/edit/guard.ts';
import type { DocumentError } from '../src/errors.ts';
import { blankTable, easeText, followLayout, isBullet, promptOf, withBullets } from '../src/edit/slide-fix.ts';
import { keepSections } from '../src/edit/slide-store.ts';
import { pageOf, spotOf } from '../src/edit/spot.ts';
import { evaluatePresetShape } from 'ooxml-core/pptx';
import { trackChangesPlugin, type RevisionRange } from 'ooxml-core/docx/ui';
import { dragged, endsOf, isLine, moved, steady, strip, type Line } from '../src/edit/lines.ts';
import { SHAPES, shapeAt, shapeBetween } from '../src/edit/shapes.ts';
import { endComposition, keepInsertion, keepInsertions, keepMarks, merged, plainMoves } from '../src/edit/struck.ts';
import { countOutside, evenStamps, groupRanges, inOrder, separateIds, whenOf } from '../src/edit/tracks.ts';
import { addMoves, movesOf, pivotsOf } from './kept.ts';
import { checkDocx, isOwn, isXml, measure, neededParts } from '../src/engines/docx-safe.ts';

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

test('표의 제목 줄에 적은 숫자는 글자로 저장돼도 같게 본다', () => {
  const none = { merges: [], hyperlinks: [], comments: [], conditionalFormats: [], dataValidations: [], drawings: [] };
  const book = (title: unknown, body: unknown) => ({ sheets: [{ ...none, name: '표', tables: [{ headerRow: true, range: { start: { row: 0, col: 0 }, end: { row: 3, col: 1 } } }], rows: new Map([[0, new Map([[0, { value: title }]])], [1, new Map([[0, { value: body }]])]]) }] });
  assert.deepEqual(tallySheets(book(2026, 1)), tallySheets(book('2026', 1)));
  assert.notDeepEqual(tallySheets(book(2026, 1)), tallySheets(book(2026, '1')));
  // 제목을 지우면 저장한 파일에는 앞의 이름이 남는다.
  assert.deepEqual([...emptyHeaders(book(null, 1))], ['표!A1', '표!B1']);
  assert.deepEqual(tallySheets(book(null, 1), emptyHeaders(book(null, 1))), tallySheets(book('번호', 1), emptyHeaders(book(null, 1))));
});

test('잠근 시트에서는 잠긴 칸이 바뀌었는지 안다', () => {
  const none = { merges: [], hyperlinks: [], comments: [], conditionalFormats: [], dataValidations: [], tables: [], drawings: [] };
  const sheet = (locked: unknown, open: unknown, sum: unknown, on = true) => ({ ...none, name: '표', protection: { sheet: on }, rows: new Map([[0, new Map<number, { value: unknown; formula?: string; styleId?: number }>([[0, { value: locked }], [1, { value: open, styleId: 1 }], [2, { value: sum, formula: 'A1+B1' }]])]]) });
  const look = (...given: Parameters<typeof sheet>) => lockedCells(sheet(...given), (id) => (id ? { protection: { locked: false } } : {}));
  assert.equal(look(1, 2, 3), look(1, 5, 6));
  assert.notEqual(look(1, 2, 3), look(4, 2, 6));
  assert.equal(look(1, 2, 3, false), undefined);
});

test('셈한 값이 없는 수식도 오류로 센다', () => {
  const none = { merges: [], hyperlinks: [], comments: [], conditionalFormats: [], dataValidations: [], tables: [], drawings: [] };
  const book = { sheets: [{ ...none, name: '표', rows: new Map([[5, new Map([[0, { value: null, formula: '1+2' }], [1, { value: 3, formula: '1+2' }], [2, { value: null }]])]]) }] };
  assert.deepEqual([...errorsIn(book)], ['표!A6 값 없음']);
});

test('슬라이드에서 글이나 그림이 빠지면 알고, 부품이 바꾸어 적는 이름은 같게 본다', () => {
  const dot = { text: '• ', bulletInfo: { char: '•' } };
  const made = [{ elements: [{ type: 'text', textSegments: [dot, { text: '첫째' }] }, { type: 'image' }], notes: '노트\n둘' }];
  const read = [{ elements: [{ type: 'shape', text: '첫째' }, { type: 'picture' }], notes: '노트 둘' }];
  assert.deepEqual(tallySlides(made), tallySlides(read));
  assert.notDeepEqual(tallySlides(made), tallySlides([{ ...read[0], elements: read[0].elements.slice(0, 1) }]));
  assert.notDeepEqual(tallySlides(made), tallySlides([{ ...read[0], notes: '' }]));
  assert.notDeepEqual(tallySlides(made), tallySlides([{ ...read[0], hidden: true }]));
  const table = (text: string) => [{ elements: [{ type: 'table', tableData: { rows: [{ cells: [{ text }] }] } }] }];
  assert.notDeepEqual(tallySlides(table('가')), tallySlides(table('나')));
});

test('빈 내용 자리에 쓴 글에는 줄마다 점을 한 번만 붙인다', () => {
  const base = { id: 'a', x: 0, y: 0, width: 1, height: 1, type: 'text', promptText: '내용', text: '가\n나', textStyle: { paragraphMarginLeft: 20, paragraphIndent: -20 }, textSegments: [{ text: '가\n나', style: {} }] } as unknown as Parameters<typeof withBullets>[0];
  const change = withBullets(base)! as { text: string; textSegments: { text: string }[] };
  assert.equal(change.text, '• 가\n• 나');
  assert.equal(withBullets({ ...base, ...change } as typeof base), undefined);
  assert.equal(withBullets({ ...base, textStyle: {} } as typeof base), undefined);
  assert.ok(isBullet({ text: '1. ', bulletInfo: { autoNumType: 'arabicPeriod' } }) && !isBullet({ text: '가', bulletInfo: { char: '•' } }));
});

test('새 표는 슬라이드 가운데에 놓이고 칸이 비어 있다', () => {
  const { x, width, tableData } = blankTable(3, 2, 960, 540) as { x: number; width: number; tableData: { rows: { cells: { text: string }[] }[] } };
  assert.equal(x * 2 + width, 960);
  assert.deepEqual(tableData.rows.map(({ cells }) => cells.map(({ text }) => text)), [['', '', ''], ['', '', '']]);
});

test('새로 넣거나 옮긴 슬라이드는 앞 슬라이드의 구역에 든다', () => {
  type Slides = Parameters<typeof keepSections>[0];
  const deck = (...names: string[]) => names.map((name) => ({ id: name, ...(name[1] && { sectionId: name[1] }) })) as unknown as Slides;
  const sections = [{ id: 'A', name: '앞', slideIds: ['256', '257'] }, { id: 'B', name: '뒤', slideIds: ['258', '259'] }];
  const old = deck('1A', '2A', '3B', '4B');
  const pick = (names: string[], at?: number) => keepSections(old, names.map((name) => old.find(({ id }) => id === name) ?? deck(name)[0]), sections, at)?.sections.map(({ slideIds }) => slideIds.join());
  assert.deepEqual(pick(['1A', '2A', '새', '3B', '4B']), ['1A,2A,새', '3B,4B']);
  assert.deepEqual(pick(['새', '1A', '2A', '3B', '4B']), ['새,1A,2A', '3B,4B']);
  assert.deepEqual(pick(['1A', '4B', '2A', '3B'], 1), ['1A,4B,2A', '3B']);
  assert.deepEqual(pick(['2A', '3B', '4B', '1A'], 3), ['2A', '3B,4B,1A']);
  assert.deepEqual(pick(['1A', '3B', '2A', '4B'], 2), ['1A', '3B,2A,4B']);
  assert.deepEqual(pick(['1A', '3B', '2A', '4B'], 1), ['1A,3B,2A', '4B']);
  assert.equal(pick(['1A', '2A', '4B', '3B'], 2), undefined);
  assert.equal(pick(['1A', '3B', '4B']), undefined);
  assert.equal(keepSections(old, [...old, ...deck('새')], []), undefined);
});

test('빈 자리의 안내 글은 한국어로 짧게 하고, 모양은 서식에서 온 것으로 적는다', () => {
  assert.equal(promptOf('Click to edit Master text stylesSecond levelThird level'), '내용을 입력하세요');
  assert.equal(promptOf('마스터 제목 스타일 편집'), '제목을 입력하세요');
  assert.equal(promptOf('담당 부서둘째 수준셋째 수준'), '담당 부서');
  const element = { type: 'text', promptText: '제목', textStyle: { color: '#000000', autoFit: true } } as unknown as Parameters<typeof followLayout>[0];
  followLayout(element);
  assert.deepEqual((element as { textStyle: { inheritedRunStyle: object } }).textStyle.inheritedRunStyle, { color: '#000000' });
});

test('보기와 고치기를 오가도 보던 자리를 잇는다', async () => {
  const pages = ['가나 다라', '마바사', '아자차카타파하'];
  const engine = { pages, outline: async () => [{ title: '첫 시트', level: 0, page: 0 }, { title: '둘째', level: 0, page: 2 }] } as unknown as Parameters<typeof pageOf>[1];
  const words = { textOf: async (page: number) => ({ text: pages[page] }) } as unknown as Parameters<typeof pageOf>[2];
  for (const page of [1, 2]) assert.equal(await pageOf(await spotOf(page, 'docx', engine, words), engine, words), page);
  assert.equal(await pageOf({ page: 0, before: 1 }, engine, words), 2);
  // 엑셀은 같은 시트면 보던 페이지로, 다른 시트로 갔으면 그 시트의 첫 페이지로 간다.
  assert.deepEqual(await spotOf(1, 'xlsx', engine, words), { page: 1, sheet: '첫 시트' });
  assert.equal(await pageOf({ page: 1, sheet: '첫 시트' }, engine, words), 1);
  assert.equal(await pageOf({ page: 1, sheet: '둘째' }, engine, words), 2);
  assert.equal(await pageOf({ page: 1, sheet: '지운 시트' }, engine, words), 0);
});

test('새 글 상자만 18pt 로 아래쪽에 놓는다', () => {
  const box = (id: string, text = '') => ({ type: 'text', id, x: 0, y: 320, width: 320, height: 80, text, textStyle: { fontSize: 18 } }) as unknown as Parameters<typeof easeText>[0][number];
  const [old, made] = easeText([box('txt_a')], [box('txt_a'), box('txt_b')], 720)! as { y: number; textStyle: { fontSize: number } }[];
  assert.deepEqual([old.y, old.textStyle.fontSize, made.y, made.textStyle.fontSize], [320, 18, 562, 24]);
  assert.equal(easeText([box('txt_a')], [box('txt_a')], 720), undefined);
  assert.equal(easeText([], [box('txt_c', '붙여 넣은 글')], 720), undefined);
});

test('Word 문서에 끼운 모양은 문서 안의 것만 남긴다', () => {
  for (const own of ['.docx', 'section.docx>article', '.docx table', 'p.docx_heading1', '.docx-num-1-0:before', 'p.docx-num-5-0::before', '.docx span, .docx p']) assert.ok(isOwn(own), own);
  for (const other of ['header', '.docx, header', 'body:has(.docx) button', '.docx ~ header', '.docx + *', '*', ':root', '.zz']) assert.ok(!isOwn(other), other);
});

const isHuge = async (data: Uint8Array) => (await measure(await JSZip.loadAsync(data))).huge;

test('풀면 지나치게 큰 Word 문서를 어디에 숨겨도, 크기를 속여도 알아본다', async () => {
  const pack = async (name: string, text: string) => {
    const zip = await JSZip.loadAsync(readFileSync('tests/fixtures/elements.docx'));
    zip.file(name, text);
    return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  };
  assert.equal(await isHuge(readFileSync('tests/fixtures/elements.docx')), false);
  const many = '<w:p/>'.repeat(3e6);
  const long = `<a>${' '.repeat(1e8)}</a>`;
  for (const name of ['word/document.xml', 'word/header1.xml', 'word/footnotes.xml', 'word/본문.png']) assert.equal(await isHuge(await pack(name, many)), true, name);
  const bomb = await pack('word/document.xml', long);
  assert.ok(bomb.length < 1e6);
  assert.equal(await isHuge(bomb), true);
  // 차례에 적힌 본문의 크기를 7바이트로 바꾼다. 다 풀고 나서야 오류를 내는 읽기에 맡기면 그동안 메모리가 찬다.
  const at = Buffer.from(bomb).lastIndexOf('word/document.xml') - 46;
  const view = new DataView(bomb.buffer, bomb.byteOffset, bomb.length);
  assert.equal(view.getUint32(at, true), 0x02014b50);
  view.setUint32(at + 24, 7, true);
  assert.equal(await isHuge(bomb), true);
  // 부품 하나가 깨져 있어도 나머지를 센다.
  const broken = async (text: string) => {
    const zip = new JSZip();
    zip.file('customXml/item9.xml', `<a>${'가나다'.repeat(50)}</a>`).file('word/document.xml', text);
    const data = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    const from = Buffer.from(data).indexOf('customXml/item9.xml') + 'customXml/item9.xml'.length;
    data.fill(0xff, from, from + 8);
    await assert.rejects((await JSZip.loadAsync(data)).file('customXml/item9.xml')!.async('string'));
    return data;
  };
  assert.equal(await isHuge(await broken('<a/>')), false);
  assert.equal(await isHuge(await broken(many)), true);
  // 그림은 아무리 커도 세지 않는다.
  assert.equal(await isHuge(await pack('word/media/big.png', `\x89PNG${'<'.repeat(4e6)}`)), false);
});

test('압축이 깨진 부품이 꼭 필요한 것인지 이름이 아니라 관계로 가린다', async () => {
  const source = await JSZip.loadAsync(readFileSync('tests/fixtures/elements.docx'));
  // 본문의 이름을 흔치 않은 것으로 바꾸고, 필요한 것처럼 보이는 이름을 안 쓰는 부품에 붙인다.
  const swap = async (name: string, from: string, to: string) => source.file(name, (await source.file(name)!.async('string')).replaceAll(from, to));
  for (const [from, to] of [['word/document.xml', 'word/글.bin'], ['word/_rels/document.xml.rels', 'word/_rels/글.bin.rels']]) source.file(to, await source.file(from)!.async('uint8array')).remove(from);
  await swap('_rels/.rels', 'word/document.xml', 'word/글.bin');
  await swap('[Content_Types].xml', 'word/document.xml', 'word/글.bin');
  // 각주와 메모, 그리고 각주에 딸린 관계도 하나씩 깨뜨려 본다.
  const link = (id: string, kind: string, target: string) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${target}"/>`;
  await swap('word/_rels/글.bin.rels', '</Relationships>', `${link('zz1', 'footnotes', 'footnotes.xml')}${link('zz2', 'comments', '/word/comments.xml')}${link('zz3', 'image', 'media/a.xml')}</Relationships>`);
  source.file('word/_rels/footnotes.xml.rels', `<Relationships>${link('rId1', 'image', 'media/a.xml')}</Relationships>`);
  for (const name of ['word/footnotes.xml', 'word/comments.xml', 'word/media/a.xml']) source.file(name, `<a>${'사아자'.repeat(50)}</a>`);
  source.file('word/document.xml', `<a>${'가나다'.repeat(50)}</a>`).file('customXml/item9.xml', `<a>${'라마바'.repeat(50)}</a>`);
  const whole = await source.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  await checkDocx(whole);

  const needed = await neededParts(await JSZip.loadAsync(whole));
  for (const name of ['[Content_Types].xml', '_rels/.rels', 'word/글.bin', 'word/_rels/글.bin.rels', 'word/styles.xml', 'word/numbering.xml', 'word/header1.xml', 'word/settings.xml', 'word/footnotes.xml', 'word/_rels/footnotes.xml.rels', 'word/comments.xml']) assert.ok(needed.has(name), name);
  for (const name of Object.keys(source.files).filter((each) => !source.files[each].dir)) {
    const data = whole.slice();
    // 압축된 내용의 앞을 못 쓰게 만든다. 이름 뒤에 덧붙인 것이 있으면 그만큼 건너뛴다.
    const at = Buffer.from(data).indexOf(name);
    const from = at + Buffer.byteLength(name) + new DataView(data.buffer).getUint16(at - 2, true);
    data.fill(0xff, from, from + 8);
    const { broken } = await measure(await JSZip.loadAsync(data));
    assert.deepEqual(broken, [name]);
    if (needed.has(name)) await assert.rejects(checkDocx(data), /손상되어 열 수 없습니다/, name);
    else await checkDocx(data);
  }
});

test('닫히지 않은 관계가 되풀이되어도 금방 본다', async () => {
  const start = performance.now();
  await neededParts(new JSZip().file('_rels/.rels', '<Relationship '.repeat(1e5)));
  assert.ok(performance.now() - start < 2000);
});

test('편집 화면으로 열지 못한 까닭이 깨진 그림이면 그렇게 알린다', async () => {
  const name = 'word/media/a.png';
  const data = await new JSZip().file(name, 'PNG'.repeat(100)).generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  const error = new Error('부품의 오류');
  assert.equal(await whyNotOpened(data, error), error);
  const from = Buffer.from(data).indexOf(name) + name.length;
  data.fill(0xff, from, from + 8);
  assert.equal(((await whyNotOpened(data, error)) as DocumentError).title, '일부가 손상된 문서입니다');
});

test('UTF-16 으로 적은 XML 도 읽는다', () => {
  const xml = '<?xml version="1.0"?><a>가나</a>';
  const little = Buffer.from(xml, 'utf16le');
  const big = Buffer.from(little).swap16();
  for (const bytes of [Buffer.from(xml), little, big, Buffer.concat([Buffer.from([0xff, 0xfe]), little]), Buffer.concat([Buffer.from([0xfe, 0xff]), big]), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(xml)])]) assert.equal(decode(bytes), xml);
});

test('UTF-16 으로 적은 큰 글도 알아보고, 그림과 글꼴은 글로 보지 않는다', async () => {
  const wide = (text: string, big = false) => {
    const bytes = Buffer.from(text, 'utf16le');
    return big ? bytes.swap16() : bytes;
  };
  const pack = (data: Buffer) => new JSZip().file('word/document.xml', '<a/>').file('customXml/item1.xml', data).generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  const many = '<a/>'.repeat(3e6);
  const long = `<a>${' '.repeat(5e7)}</a>`;
  for (const mark of ['', '\ufeff']) {
    for (const big of [false, true]) {
      for (const text of [many, long]) assert.equal(await isHuge(await pack(wide(mark + text, big))), true, `${mark.length} ${big} ${text.length}`);
      assert.equal(await isHuge(await pack(wide(`${mark}<a>가나</a>`, big))), false);
    }
  }
  for (const head of [[60], [0xef, 0xbb], [0xff, 0xfe], [0xfe, 0xff], [0, 60], [60, 0], [32, 0]]) assert.ok(isXml(head), String(head));
  for (const head of [[0xff, 0xd8], [0x89, 0x50], [0, 1], [1, 0], [0x47, 0x49]]) assert.ok(!isXml(head), String(head));
});

test('꾸러미의 이름은 적은 방법이 달라도 같은 것으로 본다', () => {
  const same = (...names: string[]) => assert.equal(new Set(names.map(partName)).size, 1, names.join());
  same('word/media/100%25.png', 'word/media/100%.png', 'WORD/media/100%.PNG');
  same('word/media/그림 1.png', 'word/media/%EA%B7%B8%EB%A6%BC%201.png');
  same('word/media/%ff.png', 'word/media/%FF.png');
  assert.notEqual(partName('a%2525.png'), partName('a%.png'));
});

test('클립보드를 다른 프로그램이 쥐고 있으면 다시 복사해 본다', async () => {
  let held = 2;
  const put: string[] = [];
  const writeText = async (text: string) => {
    if (held-- > 0) throw new Error('쥐고 있음');
    put.push(text);
  };
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText } }, configurable: true });
  await copyText('글');
  assert.deepEqual(put, ['글']);
  held = 3;
  await assert.rejects(copyText('글'));
});

test('피벗과 애니메이션을 견주는 시험이 작은 차이도 알아본다', async () => {
  const change = async (zip: JSZip, name: string, from: string, to: string) => {
    const xml = await zip.file(name)!.async('string');
    assert.ok(xml.includes(from), from);
    return (await JSZip.loadAsync(await zip.generateAsync({ type: 'uint8array' }))).file(name, xml.replace(from, to));
  };
  const book = await JSZip.loadAsync(readFileSync('tests/fixtures/pivot.xlsx'));
  const pivots = await pivotsOf(book);
  for (const [name, from, to] of [
    ['xl/pivotCache/pivotCacheRecords1.xml', '<n v="20"/>', '<n v="21"/>'],
    ['xl/pivotCache/pivotCacheDefinition1.xml', 'ref="A1:B4"', 'ref="A1:B3"'],
    ['xl/pivotTables/pivotTable1.xml', 'subtotal="sum"', 'subtotal="count"'],
    ['xl/workbook.xml', 'cacheId="1"', 'cacheId="2"'],
  ]) assert.notDeepEqual(await pivotsOf(await change(book, name, from, to)), pivots, name);

  const deck = await JSZip.loadAsync(readFileSync('tests/fixtures/elements.pptx'));
  await addMoves(deck);
  const moves = await movesOf(deck);
  for (const [from, to] of [['p14:dur="1250"', 'p14:dur="1251"'], ['thruBlk="1"', 'thruBlk="0"'], ['advTm="3000"', 'advTm="0"'], ['dur="1500"', 'dur="500"'], ['filter="fade"', 'filter="wipe(left)"'], ['nodeType="afterEffect"', 'nodeType="withEffect"'], ['spid="2"', 'spid="3"'], ['name="Title 1"', 'name="Title 9"']]) {
    assert.notDeepEqual(await movesOf(await change(deck, 'ppt/slides/slide1.xml', from, to)), moves, from);
  }
});

test('선의 두 끝은 뒤집고 돌려도 맞고, 한쪽을 옮기면 다른 쪽은 그대로다', () => {
  const near = (a: { x: number; y: number }, b: { x: number; y: number }) => assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 1e-6, JSON.stringify([a, b]));
  const line = (shapeType: string, more: object) => ({ type: 'connector', id: 'a', x: 10, y: 20, width: 100, height: 40, shapeType, ...more }) as Line;
  assert.deepEqual(endsOf(line('straightConnector1', { flipVertical: true })), { start: { x: 10, y: 60 }, end: { x: 110, y: 20 } });
  for (const rotation of [0, 30, 90, 270]) for (const flipHorizontal of [false, true]) for (const kind of ['line', 'bentConnector3', 'curvedConnector3']) {
    const before = line(kind, { rotation, flipHorizontal });
    const after = moved(before, 'end', { x: 300, y: -40 });
    near(endsOf(after).end, { x: 300, y: -40 });
    near(endsOf(after).start, endsOf(before).start);
    // 꺾은선은 꺾이는 방향이 바뀌지 않게 각도를 지키고, 곧은 선은 각도를 없앤다.
    assert.equal(after.rotation, kind === 'line' ? 0 : rotation);
  }
  assert.deepEqual([moved(line('line', {}), 'end', { x: 200, y: 20 }).height, isLine(line('line', {})), isLine({ type: 'shape', id: 'b', x: 0, y: 0, width: 1, height: 1, shapeType: 'rect' } as Line)], [0, true, false]);
});

test('Shift 를 누르면 45도와 정사각형으로 맞춘다', () => {
  assert.deepEqual(steady({ x: 0, y: 0 }, { x: 100, y: 8 }), { x: 100, y: 0 });
  const slanted = steady({ x: 0, y: 0 }, { x: -50, y: 60 });
  assert.ok(Math.abs(slanted.x + slanted.y) < 1e-9 && slanted.y > 0);
  assert.deepEqual(dragged({ x: 100, y: 100 }, { x: 40, y: 80 }, true), { x: 40, y: 40, width: 60, height: 60 });
  assert.deepEqual(dragged({ x: 100, y: 100 }, { x: 40, y: 80 }, false), { x: 40, y: 80, width: 60, height: 20 });
});

test('도형으로 적힌 선은 선을 따라 난 띠만 눌린다', () => {
  assert.equal(strip({ width: 100, height: 0 } as Line), 'polygon(-9.0px -9.0px, 109.0px -9.0px, 109.0px 9.0px, -9.0px 9.0px)');
});

test('고를 수 있는 도형은 모두 그릴 수 있고, 이름이 겹치지 않는다', () => {
  const all = SHAPES.flatMap(([, shapes]) => shapes);
  assert.equal(new Set(all.map(([name]) => name)).size, all.length);
  for (const [name, kind] of all) {
    const made = shapeAt(kind, { x: 400, y: 300 });
    assert.deepEqual([made.x + made.width / 2, made.y + made.height / 2], [400, 300], name);
    if (made.type !== 'connector') assert.ok(evaluatePresetShape(kind, 22, 16)?.paths.length, name);
  }
  const back = shapeBetween('<bent>', { x: 90, y: 10 }, { x: 10, y: 60 }) as Line;
  assert.deepEqual([back.type, back.shapeType, back.flipHorizontal, back.shapeStyle?.connectorStartArrow, back.shapeStyle?.connectorEndArrow], ['connector', 'bentConnector3', true, 'triangle', 'triangle']);
});

test('잇달아 지우고 넣은 것은 한 줄로, 다른 사람이나 떨어진 것은 따로 보인다', () => {
  const range = (kind: string, from: number, to: number, author = '갑', more = {}) => ({ id: `${from}`, kind, from, to, author, ...more }) as RevisionRange;
  const sizes = (...ranges: RevisionRange[]) => groupRanges(ranges).map(({ length }) => length);
  assert.deepEqual(sizes(range('delete', 5, 8), range('insert', 8, 11)), [2]);
  assert.deepEqual(sizes(range('delete', 5, 8), range('insert', 8, 11, '을')), [1, 1]);
  assert.deepEqual(sizes(range('insert', 5, 8), range('insert', 10, 11)), [1, 1]);
  assert.deepEqual(sizes(range('insert', 5, 8), range('paragraphMark', 8, 8), range('insert', 10, 11)), [3]);
  assert.deepEqual(sizes(range('delete', 5, 8, '갑', { move: 'm' }), range('insert', 8, 11, '갑', { move: 'm' })), [1, 1]);
  assert.deepEqual(sizes(range('formatChange', 5, 8), range('insert', 8, 11)), [1, 1]);
  assert.deepEqual(sizes(range('formatChange', 5, 6), range('formatChange', 6, 7)), [2]);
  // 사이에 바꾸지 않은 글이 있으면 묶지 않으므로, 목록에 그 글이 끼어들지 않는다.
  assert.deepEqual(sizes(range('formatChange', 5, 6), range('formatChange', 9, 11)), [1, 1]);
  // 새로 쓴 글을 굵게 하면 글자마다 둘씩 적힌다.
  const bold = [5, 6, 7].flatMap((at) => [range('formatChange', at, at + 1), range('insert', at, at + 1)]);
  assert.deepEqual(sizes(...bold), [6]);
  assert.deepEqual(sizes(range('formatChange', 5, 6, '을'), range('insert', 5, 6)), [1, 1]);
  // 글을 없애기 전에 모양부터, 나머지는 뒤에서부터
  assert.deepEqual(inOrder(bold).map(({ kind, from }) => `${kind[0]}${from}`), ['f5', 'f6', 'f7', 'i7', 'i6', 'i5']);
});

test('수정내역의 시각은 이 프로그램이 적은 것만 분까지로 고른다', () => {
  const tag = (author: string, date: string) => `<w:ins w:id="1" w:author="${author}" w:date="${date}"><w:r/></w:ins>`;
  const local = whenOf({ dateUtc: '2026-12-31T00:50:55.422Z' }).replace(' ', 'T');
  const own = new Set(['나 & 너']);
  assert.equal(evenStamps(tag('나 &amp; 너', '2026-12-31T00:50:55.422Z'), own), tag('나 &amp; 너', `${local}:00Z`));
  const both = `<w:ins w:id="1" w:author="나 &amp; 너" w:date="2026-12-31T00:50:55.422Z" xmlns:w16du="http://x" w16du:dateUtc="2026-12-31T00:50:55.422Z"/>`;
  assert.equal(evenStamps(both, own), `<w:ins w:id="1" w:author="나 &amp; 너" w:date="${local}:00Z"/>`);
  for (const kept of [tag('남', '2026-12-31T00:50:55.422Z'), tag('나 &amp; 너', '2026-12-31T00:50:00Z')]) assert.equal(evenStamps(kept, own), kept);
  assert.equal(whenOf({ date: '2026-12-01T10:20:00Z' }), '2026-12-01 10:20');
  assert.equal(whenOf({}), '');
});

test('번호가 겹친 수정내역에만 새 번호를 준다', () => {
  const doc = (...ids: number[]) => ids.map((id) => `<w:ins w:id="${id}" w:author="갑"><w:r/></w:ins>`).join('') + '<w:bookmarkStart w:id="7"/>';
  assert.equal(separateIds(doc(0, 0, 3, 0)), doc(0, 8, 3, 9));
  assert.equal(separateIds(doc(1, 2)), doc(1, 2));
});

test('머리말과 각주의 수정내역을 센다', () => {
  const revision = (id: string) => ({ runs: [{ revision: { id, author: '갑', kind: 'insert' } }] });
  assert.equal(countOutside({ blocks: [revision('1')], sections: [{ headers: { default: { blocks: [revision('2'), revision('2')] } } }], footnotes: [{ id: 3, blocks: [revision('4')] }] }), 2);
  assert.equal(countOutside(undefined), 0);
});

test('남이 넣은 글을 기록하며 지우면 "지움"과 먼저의 "넣음"을 함께 남기고, 한 번에 되돌린다', () => {
  const stamp = { attrs: { author: { default: '' }, date: { default: null }, dateUtc: { default: null }, id: { default: '' }, move: { default: null } } };
  const words = new Schema({
    nodes: { doc: { content: 'paragraph+' }, paragraph: { content: 'inline*', attrs: { id: { default: null }, markRevision: { default: null } } }, text: { group: 'inline' }, br: { group: 'inline', inline: true, attrs: { format: { default: null } } } },
    marks: { insertion: stamp, deletion: stamp, runProperties: { attrs: { props: {} } } },
  });
  const { insertion, deletion, runProperties } = words.marks;
  const his = { author: '남', id: '7', date: '2026-12-01T10:00:00Z' };
  const props = { fontFamilyEastAsia: '바탕' };
  const doc = words.node('doc', null, [words.node('paragraph', null, [words.text('본문'), words.text('넣은글', [insertion.create(his), runProperties.create({ props })]), words.text('끝')])]);
  keepInsertions();
  keepInsertions(); // 문서를 열 때마다 불려도 한 번만 바꾼다.
  const begin = EditorState.create({ doc, plugins: [history(), trackChangesPlugin(() => '나', () => true)] });
  const after = begin.apply(begin.tr.delete(2, 7));
  const parts: unknown[] = [];
  after.doc.descendants((node) => void (node.isText && parts.push([node.text, node.marks.map(({ type, attrs }) => `${type.name}:${attrs.author ?? ''}`).sort(), node.marks.find(({ type }) => type === runProperties)?.attrs.props])));
  assert.deepEqual(parts, [
    ['본', [], undefined],
    ['문', ['deletion:나'], undefined],
    ['넣은글', ['deletion:나', 'runProperties:'], { ...props, insertion: { kind: 'insert', ...his } }],
    ['끝', ['deletion:나'], undefined],
  ]);
  let back = after;
  assert.ok(undo(after, (change) => (back = after.apply(change))));
  assert.ok(back.doc.eq(doc));

  // Backspace: 커서를 지운 글의 앞에 둔다. 이어서 친 글은 그 자리에 들어간다.
  const caret = (state: EditorState, at: number) => state.apply(state.tr.setSelection(TextSelection.create(state.doc, at)));
  const backspace = (state: EditorState) => state.apply(state.tr.delete(state.selection.from - 1, state.selection.from));
  const erased = [1, 2, 3].reduce(backspace, caret(begin, 7));
  assert.equal(erased.selection.from, 4);
  const struck = (state: EditorState) => {
    let text = '';
    state.doc.descendants((node) => void (node.isText && deletion.isInSet(node.marks) && (text += node.text)));
    return text;
  };
  assert.equal(struck(erased), '은글끝');
  assert.equal(erased.apply(erased.tr.insertText('새')).selection.from, 5);

  // 남이 넣은 글을 옮긴 것은 양쪽 모두 "지움"과 "넣음"으로, 보통 글을 옮긴 것은 그대로 둔다.
  const moved = (more: object) => {
    const move = JSON.stringify({ name: 'm' });
    const state = EditorState.create({ doc: words.node('doc', null, [words.node('paragraph', null, [words.text('옮길글', [runProperties.create({ props: more })]), words.text('붙인글')])]) });
    const { doc: made } = plainMoves(state.tr.addMark(1, 4, deletion.create({ author: '나', id: '8', move })).addMark(4, 7, insertion.create({ author: '나', id: '9', move })));
    return [made.nodeAt(1), made.nodeAt(4)].map((node) => node!.marks.find(({ type }) => type !== runProperties)!.attrs.move);
  };
  assert.deepEqual(moved({ insertion: { kind: 'insert', ...his } }), [null, null]);
  assert.deepEqual(moved({}), ['{"name":"m"}', '{"name":"m"}']);

  // 한글을 조합한 것은 한 번에 바꾼 것으로 모은다.
  const plain = EditorState.create({ doc });
  const steps = (start: EditorState, make: ((state: EditorState) => Transaction)[]) => {
    const given: Transaction[] = [];
    const end = make.reduce((state, step) => (given.push(step(state)), state.apply(given.at(-1)!)), start);
    return merged(given, start, end)?.steps.map((step) => step.toJSON());
  };
  const syllable = (from: number, to: number) => ['ㅎ', '하', '한'].map((text, i) => ({ tr }: EditorState) => tr.replaceWith(from, i ? from + 1 : to, words.text(text)));
  const only = (from: number, to: number) => [{ stepType: 'replace', from, to, slice: { content: [{ type: 'text', text: '한' }] } }];
  // 형식 선언에 없는 함수라 부품을 올리면 없어질 수 있다. 없으면 기록이 멈춘다.
  assert.equal(typeof endComposition, 'function');
  assert.deepEqual(steps(plain, syllable(3, 3)), only(3, 3));
  // 편집 칸이 이어진 글을 통째로 다시 적어도 새 글자만 남긴다.
  assert.deepEqual(steps(plain, [({ tr }) => tr.replaceWith(1, 3, words.text('본한문'))]), only(2, 2));
  // 문단을 넘겨 골라 바꿔 써도 끝 문단에 남은 글은 바뀐 것이 아니다.
  const two = EditorState.create({ doc: words.node('doc', null, [words.node('paragraph', { id: 'a' }, [words.text('앞문단')]), words.node('paragraph', { id: 'b' }, [words.text('뒷문단')])]) });
  assert.deepEqual(steps(two, [...syllable(3, 7), ({ tr }) => tr.replaceWith(1, 6, words.text('앞문한문단'))]), only(3, 7));

  // 편집 칸이 표시를 잃은 채 글을 통째로 다시 읽어도, 그대로인 글의 표시와 그 사이에 친 글자의 표시가 남는다.
  const lost = plain.tr.replaceWith(3, 6, words.text('넣새은글')).setMeta('composition', 1);
  const [repaired] = [keepMarks([lost], plain.apply(lost))!];
  assert.deepEqual([repaired.doc.nodeAt(3)!.text, repaired.doc.nodeAt(3)!.marks], ['넣새은글', doc.nodeAt(3)!.marks]);
  assert.ok(repaired.doc.textContent === '본문넣새은글끝');
  assert.equal(keepMarks([plain.tr.replaceWith(3, 6, words.text('넣새은글'))], plain), undefined);

  // 줄 나눔과 그림은 제 속성에 적힌다.
  const format = (value: object) => JSON.stringify(value);
  const mine = { author: '나', id: '8' };
  for (const first of [{ kind: 'insert', ...his }, { kind: 'moveTo', ...his, move: { name: 'm' } }]) {
    const { tr } = EditorState.create({ doc: words.node('doc', null, [words.node('paragraph', null, [words.node('br', { format: format({ revision: first }) })])]) });
    tr.addMark(1, 2, deletion.create(mine)).setNodeMarkup(1, undefined, { format: format({ revision: { kind: 'delete', ...mine } }) });
    assert.deepEqual(JSON.parse(keepInsertion(tr).doc.nodeAt(1)!.attrs.format), { revision: { kind: 'delete', ...mine }, insertion: { kind: 'insert', ...his } });
  }
});
