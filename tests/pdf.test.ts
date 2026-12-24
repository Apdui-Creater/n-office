import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { decodePDFRawStream, degrees, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFInvalidObject, PDFName, PDFNumber, PDFOperator, PDFOperatorNames, PDFRawStream, PDFRef, PDFString, StandardFonts } from '@cantoo/pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { assemble, openSource, type PageRef } from '../src/pdf/assemble.ts';
import { every, moved, ranges } from '../src/pdf/order.ts';
import { place } from '../src/pdf/paper.ts';
import { orientationOf, photoPdf, withoutInfo } from '../src/pdf/photos.ts';
import { SECRETS, sensitivePdf, SHOWN, traces } from './secrets.ts';

/** 페이지마다 "이름 번호" 라고 적힌 PDF. 모든 페이지에 다음 페이지로 가는 링크와 양식 칸이 있다. */
async function sample(name: string, count: number, turn = 0): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = Array.from({ length: count }, () => doc.addPage([300, 400]));
  const form = doc.getForm();
  for (const [i, page] of pages.entries()) {
    page.drawText(`${name} ${i + 1}`, { x: 40, y: 300, size: 24, font });
    if (turn) page.setRotation(degrees(turn));
    const field = form.createTextField(`field${i + 1}`);
    field.setText(`${name} value ${i + 1}`);
    field.addToPage(page, { x: 40, y: 200, width: 120, height: 20 });
    const link = doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 50, 50], Dest: [pages[(i + 1) % count].ref, 'Fit'] });
    page.node.addAnnot(doc.context.register(link));
  }
  const root = doc.context.nextRef();
  const items = pages.map(() => doc.context.nextRef());
  for (const [i, ref] of items.entries()) {
    const item = doc.context.obj({ Parent: root, Dest: [pages[i].ref, 'Fit'] });
    item.set(PDFName.of('Title'), PDFString.of(`${name} mark ${i + 1}`));
    if (items[i + 1]) item.set(PDFName.of('Next'), items[i + 1]);
    if (i) item.set(PDFName.of('Prev'), items[i - 1]);
    doc.context.assign(ref, item);
  }
  doc.context.assign(root, doc.context.obj({ First: items[0], Last: items[count - 1], Count: count }));
  doc.catalog.set(PDFName.of('Outlines'), root);
  return (await doc.save()).slice().buffer;
}

async function make(files: [string, ArrayBuffer][], pages: [source: number, index: number, turns?: number][]) {
  const sources = await Promise.all(files.map(([name, data]) => openSource(data.slice(0), name, '')));
  return assemble(sources, pages.map(([source, index, turns = 0]): PageRef => ({ source, index, turns })));
}

/** 만든 파일을 다른 프로그램(PDF.js)으로 읽어 본다. */
async function read(data: Uint8Array, password = '') {
  const doc = await getDocument({ data: data.slice(), password, verbosity: 0 }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const { items } = await page.getTextContent();
    const annotations = await page.getAnnotations();
    const links = [];
    for (const { subtype, dest } of annotations) if (subtype === 'Link' && Array.isArray(dest)) links.push((await doc.getPageIndex(dest[0])) + 1);
    pages.push({
      text: items.map((item) => ('str' in item ? item.str : '')).join(''),
      rotate: page.rotate,
      links,
      fields: annotations.filter(({ subtype }) => subtype === 'Widget').map(({ fieldName, fieldValue }) => `${fieldName}=${fieldValue}`),
    });
  }
  const outline = (await doc.getOutline()) ?? [];
  await doc.loadingTask.destroy();
  return { pages, outline };
}

test('PDF 를 고른 순서와 방향으로 모은다', async () => {
  const { data } = await make([['가.pdf', await sample('A', 3)], ['나.pdf', await sample('B', 2, 90)]], [[1, 1, 1], [0, 2], [0, 0, 3], [1, 0]]);
  const { pages, outline } = await read(data);
  assert.deepEqual(pages.map(({ text }) => text), ['B 2', 'A 3', 'A 1', 'B 1']);
  assert.deepEqual(pages.map(({ rotate }) => rotate), [180, 0, 270, 90]);
  // 여러 파일이면 파일마다 책갈피를 하나 두고 그 아래에 원래 것을 넣는다.
  assert.deepEqual(outline.map(({ title, items }) => [title, items.map((item: { title: string }) => item.title)]), [
    ['나.pdf', ['B mark 1', 'B mark 2']],
    ['가.pdf', ['A mark 1', 'A mark 3']],
  ]);
});

test('링크는 새 자리를 가리키고, 뺀 페이지로 가던 링크는 없앤다', async () => {
  const { data } = await make([['가.pdf', await sample('A', 4)]], [[0, 3], [0, 0], [0, 1]]);
  assert.deepEqual((await read(data)).pages.map(({ links }) => links), [[2], [3], []]);
});

test('같은 이름의 양식 칸이 있는 파일을 합쳐도 값이 섞이지 않는다', async () => {
  const { data } = await make([['가.pdf', await sample('A', 1)], ['나.pdf', await sample('B', 1)]], [[0, 0], [1, 0]]);
  const fields = (await read(data)).pages.map((page) => page.fields[0]);
  assert.deepEqual(fields.map((field) => field.split('=')[1]), ['A value 1', 'B value 1']);
  assert.notEqual(fields[0].split('=')[0], fields[1].split('=')[0]);
});

test('뺀 페이지의 내용은 새 파일에 남지 않는다', async () => {
  const { data } = await make([['가.pdf', await sample('A', 3)]], [[0, 0]]);
  const doc = await PDFDocument.load(data);
  const all = doc.context.enumerateIndirectObjects().map(([, object]) => object.toString()).join('\n');
  const written = (text: string) => all.includes(PDFHexString.fromText(text).toString()) || all.includes(PDFString.of(text).toString());
  assert.ok(written('A value 1') && written('A mark 1'));
  assert.ok(!written('A value 2') && !written('A mark 2'));
  assert.equal(doc.getPageCount(), 1);
});

test('그림 목록을 함께 쓰는 문서에서 뺀 페이지의 그림과 글꼴은 옮기지 않는다', async () => {
  const doc = await PDFDocument.create();
  const { context } = doc;
  const stream = (text: string, dict = {}) => context.register(context.flateStream(text, dict));
  const image = (mark: string) => context.register(context.stream(mark, { Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, BitsPerComponent: 8, ColorSpace: 'DeviceGray' }));
  const form = { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 9, 9] };
  const shared = context.nextRef();
  const [first, second, third] = ['q /Gs1 gs /Im1 Do /Fm1 Do /Fm#32 Do Q', 'q /Im2 Do Q', 'q /Im3 Do Q'].map((text) => {
    const page = doc.addPage([100, 100]);
    page.node.set(PDFName.of('Contents'), stream(text));
    page.node.set(PDFName.of('Resources'), shared);
    return page;
  });
  assert.ok(first && second && third);
  context.assign(
    shared,
    context.obj({
      XObject: {
        Im1: image('IMAGE-1'),
        Im2: image('IMAGE-2'),
        Im3: image('IMAGE-3'),
        Im4: image('IMAGE-4'),
        Im5: image('IMAGE-5'),
        Im6: image('IMAGE-6'),
        Fm1: stream('/Im4 Do', form), // 제 목록이 없어 페이지의 목록을 쓴다
        Fm2: stream('/Im5 Do', { ...form, Resources: shared }),
      },
      ExtGState: { Gs1: { SMask: { S: 'Luminosity', G: stream('/Im6 Do', form) } } },
    }),
  );
  const file = (await doc.save()).slice().buffer;
  const marks = async (...pages: number[]) => {
    const { data } = await make([['가.pdf', file]], pages.map((index) => [0, index]));
    const { context } = await PDFDocument.load(data);
    const all = context.enumerateIndirectObjects().map(([, object]) => (object instanceof PDFRawStream ? new TextDecoder('latin1').decode(object.contents) : ''));
    return [...all.join().matchAll(/IMAGE-(\d)/g)].map(([, number]) => number).sort().join('');
  };
  assert.equal(await marks(0), '1456');
  assert.equal(await marks(1), '2');
  assert.equal(await marks(2, 1), '23');
  assert.equal(await marks(0, 1, 2), '123456');
});

test('한 페이지를 여러 번 나누어 만들어도 서로 섞이지 않는다', async () => {
  const sources = [await openSource(readFileSync(new URL('fixtures/elements.pdf', import.meta.url)).slice().buffer, '가', '')];
  const all = (await read((await assemble(sources, Array.from({ length: 6 }, (_, index) => ({ source: 0, index, turns: 0 })))).data)).pages;
  for (const index of [0, 5, 0]) {
    const { pages } = await read((await assemble(sources, [{ source: 0, index, turns: 0 }])).data);
    assert.deepEqual(pages.map(({ text }) => text), [all[index].text]);
  }
});

test('나눌 범위를 읽는다', () => {
  const read = (text: string) => {
    const found = ranges(text, 10);
    return typeof found === 'string' ? found : found.map(({ range }) => range);
  };
  assert.deepEqual(read('1-3, 5 ,8-'), [[1, 3], [5, 5], [8, 10]]);
  assert.deepEqual(read('2~4\n9–10'), [[2, 4], [9, 10]]);
  assert.match(read('') as string, /적어 주세요/);
  assert.match(read('3-11') as string, /1부터 10까지/);
  assert.match(read('0') as string, /1부터 10까지/);
  assert.match(read('5-2') as string, /앞 숫자가 더 큽니다/);
  assert.match(read('셋') as string, /읽을 수 없습니다/);
  assert.deepEqual(every(4, 10).map(({ at }) => at.length), [4, 4, 2]);
  assert.deepEqual(every(4, 10).at(-1)!.range, [9, 10]);
});

test('고른 것은 순서를 지킨 채 함께 옮겨진다', () => {
  const move = (chosen: string, to: number) => moved([...'ABCDEF'], new Set(chosen), to).join('');
  assert.equal(move('BE', 0), 'BEACDF');
  assert.equal(move('BE', 6), 'ACDFBE');
  assert.equal(move('BE', 3), 'ACBEDF');
  assert.equal(move('B', 1), 'ABCDEF');
});

test('규칙에 어긋난 글꼴 정보도 가리키는 번호를 고쳐 옮긴다', async () => {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 5; i++) doc.addPage([200, 200]);
  const page = doc.addPage([200, 200]);
  const target = doc.context.register(PDFString.of('target'));
  const broken = doc.context.nextRef();
  const text = `<</Type /Font /BaseFont /A+Arial,Unicode MS /Next ${target.toString()} /Width 1.5 >>`;
  doc.context.assign(broken, PDFInvalidObject.of(new TextEncoder().encode(text)));
  page.node.setFontDictionary(PDFName.of('F9'), broken);
  page.pushOperators(PDFOperator.of(PDFOperatorNames.SetFontAndSize, [PDFName.of('F9'), PDFNumber.of(12)]));
  const made = await make([['a', (await doc.save({ useObjectStreams: false })).slice().buffer]], [[0, 5]]);
  const out = Buffer.from(made.data).toString('latin1');
  const [, number] = out.match(/Arial,Unicode MS \/Next (\d+) 0 R \/Width 1.5/) ?? [];
  assert.ok(number && number !== String(target.objectNumber));
  const found = (await PDFDocument.load(made.data)).context.lookup(PDFRef.of(Number(number)));
  assert.ok(found instanceof PDFString && found.asString() === 'target');
});

test('사진을 용지에 놓는다', () => {
  const photo = { width: 960, height: 480 };
  const own = place(photo, { size: 'photo', way: 'auto', margin: 0 });
  assert.deepEqual([own.width, own.height, own.w, own.h], [720, 360, 720, 360]);
  const a4 = place(photo, { size: 'a4', way: 'auto', margin: 10 });
  assert.ok(a4.width > a4.height && Math.abs(a4.x - 28.35) < 0.1 && Math.abs(a4.w / a4.h - 2) < 1e-9);
  assert.ok(place(photo, { size: 'a4', way: 'tall', margin: 0 }).height > 800);
  assert.ok(place({ width: 40000, height: 10 }, { size: 'photo', way: 'auto', margin: 20 }).width <= 14400);
});

test('휴대폰으로 돌려 찍은 사진을 다시 압축하지 않고 PDF 로 만든다', async () => {
  const jpg = readFileSync('tests/fixtures/photos/2 세로.jpg');
  const png = readFileSync('tests/fixtures/photos/10 투명.png');
  const way = orientationOf(jpg);
  assert.ok(way > 1);
  const bytes = (file: Buffer) => file.buffer.slice(file.byteOffset, file.byteOffset + file.length) as ArrayBuffer;
  // 모션 포토는 사진 뒤에 영상이 붙어 있다.
  const album = await photoPdf([{ data: bytes(Buffer.concat([jpg, Buffer.from('ftypmp42 영상')])), kind: 'jpg', size: { width: 800, height: 1200 } }, { data: bytes(png), kind: 'png', size: { width: 100, height: 100 } }], { size: 'photo', way: 'auto', margin: 0 });
  const made = await make([['album', album]], [[0, 1], [0, 0]]);
  const out = Buffer.from(made.data);
  // 그림 자료는 한 바이트도 다르지 않고, 찍은 정보는 없다.
  assert.ok(out.includes(jpg.subarray(jpg.indexOf(Buffer.from([0xff, 0xdb])))));
  assert.ok(jpg.includes('Exif') && !out.includes('Exif') && !out.includes('ftypmp42'));
  assert.deepEqual(Buffer.from(withoutInfo(Buffer.concat([jpg, jpg]))), Buffer.from(withoutInfo(jpg)));
  const doc = await PDFDocument.load(made.data);
  assert.deepEqual(doc.getPages().map((page) => Math.round(page.getWidth())), [75, 600]);
  assert.equal(orientationOf(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 20, 0x45, 0x78, 0x69, 0x66])), 1);
});

/** 화면에서는 칠한 그림이 가린 페이지를 대신한다. 여기서는 빈 그림을 쓴다. */
async function blank(): Promise<Awaited<ReturnType<typeof openSource>>> {
  const png = new Uint8Array(readFileSync(new URL('fixtures/photos/10 투명.png', import.meta.url))).buffer;
  const sheet = { width: 600, height: 800 };
  const cover = await openSource(await photoPdf([{ data: png, kind: 'png', size: sheet, sheet }], { size: 'photo', way: 'auto', margin: 0 }), '', '');
  cover.cover = true;
  return cover;
}

test('가린 페이지에 있던 번호는 파일 어디에도 남지 않는다', async () => {
  const data = await sensitivePdf();
  // 뒤지는 방법이 모든 자리의 번호를 찾아내는지부터 본다.
  assert.deepEqual(await traces(data), Object.keys(SECRETS));
  const source = await openSource(data.slice().buffer, '가.pdf', '');
  const cover = await blank();
  const made = await assemble([source, cover], [{ source: 1, index: 0, turns: 0 }, { source: 0, index: 1, turns: 0 }]);
  assert.deepEqual(await traces(made.data), []);
  const { pages, outline } = await read(made.data);
  assert.deepEqual(pages.map(({ text }) => text), ['', SHOWN[1]]);
  assert.deepEqual([pages[0].fields, pages[0].links, outline], [[], [], []]);
  assert.deepEqual(made.losses, ['attachment']);
});

/** 그 페이지에서 이어지는 모든 스트림의 푼 내용. 다른 페이지로 가는 길은 따라가지 않는다. */
function streamsOf(doc: PDFDocument, page: number): Set<string> {
  const found = new Set<string>();
  const seen = new Set<unknown>();
  const { node } = doc.getPage(page);
  const visit = (object: unknown): void => {
    const real = object instanceof PDFRef ? doc.context.lookup(object) : object;
    if (!real || seen.has(real)) return;
    seen.add(real);
    if (real instanceof PDFRawStream) {
      try {
        found.add(Buffer.from(decodePDFRawStream(real).decode()).toString('latin1'));
      } catch {
        found.add(Buffer.from(real.getContents()).toString('latin1'));
      }
      visit(real.dict);
    } else if (real instanceof PDFDict) {
      if (real !== node && real.get(PDFName.of('Type')) === PDFName.of('Page')) return;
      for (const [key, value] of real.entries()) if (key !== PDFName.of('Parent')) visit(value);
    } else if (real instanceof PDFArray) real.asArray().forEach(visit);
  };
  visit(node);
  return found;
}

// 글자를 번호로 바꿔 적어 바이트로는 찾을 수 없는 파일들. 그래서 글을 뽑아 보고, 가린 페이지에만 쓰인 부품이 남았는지도 본다.
for (const [name, maker, password] of [
  ['browser.pdf', '웹 브라우저', ''],
  ['office.pdf', 'LibreOffice', ''],
  ['report.pdf', '보고서 프로그램(ReportLab)', ''],
  ['locked.pdf', '암호가 걸린 파일', '1234'],
]) {
  test(`가린 페이지의 내용이 남지 않는다: ${maker}`, async () => {
    const data = new Uint8Array(readFileSync(new URL(`fixtures/makers/${name}`, import.meta.url)));
    const secret = /1234567|567890|2456789|홍길동/;
    const textOf = async (bytes: Uint8Array) => (await read(bytes.slice(), password)).pages.map(({ text }) => text.replace(/\s/g, ''));
    const before = await textOf(data);
    assert.match(before[0], secret);
    const source = await openSource(data.slice().buffer, name, password);
    const whole = await PDFDocument.load(data, { password });
    const shared = streamsOf(whole, 1);
    const own = [...streamsOf(whole, 0)].filter((stream) => stream.length > 40 && !shared.has(stream));
    assert.ok(own.length);
    const { data: made } = await assemble([source, await blank()], [{ source: 1, index: 0, turns: 0 }, { source: 0, index: 1, turns: 0 }]);
    assert.deepEqual(await textOf(made), ['', before[1]]);
    const doc = await PDFDocument.load(made);
    const left = doc.context.enumerateIndirectObjects().map(([, object]) => {
      if (!(object instanceof PDFRawStream)) return object.toString();
      try {
        return Buffer.from(decodePDFRawStream(object).decode()).toString('latin1');
      } catch {
        return Buffer.from(object.getContents()).toString('latin1');
      }
    });
    assert.deepEqual(own.filter((stream) => left.includes(stream)).length, 0);
    assert.deepEqual(await traces(made), []);
    assert.ok(!left.some((part) => /1234567|567890|2456789/.test(part)));
  });
}
