import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import JSZip from 'jszip';
import { rangeOf, readBook, type Sheet } from '../src/excel/book.ts';
import { resolve } from '../src/excel/conditions.ts';
import { paginate, place, type Grid } from '../src/excel/pages.ts';
import { BUILT_IN, shorter, show } from '../src/excel/value.ts';

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const LINKS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** 시트 하나짜리 통합 문서 */
async function book(sheet: string, { names = '', prefix = '' } = {}) {
  const zip = new JSZip();
  const tag = (xml: string) => (prefix ? xml.replace(/<(\/?)(\w)/g, `<$1${prefix}:$2`) : xml);
  const space = prefix ? `xmlns:${prefix}` : 'xmlns';
  zip.file('xl/workbook.xml', tag(`<workbook ${space}="${MAIN}" xmlns:r="${LINKS}"><sheets><sheet name="표" sheetId="1" r:id="rId1"/></sheets>${names}</workbook>`));
  zip.file('xl/_rels/workbook.xml.rels', `<Relationships><Relationship Id="rId1" Type="${LINKS}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`);
  zip.file('xl/worksheets/sheet1.xml', tag(`<worksheet ${space}="${MAIN}">${sheet}</worksheet>`));
  return readBook(await zip.generateAsync({ type: 'uint8array' }));
}

/** 너비와 높이가 고른 격자 */
const grid = (columns: number, rows: number, w = 100, h = 20): Grid => ({ x: Array.from({ length: columns + 1 }, (_, i) => i * w), y: Array.from({ length: rows + 1 }, (_, i) => i * h) });
const plain: Pick<Sheet, 'rowBreaks' | 'columnBreaks'> = { rowBreaks: [], columnBreaks: [] };
const all = (columns: number, rows: number) => ({ top: 0, left: 0, bottom: rows - 1, right: columns - 1 });

test('시험 문서에서 값, 모양, 병합, 표, 숨긴 시트를 읽는다', async () => {
  const { sheets, looks, hiddenSheets } = await readBook(readFileSync('tests/fixtures/elements.xlsx'));
  assert.deepEqual(sheets.map(({ name }) => name), ['분기 실적', '명단', '조건부 서식']);
  assert.equal(hiddenSheets, 1);
  const [first, people, rules] = sheets;
  const at = (row: number, column: number) => first.cells.find((cell) => cell.row === row && cell.column === column)!;
  assert.equal(at(1, 1).value, '2026년 분기별 실적 (시험용)');
  assert.equal(looks[at(1, 1).look].font.size, 18);
  assert.deepEqual(first.merges, [{ top: 1, left: 1, bottom: 1, right: 7 }]);
  assert.deepEqual(show(at(5, 3).value!, looks[at(5, 3).look].format, false), { text: '-35.5', color: show(-1, '0;[Red]-0', false).color });
  assert.equal(at(9, 3).runs?.map(({ text }) => text).join(''), '일부만 굵고 붉게 쓴 글');
  assert.equal(people.tables[0].style, 'TableStyleMedium2');
  assert.deepEqual(people.titleRows, [0, 0], '고정한 줄은 페이지마다 되풀이한다');
  assert.ok(rules.missing.has('values'), '계산된 값이 없는 수식을 알린다');
});

test('이름 앞에 접두어를 붙인 파일도 읽는다', async () => {
  const xml = '<sheetData><row r="2"><c r="B2" t="inlineStr"><is><t>글</t></is></c><c><v>7</v></c><c r="E2" t="b"><v>1</v></c><c r="F2" t="e"><v>#N/A</v></c></row></sheetData>';
  for (const prefix of ['', 'x']) {
    const { sheets } = await book(xml, { prefix });
    assert.deepEqual(sheets[0].cells.map(({ row, column, value }) => [row, column, value]), [[1, 1, '글'], [1, 2, 7], [1, 4, true], [1, 5, '#N/A']], prefix);
  }
});

test('인쇄 영역과 인쇄 제목을 읽는다', async () => {
  const names = `<definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">'표'!$A$1:$B$10,'표'!$D$1:$E$5</definedName><definedName name="_xlnm.Print_Titles" localSheetId="0">'표'!$A:$A,'표'!$1:$2</definedName></definedNames>`;
  const [sheet] = (await book('<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>', { names })).sheets;
  assert.deepEqual(sheet.areas, [rangeOf('A1:B10'), rangeOf('D1:E5')]);
  assert.deepEqual([sheet.titleRows, sheet.titleColumns], [[0, 1], [0, 0]]);
});

test('표시 형식대로 적는다', () => {
  const text = (value: number, pattern: string) => show(value, pattern, false).text;
  assert.equal(text(1234567.891, BUILT_IN[4]), '1,234,567.89');
  assert.equal(text(0.1234, '0.0%'), '12.3%');
  assert.equal(text(46379, BUILT_IN[14]), '2026-12-23');
  assert.equal(text(46379, 'm"월" d"일"(aaa)'), '12월 23일(수)');
  assert.equal(text(1.5, '[h]:mm'), '36:00');
  assert.equal(text(1234567, '#,##0,"천원"'), '1,235천원');
  assert.equal(text(46379, '[$-F800]dddd\\,\\ mmmm\\ dd\\,\\ yyyy'), '2026년 12월 23일 수요일');
  assert.equal(text(46379.63, '[$-F400]h:mm:ss\\ AM/PM'), '오후 3:07:12');
  const money = show(1234567, BUILT_IN[42], false);
  assert.deepEqual([money.left?.trim(), money.text.trim()], ['₩', '1,234,567'], '통화 기호는 칸의 왼쪽 끝에 둔다');
  assert.equal(show('글', '0.0', false).text, '글');
  assert.equal(shorter(3.14159265, (made) => made.length <= 5), '3.142');
  assert.equal(shorter(123456, () => false), undefined);
});

test('낮은 시트는 한 페이지, 긴 시트는 화면 비율로 나누고 제목 줄을 되풀이한다', () => {
  assert.equal(paginate(plain, all(5, 40), grid(5, 40), []).length, 1);
  const at = grid(5, 100);
  const parts = paginate({ ...plain, titleRows: [0, 0] }, all(5, 100), at, []);
  assert.ok(parts.length > 1);
  assert.deepEqual(parts[0].rows.length, 1);
  for (const part of parts.slice(1)) assert.deepEqual(part.rows[0], [0, 1]);
  // 빠지거나 두 번 나오는 줄이 없다.
  assert.deepEqual(parts.flatMap(({ rows }) => { const [from, to] = rows.at(-1)!; return Array.from({ length: to - from }, (_, i) => from + i); }), Array.from({ length: 100 }, (_, i) => i));
  for (const part of parts.slice(0, -1)) {
    const { width, height } = place(part, at);
    assert.ok(height <= (width * 9) / 16 + 1, `${width}×${height}`);
  }
});

test('넓은 시트는 옆으로 나누되, 한 장에 맞추라고 정했으면 나누지 않는다', () => {
  const at = grid(40, 10);
  const parts = paginate({ ...plain, titleColumns: [0, 0] }, all(40, 10), at, []);
  assert.ok(parts.length > 1);
  assert.deepEqual(parts[1].columns[0], [0, 1]);
  assert.equal(paginate({ ...plain, fit: { wide: 1, tall: 0 } }, all(40, 10), at, []).length, 1);
});

test('마지막 칸에서 이어 쓴 글은 마지막 페이지만 넓히고 페이지를 늘리지 않는다', () => {
  const [wide, narrow] = [grid(80, 10), grid(60, 100)];
  const [plainly, spilled] = [paginate(plain, all(33, 10), wide, []), paginate(plain, all(33, 10), wide, [], 36)];
  assert.ok(plainly.length > 1);
  assert.equal(spilled.length, plainly.length);
  assert.deepEqual(spilled.at(-1)!.columns.at(-1), [plainly.at(-1)!.columns.at(-1)![0], 37]);
  const before = paginate(plain, all(7, 100), narrow, []);
  const after = paginate(plain, all(7, 100), narrow, [], 59);
  assert.ok(after.length <= before.length);
  for (const part of after) assert.ok(part.columns.length === 1 && part.columns[0][0] === 0 && place(part, narrow).width <= 1900);
});

test('정한 자리에서 나누고, 병합한 칸과 그림은 자르지 않는다', () => {
  const at = grid(5, 100);
  const ends = (parts: ReturnType<typeof paginate>) => parts.map(({ rows }) => rows.at(-1)![1]);
  assert.deepEqual(ends(paginate({ ...plain, rowBreaks: [7] }, all(5, 20), grid(5, 20), [])), [7, 20]);
  const [cut] = ends(paginate(plain, all(5, 100), at, []));
  assert.equal(ends(paginate(plain, all(5, 100), at, [{ top: cut - 3, bottom: cut + 2, left: 0, right: 1 }]))[0], cut - 3);
});

test('숨긴 줄만 있는 시트는 페이지가 없다', () => {
  assert.deepEqual(paginate(plain, all(2, 2), { x: [0, 10, 20], y: [0, 0, 0] }, []), []);
});

test('조건부 서식을 셈한다', async () => {
  const { sheets, palette } = await readBook(readFileSync('tests/fixtures/elements.xlsx'));
  const at = resolve(sheets[2], palette);
  assert.equal(at(1, 0)?.fill?.toLowerCase(), '#f8696b');
  assert.equal(at(12, 0)?.fill?.toLowerCase(), '#63be7b');
  const bar = at(12, 1)?.bar;
  assert.ok(bar && bar.from === 0 && bar.to > 0 && bar.to < 0.5);
  assert.ok(at(1, 2)?.icon);
  assert.equal(at(1, 3)?.changes.length, 1, '0 보다 작은 값');
  assert.equal(at(6, 3), undefined);
  assert.equal(at(1, 4)?.changes[0].font.bold, true);
  assert.ok(sheets[2].missing.has('rules'), '수식으로 정한 규칙은 보여 주지 않는다고 알린다');
});
