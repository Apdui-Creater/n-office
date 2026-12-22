import './tauri.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PDFDocument, PDFName } from '@cantoo/pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { EDGE } from '../src/engines/hwp-print.ts';
import { assemble, openSource } from '../src/pdf/assemble.ts';
import { isReadOnlyHwp } from '../src/pdf/convert.ts';

test('배포용 한글 문서를 알아본다', () => {
  const data = new Uint8Array(readFileSync('tests/fixtures/elements.hwp'));
  assert.equal(isReadOnlyHwp(data), false);
  const at = Buffer.from(data).indexOf('HWP Document File\0');
  data[at + 36] |= 4;
  assert.equal(isReadOnlyHwp(data), true);
  assert.equal(isReadOnlyHwp(new Uint8Array(readFileSync('tests/fixtures/elements.hwpx'))), false);
});

/** 브라우저가 만드는 것처럼, 글자를 한 번 그리고 같은 자리에 테두리를 다시 그린 PDF */
async function bold(edge: number): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const { context } = doc;
  const font = () => {
    const shape = context.register(context.flateStream('500 0 0 0 500 700 d1 0 0 500 700 re f'));
    const meaning = context.register(context.flateStream('begincmap 1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar <41> <C5C5> endbfchar endcmap'));
    return context.register(
      context.obj({ Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 500, 700], FontMatrix: [0.001, 0, 0, 0.001, 0, 0], CharProcs: { a: shape }, Encoding: { Type: 'Encoding', Differences: [65, 'a'] }, FirstChar: 65, LastChar: 65, Widths: [500], ToUnicode: meaning }),
    );
  };
  for (let i = 0; i < 2; i++) {
    const page = doc.addPage([200, 200]);
    const content = context.register(context.flateStream('/G1 gs BT /F1 20 Tf 50 100 Td (A) Tj ET /G2 gs BT /F2 20 Tf 50 100 Td (A) Tj ET'));
    page.node.set(PDFName.of('Contents'), content);
    page.node.set(PDFName.of('Resources'), context.obj({ ExtGState: { G1: { ca: 1 }, G2: { ca: edge } }, Font: { F1: font(), F2: font() } }));
  }
  return (await doc.save()).buffer as ArrayBuffer;
}

const read = async (data: ArrayBuffer) => {
  const source = await openSource(data, '글', '', [{ title: '제1장', level: 0, page: 0 }, { title: '제1조', level: 1, page: 1 }]);
  const { data: made } = await assemble([source], [0, 1].map((index) => ({ source: 0, index, turns: 0 })));
  const doc = await getDocument({ data: made }).promise;
  const text = (await (await doc.getPage(1)).getTextContent()).items.map((item) => ('str' in item ? item.str : '')).join('');
  return { text, outline: await doc.getOutline() };
};

test('굵은 글자의 테두리는 글로 읽히지 않는다', async () => {
  assert.equal((await read(await bold(EDGE))).text, '업');
  assert.equal((await read(await bold(0.5))).text, '업업');
});

test('문서의 목차가 책갈피가 된다', async () => {
  const [chapter] = (await read(await bold(EDGE))).outline;
  assert.equal(chapter.title, '제1장');
  assert.deepEqual(chapter.items.map(({ title }) => title), ['제1조']);
});
