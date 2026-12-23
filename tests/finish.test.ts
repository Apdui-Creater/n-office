import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { degrees, PDFDocument, PDFName, PDFNumber, PDFRawStream } from '@cantoo/pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { assemble, openSource } from '../src/pdf/assemble.ts';
import { depthOf, finish, numberSpot, type Finish } from '../src/pdf/finish.ts';
import { unfilter, type Encode } from '../src/pdf/shrink.ts';

async function run(doc: PDFDocument, last: Finish, encode?: Encode): Promise<Uint8Array> {
  const source = await openSource((await doc.save()).slice().buffer, 'a', '');
  const pages = doc.getPages().map((_, index) => ({ source: 0, index, turns: 0 }));
  return (await assemble([source], pages, (target) => finish(target, last, { encode }))).data;
}

/** 화면에 보이는 방향으로 읽은 글과 왼쪽 위 자리 */
async function seen(data: Uint8Array, number: number) {
  const page = await (await getDocument({ data: data.slice(), verbosity: 0 }).promise).getPage(number);
  const { width, height, transform: [a, b, c, d, e, f] } = page.getViewport({ scale: 1 });
  const { items } = await page.getTextContent();
  return {
    size: [width, height].map(Math.round),
    texts: items.flatMap((item) => {
      if (!('str' in item) || !item.str) return [];
      const [p, q, , , x, y] = item.transform;
      return [{ text: item.str, x: a * x + c * y + e, y: b * x + d * y + f, upright: a * p + c * q > 0 && Math.abs(b * p + d * q) < 0.01 }];
    }),
  };
}

test('돌아간 페이지와 잘린 페이지에도 보이는 방향으로 번호를 적는다', async () => {
  const doc = await PDFDocument.create();
  for (const turn of [0, 90, 180, 270]) {
    const page = doc.addPage([400, 600]);
    page.setCropBox(50, 30, 300, 500);
    page.setRotation(degrees(turn));
  }
  const data = await run(doc, { numbers: { texts: ['', '2', '- 3 -', '4 / 4'], place: 8, size: 10 } });
  assert.deepEqual((await seen(data, 1)).texts, []);
  for (const [number, text] of [[2, '2'], [3, '- 3 -'], [4, '4 / 4']] as const) {
    const { size, texts: [found, ...rest] } = await seen(data, number);
    assert.deepEqual(size, number % 2 ? [300, 500] : [500, 300]);
    assert.equal(rest.length, 0);
    assert.ok(found.upright && found.text === text, JSON.stringify(found));
    const room = { width: size[0], height: size[1] };
    const spot = numberSpot(8, room, { width: 0, height: 10 });
    assert.ok(found.x < spot.x && found.x > spot.x - 40, `${found.x}`);
    assert.ok(Math.abs(found.y - spot.y - 8) < 0.01, `${found.y} ${spot.y}`);
  }
});

test('보이는 방향에서 고른 만큼 여백을 자른다', async () => {
  const doc = await PDFDocument.create();
  for (const turn of [0, 90, 180, 270]) doc.addPage([400, 600]).setRotation(degrees(turn));
  const cut = { x: 0.1, y: 0.2, w: 0.5, h: 0.5 };
  const data = await run(doc, { trims: [cut, cut, cut, undefined] });
  const boxes = (await PDFDocument.load(data)).getPages().map((page) => {
    const { x, y, width, height } = page.getCropBox();
    return [x, y, width, height].map(Math.round);
  });
  assert.deepEqual(boxes, [[40, 180, 200, 300], [80, 60, 200, 300], [160, 120, 200, 300], [0, 0, 400, 600]]);
});

test('워터마크는 그림 하나를 모든 페이지가 함께 쓴다', async () => {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 5; i++) doc.addPage([400, 600]);
  const file = readFileSync('tests/fixtures/photos/10 투명.png');
  const png = file.buffer.slice(file.byteOffset, file.byteOffset + file.length) as ArrayBuffer;
  const data = await run(doc, { stamp: { png, width: 0.2, height: 0.1, opacity: 0.5, place: 'tile' } });
  const images = (await PDFDocument.load(data)).context.enumerateIndirectObjects().filter(([, object]) => object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype')) === PDFName.of('Image'));
  assert.equal(images.length, 2); // 색과 투명도
});

test('압축은 사진만 다시 만들고, 커지거나 다룰 수 없는 것은 그대로 둔다', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 600]);
  const { context } = doc;
  const noise = Uint8Array.from({ length: 100 * 100 * 3 }, (_, i) => (i * 7919) % 251);
  const image = (more: object, data: Uint8Array) =>
    PDFRawStream.of(context.obj({ Type: 'XObject', Subtype: 'Image', Width: 100, Height: 100, BitsPerComponent: 8, Filter: 'FlateDecode', Length: data.length, ...more }), data);
  const raw = deflateSync(noise, { level: 0 });
  const refs = [
    image({ ColorSpace: 'DeviceRGB' }, raw),
    image({ ColorSpace: 'DeviceGray' }, raw),
    image({ ColorSpace: 'DeviceCMYK' }, raw),
    image({ ColorSpace: 'DeviceRGB', Mask: [0, 1, 0, 1, 0, 1] }, raw),
    image({ ColorSpace: 'DeviceRGB', Name: 'Big' }, raw),
  ].map((stream) => context.register(stream));
  for (const ref of refs) page.node.newXObject('I', ref);
  const calls: string[] = [];
  const encode: Encode = async (pixels, side) => {
    calls.push('rgba' in pixels ? `${pixels.width} ${pixels.rgba.slice(0, 5).join()}` : 'jpg');
    return { data: new Uint8Array(calls.length === 3 ? 99999 : 10), width: Math.min(50, side), height: 50 };
  };
  await finish(doc, { compress: 'normal' }, { encode });
  assert.deepEqual(calls, ['100 0,138,25,255,163', '100 0,0,0,255,138', '100 0,138,25,255,163']);
  const made = refs.map((ref) => context.lookup(ref, PDFRawStream).dict);
  assert.deepEqual(made.map((dict) => dict.lookup(PDFName.of('Width'), PDFNumber).asNumber()), [50, 50, 100, 100, 100]);
  assert.equal(made[1].get(PDFName.of('ColorSpace')), PDFName.of('DeviceRGB'));
});

test('PNG 식으로 적은 줄을 푼다', () => {
  // 한 줄에 두 점, 한 점에 한 칸
  const lines = [[0, 10, 20], [1, 5, 5], [2, 1, 1], [3, 1, 1], [4, 1, 1]];
  assert.deepEqual([...unfilter(Uint8Array.from(lines.flat()), 2, 1)], [10, 20, 5, 10, 6, 11, 4, 8, 5, 9]);
});

test('담아 둔 상태와 되돌린 상태를 센다. 글과 그림 속의 글자는 세지 않는다', () => {
  const same = (content: string, least: number, last: number) => assert.deepEqual(depthOf(content), { least, last }, content);
  same('q 1 0 0 1 0 0 cm Q', 0, 0);
  same('q q Q q', 0, 2);
  same('Q Q q', 2, 1);
  same('q (Q (Q) \\) Q) Tj <51> Tj /Q gs % Q\nBT/F1 1 Tf(a)Tj ET Q', 0, 0);
  same('q BI /W 1 /H 1 ID Q Q (( Q EI Q', 0, 0);
  same('q[(Q)3(q)]TJ/a<</MCID 0>>BDC EMC Q', 0, 0);
});

test('상태를 되돌리지 않고 끝난 페이지에도 제자리에 번호를 적는다', async () => {
  for (const content of ['q 0.1 0 0 0.1 5 5 cm q 2 0 0 2 0 0 cm q', 'Q Q 0.1 0 0 0.1 0 0 cm', '0.1 0 0 0.1 0 0 cm q']) {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 600]);
    page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.stream(content)));
    const { texts: [found] } = await seen(await run(doc, { numbers: { texts: ['7'], place: 6, size: 10 } }), 1);
    const spot = numberSpot(6, { width: 400, height: 600 }, { width: 0, height: 10 });
    assert.ok(Math.abs(found.x - spot.x) < 0.01 && Math.abs(found.y - spot.y - 8) < 0.01, `${content}: ${JSON.stringify(found)}`);
  }
});
