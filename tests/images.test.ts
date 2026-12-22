import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { detectImage } from '../src/detect.ts';
import { DocumentError } from '../src/errors.ts';
import { between } from '../src/images/areas.ts';
import { bytes, centered, kindFor, markSpots, pixels, resized } from '../src/images/edit.ts';

const PHOTOS = new URL('fixtures/photos/', import.meta.url);

test('사진 형식은 이름이 아니라 내용으로 가린다', () => {
  const kinds = Object.fromEntries(readdirSync(PHOTOS).map((name) => [name.normalize(), detectImage(readFileSync(new URL(encodeURIComponent(name), PHOTOS)))]));
  assert.deepEqual(kinds, {
    '1.jpg': 'jpg',
    '10 투명.png': 'png',
    '2 세로.jpg': 'jpg',
    '3.webp': 'webp',
    '4.bmp': 'bmp',
    '5.tif': 'tiff',
    '6.gif': 'gif',
    '7.svg': 'svg',
    '8.avif': 'avif',
    '9 손상.jpg': 'jpg',
  });
});

test('문서와 글은 사진으로 보지 않고, HEIC 는 까닭을 알려 준다', () => {
  const text = (s: string) => new TextEncoder().encode(s);
  for (const name of ['hwp', 'hwpx', 'pptx', 'docx', 'pdf']) {
    assert.equal(detectImage(readFileSync(new URL(`fixtures/elements.${name}`, import.meta.url))), undefined);
  }
  assert.equal(detectImage(text('BM 회의록입니다. 오늘은 세 가지를 정했습니다.')), undefined);
  assert.equal(detectImage(text('<html><body>svg</body></html>')), undefined);
  assert.equal(detectImage(new Uint8Array()), undefined);
  assert.throws(() => detectImage(text('\0\0\0\x18ftypheic\0\0\0\0')), DocumentError);
});

test('크기 조절은 비율을 지키고 상자 안에 맞춘다', () => {
  const photo = { width: 4000, height: 3000 };
  assert.deepEqual(resized(photo, { by: 'percent', percent: 25 }), { width: 1000, height: 750 });
  assert.deepEqual(resized(photo, { by: 'box', width: 800, keep: true }), { width: 800, height: 600 });
  assert.deepEqual(resized(photo, { by: 'box', width: 800, height: 300, keep: true }), { width: 400, height: 300 });
  assert.deepEqual(resized(photo, { by: 'box', width: 800, height: 300, keep: false }), { width: 800, height: 300 });
  assert.deepEqual(resized({ width: 3, height: 1000 }, { by: 'percent', percent: 10 }), { width: 1, height: 100 });
});

test('자를 곳은 사진 밖으로 나가지 않고 적어도 1픽셀이다', () => {
  const photo = { width: 100, height: 50 };
  assert.deepEqual(pixels({ x: 0.1, y: 0.2, w: 0.5, h: 0.5 }, photo), { x: 10, y: 10, w: 50, h: 25 });
  assert.deepEqual(pixels({ x: 0.9, y: 0.9, w: 0.5, h: 0.5 }, photo), { x: 90, y: 45, w: 10, h: 5 });
  assert.deepEqual(pixels({ x: 1, y: 1, w: 0, h: 0 }, photo), { x: 99, y: 49, w: 1, h: 1 });
  const { x, y, w, h } = pixels(centered(1, photo), photo);
  assert.deepEqual([x, y, w, h], [25, 0, 50, 50]);
});

test('비율을 정한 네모는 어느 쪽으로 끌어도 모양을 지키고 사진 안에 있다', () => {
  for (const to of [{ x: 0.9, y: 0.6 }, { x: 0.1, y: 0.1 }, { x: 1, y: 0 }, { x: 0, y: 1 }]) {
    const { x, y, w, h } = between({ x: 0.5, y: 0.5 }, to, 1.5);
    assert.ok(Math.abs(w / h - 1.5) < 1e-9);
    assert.ok(x >= 0 && y >= 0 && x + w <= 1 + 1e-9 && y + h <= 1 + 1e-9);
  }
});

test('워터마크 자리', () => {
  const canvas = { width: 1000, height: 500 };
  const mark = { width: 200, height: 50 };
  assert.deepEqual(markSpots(0, canvas, mark), [{ x: 15, y: 15 }]);
  assert.deepEqual(markSpots(4, canvas, mark), [{ x: 400, y: 225 }]);
  assert.deepEqual(markSpots(8, canvas, mark), [{ x: 785, y: 435 }]);
  assert.ok(markSpots('tile', canvas, mark).length > 6);
});

test('쓸 수 없는 형식은 PNG 로 저장하고 용량은 알맞은 단위로 적는다', () => {
  assert.deepEqual([kindFor('jpg', undefined), kindFor('avif', undefined), kindFor('avif', 'webp')], ['jpg', 'png', 'webp']);
  assert.deepEqual([bytes(10), bytes(150 * 1024), bytes(2.5 * 1024 * 1024)], ['1KB', '150KB', '2.5MB']);
});
