import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { decode, findLines, inkOutside, isBlank, readLine, spaced, spansOf } from '../src/ocr/read.ts';
import type { Photo } from '../src/ai/photo.ts';
import { findRules } from '../src/ocr/rules.ts';
import { Pool } from '../src/ai/pool.ts';
import { sizesOf, toRead } from '../src/ocr/scan.ts';
import { drawHidden } from '../src/pdf/hidden.ts';

/** 흰 바탕에 검은 네모들 */
function photo(width: number, height: number, boxes: [x: number, y: number, w: number, h: number][]): Photo {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (const [x, y, w, h] of boxes) for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) data.fill(0, (j * width + i) * 4, (j * width + i) * 4 + 3);
  return { data, width, height };
}

test('글줄의 자리와 기운 각도를 찾는다', async () => {
  const [width, height] = [640, 320];
  const map = new Float32Array(width * height);
  for (let x = 100; x < 500; x++) for (let y = 0; y < 10; y++) map[(Math.round(100 + (x - 100) * 0.03) + y) * width + x] = 0.9;
  const { spots, tilt } = await findLines(photo(width, height, []), { detect: async () => ({ data: map, dims: [1, 1, height, width] }) });
  assert.equal(spots.length, 1);
  const [{ x, y, w, h }] = spots;
  assert.ok(x < 100 && x + w > 500 && y < 100 && y + h > 122, JSON.stringify(spots));
  assert.ok(Math.abs(tilt - 0.03) < 0.002, String(tilt));
});

test('글자별 점수를 글로 바꾸고, 빠진 띄어쓰기를 그림에서 채운다', () => {
  const letters = ['', '가', '나', '다', ' '];
  const steps = [1, 1, 0, 2, 0, 0, 3, 0, 1, 0, 0, 0, 2, 0, 3, 0];
  const data = new Float32Array(steps.length * 5);
  for (const [i, kind] of steps.entries()) data[i * 5 + kind] = 0.9;
  const { read, at, sure } = decode({ data, dims: [1, steps.length, 5] }, letters);
  assert.deepEqual(read, ['가', '나', '다', '가', '나', '다']);
  assert.ok(sure > 0.8);
  // 한 걸음은 20점이다. 세 번째와 네 번째 글자 사이만 넓다.
  const line = photo(320, 48, [[2, 8, 34, 32], [44, 8, 34, 32], [86, 8, 50, 32], [168, 8, 32, 32], [206, 8, 60, 32], [274, 8, 36, 32]]);
  assert.equal(spaced(read, at, steps.length, line), '가나다 가나다');
});

test('뒤집힌 글을 억지로 읽은 것처럼 자신 없는 줄은 비운다', async () => {
  const recognize = (score: number) => async () => ({ data: new Float32Array([0, score, 1 - score, 0]), dims: [1, 2, 2] });
  const read = async (score: number) => (await readLine(photo(48, 48, []), { recognize: recognize(score), letters: ['', '가'] })).text;
  assert.deepEqual([await read(0.6), await read(0.9)], ['', '가']);
  assert.ok(isBlank(photo(48, 48, [])) && !isBlank(photo(48, 48, [[10, 10, 20, 20]])));
});

test('글 밖에 사진이 있는지 잰다', () => {
  const line = { x: 10, y: 10, w: 80, h: 10 };
  assert.equal(inkOutside(photo(100, 100, [[12, 12, 70, 6]]), [line]), 0);
  assert.ok(Math.abs(inkOutside(photo(100, 100, [[12, 12, 70, 6], [20, 40, 50, 40]]), [line]) - 0.2) < 0.001);
});

test('표의 선만 찾고 짧은 획과 굵은 띠는 버린다', () => {
  const rules = findRules(photo(400, 300, [[20, 50, 360, 2], [20, 50, 2, 200], [100, 100, 30, 3], [20, 260, 360, 30]]), 70, 8);
  assert.deepEqual(rules.map(({ x1, y1, x2, y2 }) => (y1 === y2 ? 'flat' : x1 === x2 ? 'upright' : '')), ['flat', 'upright']);
});

test('비슷한 글줄은 글자 크기를 같게 맞춘다', () => {
  const line = (count: number, size: number, h: number) => ({ text: '가'.repeat(count), w: count * size, h });
  const sizes = sizesOf([line(30, 12.2, 15), line(28, 11.8, 17), line(10, 20, 25), line(31, 12, 14)]);
  assert.deepEqual(sizes, [12, 12, 20, 12]);
});

test('읽은 글을 보이지 않게, 제자리에 얹는다', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 400]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  drawHidden(page, { readings: [{ text: 'Scanned line', x: 50, y: 100, w: 120, size: 14, spans: [] }], rules: [], missed: [], poor: false, bare: true, tilt: 0, width: 300, height: 400 }, { font, known: new Set(font.getCharacterSet()), check: () => undefined });
  const made = await getDocument({ data: await doc.save(), verbosity: 0, standardFontDataUrl: 'node_modules/pdfjs-dist/standard_fonts/' }).promise;
  const { items } = await (await made.getPage(1)).getTextContent();
  const [item] = items.filter((each) => 'str' in each && each.str.trim());
  assert.ok('str' in item);
  assert.equal(item.str, 'Scanned line');
  assert.ok(Math.abs(item.transform[4] - 50) < 0.1 && Math.abs(item.transform[5] - 300) < 0.1 && Math.abs(item.width - 120) < 0.5);
});

test('글과 스캔한 그림이 섞인 페이지에서는 아직 글이 없는 큰 그림만 읽는다', async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const picture = await doc.embedPng(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
  const words = 'This paragraph is ordinary text that can already be found and copied. '.repeat(2);
  const page = (draw: (page: ReturnType<typeof doc.addPage>) => void) => draw(doc.addPage([400, 600]));
  const body = (on: ReturnType<typeof doc.addPage>) => on.drawText(words, { x: 20, y: 560, size: 5, font });
  // 스캔뿐인 페이지, 섞인 페이지, 띠로 나눈 그림, 이미 읽어 둔 그림, 작은 로고
  page((on) => on.drawImage(picture, { x: 0, y: 0, width: 400, height: 600 }));
  page((on) => (body(on), on.drawImage(picture, { x: 50, y: 100, width: 300, height: 200 })));
  page((on) => (body(on), [0, 1, 2, 3].forEach((i) => on.drawImage(picture, { x: 50, y: 100 + i * 30, width: 300, height: 30 }))));
  page((on) => (body(on), on.drawImage(picture, { x: 50, y: 100, width: 300, height: 200 }), on.drawText(words, { x: 60, y: 200, size: 4, font })));
  page((on) => (body(on), on.drawImage(picture, { x: 20, y: 20, width: 60, height: 60 })));
  const made = await getDocument({ data: await doc.save(), verbosity: 0, standardFontDataUrl: 'node_modules/pdfjs-dist/standard_fonts/' }).promise;
  const found = await Promise.all([1, 2, 3, 4, 5].map(async (n) => toRead(await made.getPage(n))));
  assert.deepEqual(found, ['whole', [{ x: 50, y: 100, w: 300, h: 200 }], [{ x: 50, y: 100, w: 300, h: 120 }], [], []]);
});

test('끝난 일은 그만두기 신호에 매달려 있지 않는다', async () => {
  const stop = new AbortController();
  let held = 0;
  const { addEventListener, removeEventListener } = stop.signal;
  stop.signal.addEventListener = (...args: Parameters<typeof addEventListener>) => (held++, addEventListener.apply(stop.signal, args));
  stop.signal.removeEventListener = (...args: Parameters<typeof removeEventListener>) => (held--, removeEventListener.apply(stop.signal, args));
  const worker = { postMessage: (job: number) => queueMicrotask(() => worker.onmessage({ data: job * 2 })), terminate() {} } as unknown as Worker & { onmessage(event: { data: number }): void };
  const pool = new Pool<number, number>(() => worker, stop.signal, 1);
  assert.deepEqual(await Promise.all([1, 2, 3].map((job) => pool.ask(job, []))), [2, 4, 6]);
  assert.equal(held, 1); // 모두 닫으려고 만들 때 단 것 하나
});

test('글자마다의 자리는 앞의 빈칸에 끌려가지 않고 글자를 모두 담는다', () => {
  // 폭 100, 높이 20 인 줄에 글자 네 개: 0~18, 20~38, 50~68, 70~88
  const [width, height] = [100, 20];
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const ink = [[0, 18], [20, 38], [50, 68], [70, 88]];
  for (const [from, to] of ink) for (let x = from; x < to; x++) for (let y = 4; y < 16; y++) data.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
  // 모델이 알려 준 자리가 가운데에서 조금씩 어긋나 있다.
  const spans = spansOf(['성', '명', ' ', '홍', '길'], [12, 26, 44, 62, 76], 100, { data, width, height });
  for (const [i, at] of [0, 1, 3, 4].entries()) assert.ok(spans[at][0] * width <= ink[i][0] && spans[at][1] * width >= ink[i][1], `${at}: ${spans[at]}`);
});
