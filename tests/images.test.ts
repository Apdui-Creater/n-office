import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { detectImage, isMoving } from '../src/detect.ts';
import { DocumentError } from '../src/errors.ts';
import { between } from '../src/images/areas.ts';
import { upright } from '../src/images/tiff.ts';
import { bytes, canDraw, centered, joined, kindFor, markSpots, padded, pixels, resized } from '../src/images/edit.ts';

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

test('움직이는 사진을 가려낸다', () => {
  const read = (path: string) => readFileSync(new URL(`fixtures/${path}`, import.meta.url));
  assert.equal(isMoving(read('photos-moving/a.webp'), 'webp'), true);
  assert.equal(isMoving(read('photos-moving/a.gif'), 'gif'), true);
  assert.equal(isMoving(read('photos-moving/a.png'), 'png'), true);
  assert.equal(isMoving(read('photos/3.webp'), 'webp'), false);
  assert.equal(isMoving(read('photos-moving/still.gif'), 'gif'), false);
  assert.equal(isMoving(read(encodeURI('photos/10 투명.png')), 'png'), false);
  assert.equal(isMoving(read('photos/8.avif'), 'avif'), false);
  assert.equal(isMoving(new Uint8Array(20), 'gif'), false);
});

test('방향이 적힌 TIFF 는 바로 세운다', () => {
  // 바로 선 모습 [1 2 3 / 4 5 6] 을 방향마다 어떻게 적어 두는지
  const stored: Record<number, [number, number[]]> = {
    1: [3, [1, 2, 3, 4, 5, 6]],
    2: [3, [3, 2, 1, 6, 5, 4]],
    3: [3, [6, 5, 4, 3, 2, 1]],
    4: [3, [4, 5, 6, 1, 2, 3]],
    5: [2, [1, 4, 2, 5, 3, 6]],
    6: [2, [3, 6, 2, 5, 1, 4]],
    7: [2, [6, 3, 5, 2, 4, 1]],
    8: [2, [4, 1, 5, 2, 6, 3]],
  };
  for (const [orientation, [width, pixels]] of Object.entries(stored)) {
    const made = upright(Uint32Array.from(pixels), { width, height: 6 / width }, Number(orientation));
    assert.deepEqual([made.width, made.height, [...made.data]], [3, 2, [1, 2, 3, 4, 5, 6]], `방향 ${orientation}`);
  }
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

test('여백은 짧은 변을 기준으로 넣고 정사각형으로도 맞춘다', () => {
  assert.deepEqual(padded({ width: 200, height: 100 }, { percent: 10, square: false }), { width: 220, height: 120, x: 10, y: 10 });
  assert.deepEqual(padded({ width: 200, height: 100 }, { percent: 10, square: true }), { width: 220, height: 220, x: 10, y: 60 });
});

test('이어 붙인 사진은 틈 없이 이어지고 한계를 넘지 않는다', () => {
  const sizes = [{ width: 300, height: 200 }, { width: 150, height: 101 }, { width: 299, height: 77 }];
  const down = joined(sizes, { way: 'down', gap: 0 }, 333);
  for (const [i, { y, h }] of down.spots.entries()) assert.equal(y + h, down.spots[i + 1]?.y ?? down.height);
  assert.ok(down.spots.every(({ w }) => w === down.width) && down.height <= 333);
  const across = joined(sizes, { way: 'across', gap: 10 });
  assert.equal(across.height, 200);
  assert.equal(across.spots[1].x, 320);
  const grid = joined(sizes, { way: 'grid', gap: 0 });
  assert.deepEqual([grid.width, grid.height, grid.spots[2].x, grid.spots[2].y > 200], [600, 400, 0, true]);
  const huge = joined(Array(100).fill({ width: 6000, height: 4000 }), { way: 'grid', gap: 0 });
  assert.ok(canDraw(huge) && huge.width * huge.height <= 100_100_000);
});
