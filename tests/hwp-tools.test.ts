import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { before, test } from 'node:test';
import init, { HwpDocument } from '@rhwp/core';
import JSZip from 'jszip';
import { join } from '../src/hwp/join.ts';
import { unpack } from '../src/hwp/package.ts';
import { pastEnd, rangesIn, readRoster } from '../src/hwp/roster.ts';
import { bodyOf } from '../src/hwp/split.ts';
import { HwpWork, type Given, type HwpAnswer, type HwpJob, type HwpKind, type Look, type Made } from '../src/hwp/work.ts';

const work = new HwpWork(HwpDocument);
const buffer = (bytes: Uint8Array): ArrayBuffer => new Uint8Array(bytes).buffer;
const given = (bytes: Uint8Array, kind: HwpKind, password = ''): Given => ({ data: buffer(bytes), kind, password });
const [HWP, HWPX] = [readFileSync('tests/fixtures/elements.hwp'), readFileSync('tests/fixtures/elements.hwpx')];

before(async () => {
  await init({ module_or_path: readFileSync('node_modules/@rhwp/core/rhwp_bg.wasm') });
  // 글자 폭은 브라우저가 재므로 어림한다.
  (globalThis as Record<string, unknown>).measureTextWidth = (font: string, text: string) => {
    const size = parseFloat(/([\d.]+)px/.exec(font)?.[1] ?? '10');
    return [...text].reduce((sum, letter) => sum + (letter > 'ÿ' ? size : size / 2), 0);
  };
});

async function made(job: HwpJob): Promise<{ files: Made[]; notes: string[]; count?: number }> {
  const answer: HwpAnswer = await work.run(job);
  assert.ok('files' in answer);
  return answer;
}

async function look(from: Given): Promise<Look> {
  const answer: HwpAnswer = await work.run({ op: 'look', from });
  assert.ok('look' in answer);
  return answer.look;
}

/** 페이지마다 적힌 글. 빈칸은 뺀다. */
function pagesOf({ data, kind }: Made): string[] {
  const doc = new HwpDocument(new Uint8Array(data));
  assert.ok(kind === 'hwp' || kind === 'hwpx');
  return Array.from({ length: doc.pageCount() }, (_, i) => (JSON.parse(doc.getPageTextLayout(i)) as { runs: { text: string }[] }).runs.map(({ text }) => text).join('').replace(/\s/g, ''));
}
const same = (bytes: Uint8Array, kind: HwpKind) => pagesOf({ data: new Uint8Array(bytes), kind });
const count = (text: string, word: string) => text.split(word).length - 1;

test('HWP와 HWPX를 서로 바꿔도 페이지와 글이 그대로다', async () => {
  for (const [bytes, from, to] of [[HWP, 'hwp', 'hwpx'], [HWPX, 'hwpx', 'hwp']] as const) {
    const { files, notes } = await made({ op: 'convert', from: given(bytes, from), to });
    assert.deepEqual(pagesOf(files[0]), same(bytes, from));
    assert.deepEqual(notes, []);
  }
});

test('합치면 문서마다 페이지, 머리말, 그림이 그대로 이어진다', async () => {
  const { files, notes } = await made({ op: 'join', from: [given(HWPX, 'hwpx'), given(HWP, 'hwp')], to: 'hwpx', restart: true });
  const pages = pagesOf(files[0]);
  const [first, second] = [same(HWPX, 'hwpx'), same(HWP, 'hwp')];
  assert.equal(pages.length, first.length + second.length);
  // 문서 끝에 두는 미주만 맨 뒤로 간다.
  const but = (text: string) => text.replace(/1\)미주내용입니다/g, '');
  assert.deepEqual(pages.map(but).map((text) => text.length), [...first, ...second].map(but).map((text) => text.length));
  assert.match(notes.join(), /미주/);
  const zip = await JSZip.loadAsync(files[0].data);
  assert.equal(Object.keys(zip.files).filter((name) => /^BinData\/./.test(name)).length, 2);
});

test('앞 문서에 없던 페이지 번호 스타일이 앞 문서에 걸리지 않는다', async () => {
  const plain = await unpack(new Uint8Array(HWPX));
  plain.header = plain.header.replace('name="쪽 번호" engName="Page Number"', 'name="다른 이름" engName="Other"');
  plain.sections[0] = plain.sections[0].replace('</hp:secPr>', '</hp:secPr><hp:ctrl><hp:pageNum pos="BOTTOM_CENTER" formatType="DIGIT" sideChar="-"/></hp:ctrl>');
  const { header } = join([plain, await unpack(new Uint8Array(HWPX))], { restart: true });
  assert.doesNotMatch(header, /name="쪽 번호"/);
  assert.match(header, /name="쪽 번호 2" engName="Page Number 2"/);
});

test('페이지마다 나눠도 빠지는 글이 없고, 머리말과 구역 모양이 따라간다', async () => {
  const total = same(HWPX, 'hwpx').length;
  const ranges = Array.from({ length: total }, (_, i): [number, number] => [i, i + 1]);
  const { files } = await made({ op: 'split', from: given(HWPX, 'hwpx'), ranges, restart: true });
  assert.equal(files.length, total);
  for (const file of files) assert.ok(pagesOf(file)[0].startsWith('머리말시험문구'), pagesOf(file)[0].slice(0, 30));
  assert.deepEqual(files.map(({ pages }) => pages![0]), ranges.map(([from]) => from + 1));
  // 뒤 조각의 제목 번호는 1부터 다시 세지 않는다.
  const heads = (texts: string[]) => texts.join('').match(/\d\.제\d장/g) ?? [];
  assert.deepEqual(heads(files.flatMap(pagesOf)), heads(same(HWPX, 'hwpx')));
});

test('표 안의 문단은 바깥 문단과 함께 센다', () => {
  const inner = '<hp:p id="1"><hp:run><hp:tbl><hp:p id="2"/><hp:p id="3" name="a>b"></hp:p></hp:tbl></hp:run></hp:p>';
  assert.deepEqual(bodyOf(`<hs:sec>${inner}<hp:p id="4"/></hs:sec>`), { head: '<hs:sec>', paragraphs: [inner, '<hp:p id="4"/>'], tail: '</hs:sec>' });
});

test('여러 말을 한꺼번에 바꾸고, 바꾼 글을 다시 바꾸지 않는다', async () => {
  const before = same(HWPX, 'hwpx').join('');
  const [a, b] = [count(before, '머리말'), count(before, '꼬리말')];
  assert.ok(a && b);
  const { files, count: changed } = await made({ op: 'replace', from: given(HWPX, 'hwpx'), pairs: [{ find: '머리말', replace: '꼬리말' }, { find: '꼬리말', replace: '머리말' }], exact: true });
  const after = pagesOf(files[0]).join('');
  assert.deepEqual([count(after, '머리말'), count(after, '꼬리말')], [b, a]);
  assert.ok(changed! >= 2);
  assert.deepEqual(await made({ op: 'replace', from: given(HWPX, 'hwpx'), pairs: [{ find: '없는 말입니다요', replace: '' }], exact: true }), { files: [], notes: [], count: 0 });
});

test('암호를 걸고, 맞는 암호로만 열고, 다른 일을 해도 암호가 남는다', async () => {
  for (const [bytes, kind] of [[HWP, 'hwp'], [HWPX, 'hwpx']] as const) {
    const { files } = await made({ op: 'lock', from: given(bytes, kind), password: '가나다1' });
    const locked = (password: string) => given(files[0].data, kind, password);
    await assert.rejects(look(locked('')), { problem: 'locked' });
    await assert.rejects(look(locked('틀림')), { problem: 'wrong' });
    const changed = await made({ op: 'replace', from: locked('가나다1'), pairs: [{ find: '시험', replace: '실험' }], exact: true });
    await assert.rejects(look(given(changed.files[0].data, kind)), { problem: 'locked' });
    const freed = await made({ op: 'unlock', from: locked('가나다1') });
    assert.deepEqual(pagesOf(freed.files[0]), same(bytes, kind));
  }
});

test('바꿀 말이 다른 말의 자리 표시에 걸리지 않는다', async () => {
  const before = same(HWPX, 'hwpx').join('');
  const { files } = await made({ op: 'replace', from: given(HWPX, 'hwpx'), pairs: [{ find: '1', replace: '7' }, { find: '시험용', replace: '연습용' }, { find: 'n', replace: 'm' }], exact: true });
  const after = pagesOf(files[0]).join('');
  assert.equal(count(after, '연습용'), count(before, '시험용'));
  assert.doesNotMatch(after, /\p{Private_Use}|N-V/u);
});

test('암호를 건 HWP 의 미리보기에 그림이 남지 않는다', async () => {
  const { files } = await made({ op: 'lock', from: given(HWP, 'hwp'), password: '가나다1' });
  const [before, after] = [HWP, files[0].data].map((data) => Buffer.from(data));
  const picture = before.subarray(before.indexOf('\x89PNG', 'latin1')).subarray(0, 64);
  assert.ok(picture.length === 64 && before.includes(picture));
  assert.ok(!after.includes(picture));
  assert.ok(after.includes('GIF89a'));
});

test('다시 연 파일에서 표 칸의 글이 빠지거나 바뀌면 저장하지 않는다', async () => {
  for (const [find, replace] of [['1행 1열', ''], ['1행 1열', '1행 9열'], ['3행 4열', '3행4열덤']]) {
    let opened = 0;
    class Spoiled extends HwpDocument {
      constructor(bytes: Uint8Array) {
        super(bytes);
        // 견줄 두 번째 문서만 망친다.
        if (++opened === 2) assert.equal(JSON.parse(this.replaceAll(find, replace, true)).count, 1);
      }
    }
    await assert.rejects(new HwpWork(Spoiled as unknown as typeof HwpDocument).run({ op: 'convert', from: given(HWPX, 'hwpx'), to: 'hwp' }), { problem: 'differs' }, `${find}→${replace}`);
  }
});

test('배포용 문서는 다루지 않는다', async () => {
  const bytes = new Uint8Array(HWP);
  bytes[Buffer.from(bytes).indexOf('HWP Document File\0') + 36] |= 4;
  await assert.rejects(look(given(bytes, 'hwp')), { problem: 'readonly' });
});

test('누름틀을 명단의 값으로 채워 한 줄에 한 부씩 만든다', async () => {
  const doc = new HwpDocument(new Uint8Array(HWPX));
  doc.insertClickHereField(0, 1, 0, '이름을 적는 곳', '', '성명', true);
  doc.insertClickHereField(0, 2, 0, '이름을 적는 곳', '', '성명', true);
  const form = given(doc.exportHwpx(), 'hwpx');
  assert.deepEqual((await look(form)).fields.map(({ name }) => name), ['성명']);
  const { files } = await made({ op: 'fill', from: form, rows: [{ 성명: '홍길동' }, { 성명: '이영희' }, { 성명: '첫 줄\r\n둘째 줄' }] });
  assert.ok(pagesOf(files.pop()!).join('').includes('첫줄둘째줄'));
  assert.deepEqual(files.map((file) => ['홍길동', '이영희'].map((name) => count(pagesOf(file).join(''), name))), [[2, 0], [0, 2]]);
});

test('작성자 정보와 메모를 지우되, 보안 프로그램의 추적 표시는 남긴다', async () => {
  const doc = new HwpDocument(new Uint8Array(HWP));
  doc.setDocumentSummary(JSON.stringify({ author: '홍길동', lastSavedBy: '이영희', title: '비밀 제목', comments: '설명|Fasoo_Trace_ID:abc=' }));
  doc.insertMemo(0, 1, 0, 2, JSON.stringify({ text: '지울 메모', author: '홍길동' }));
  const from = given(doc.exportHwp(), 'hwp');
  assert.deepEqual([(await look(from)).author, (await look(from)).memos], ['홍길동', 1]);
  const { files, notes } = await made({ op: 'clean', from, author: true, memos: true });
  const after = new HwpDocument(new Uint8Array(files[0].data));
  const { author, lastSavedBy, title, comments } = JSON.parse(after.getDocumentSummary());
  assert.deepEqual([author, lastSavedBy, title, comments, after.getMemoList()], ['', '', '', '|Fasoo_Trace_ID:abc=', '[]']);
  assert.match(notes.join(), /추적 표시.*메모 1개/);
});

test('문서에 든 그림을 그대로 꺼낸다', async () => {
  const { files } = await made({ op: 'images', from: given(HWPX, 'hwpx') });
  assert.deepEqual(files.map(({ kind }) => kind), ['png']);
  assert.deepEqual([...files[0].data.slice(1, 4)], [...Buffer.from('PNG')]);
});

test('엑셀 명단은 보이는 모양대로 읽고, 나눌 페이지는 적은 대로 읽는다', async () => {
  const roster = await readRoster(buffer(readFileSync('tests/fixtures/elements.xlsx')));
  assert.ok(roster!.names.length && roster!.rows.length);
  assert.deepEqual(rangesIn('1-3, 5, 8-', 10), [[0, 3], [4, 5], [7, 10]]);
  assert.deepEqual(rangesIn('2~20', 10), [[1, 10]]);
  assert.equal(pastEnd('1-3, 5, 8-', 10), 0);
  assert.equal(pastEnd('2~20, 4', 10), 20);
  for (const wrong of ['', '가', '3-1', '0', '11']) assert.equal(typeof rangesIn(wrong, 10), 'string', wrong);
});

test('엑셀 명단에서 이름이 겹치는 칸은 값을 고르지 않고 알린다', async () => {
  const zip = await JSZip.loadAsync(readFileSync('tests/fixtures/elements.xlsx'));
  const text = (ref: string, value: string) => `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
  const sheets = Object.keys(zip.files).filter((name) => /worksheets\/sheet\d+\.xml$/.test(name));
  const rows = `<row r="1">${text('A1', '이름')}${text('B1', '부서')}${text('AB1', '이름')}</row><row r="2">${text('A2', '김하나')}${text('B2', '법무')}${text('AB2', '이두리')}</row>`;
  for (const name of sheets) zip.file(name, `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`);
  const roster = await readRoster(await zip.generateAsync({ type: 'arraybuffer' }));
  assert.deepEqual(roster!.names, ['부서']);
  assert.deepEqual(roster!.rows, [{ 부서: '법무' }]);
  assert.deepEqual(roster!.shared, [{ name: '이름', columns: ['A', 'AB'] }]);
});
