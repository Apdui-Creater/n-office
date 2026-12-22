import assert from 'node:assert/strict';
import { test } from 'node:test';
import { covered, covering, decodeFaces, distinct, FACE_SIDE, GROWTH, looks, pictured, planes, tiles, whole, type Photo } from '../src/ai/photo.ts';

test('사진을 빛깔별로 모으고, 모델이 내놓은 수를 다시 사진으로 만든다', () => {
  const photo: Photo = { data: Uint8ClampedArray.from([255, 0, 51, 255, 0, 255, 102, 255]), width: 2, height: 1 };
  const made = planes(photo, [0, 0, 0], [1, 1, 1]);
  assert.deepEqual([...made].map((each) => Math.round(each * 10) / 10), [1, 0, 0, 1, 0.2, 0.4]);
  assert.deepEqual(pictured(made, 2, 1), photo);
  // 0~1 을 벗어난 수는 끝값이 된다.
  assert.deepEqual([...pictured(Float32Array.from([1.2, -0.1, 0.5]), 1, 1).data], [255, 0, 128, 255]);
});

test('늘릴 조각은 사진을 빈틈없이 한 번씩 덮고 둘레를 조금 더 본다', () => {
  for (const [width, height] of [[1, 1], [240, 240], [241, 500], [1000, 37]]) {
    const seen = new Uint8Array(width * height);
    for (const { from, use } of tiles(width, height)) {
      for (let y = use.y; y < use.y + use.h; y++) for (let x = use.x; x < use.x + use.w; x++) seen[y * width + x]++;
      assert.ok(from.x >= 0 && from.y >= 0 && from.x + from.w <= width && from.y + from.h <= height);
      for (const [near, far] of [[use.x - from.x, from.x], [use.y - from.y, from.y], [from.x + from.w - use.x - use.w, width - from.x - from.w], [from.y + from.h - use.y - use.h, height - from.y - from.h]]) {
        assert.ok(near === 12 || (near < 12 && far === 0), '둘레는 사진 끝에서만 좁아진다');
      }
    }
    assert.ok(seen.every((each) => each === 1), `${width}×${height}`);
  }
  assert.equal(GROWTH, 4);
});

test('얼굴 자리를 칸에서 떨어진 만큼으로 푼다', () => {
  const cells = 48 * 48;
  const places = new Float32Array(cells * 16);
  const scores = new Float32Array(cells).fill(-9);
  const cell = 24 * 48 + 12;
  scores[cell] = 3;
  places.set([0, 0, FACE_SIDE / 4, FACE_SIDE / 2], cell * 16);
  const [face, ...others] = decodeFaces(places, scores, { x: 100, y: 50, w: 480, h: 480 });
  assert.equal(others.length, 0);
  assert.deepEqual([face.x, face.y, face.w, face.h], [100 + 125 - 60, 50 + 245 - 120, 120, 240]);
});

test('겹쳐 찾은 얼굴은 하나만 남기고, 조각 끝에서 잘린 것은 버린다', () => {
  const [a, near, far] = [{ x: 0, y: 0, w: 10, h: 10 }, { x: 3, y: 3, w: 10, h: 10 }, { x: 30, y: 0, w: 10, h: 10 }];
  assert.deepEqual(distinct([a, near, far]), [a, far]);
  const look = { x: 100, y: 0, w: 100, h: 100 };
  assert.equal(whole({ x: 95, y: 10, w: 20, h: 20 }, look, 400, 100), false);
  assert.equal(whole({ x: 190, y: 10, w: 20, h: 20 }, look, 400, 100), false);
  // 사진의 끝에 걸친 얼굴은 다른 조각에도 없다.
  assert.equal(whole({ x: 120, y: 85, w: 20, h: 20 }, look, 400, 100), true);
});

test('이미 그린 자리에 다 덮인 얼굴만 뺀다', () => {
  const face = { x: 0.2, y: 0.2, w: 0.2, h: 0.2 };
  assert.equal(covered(face, [{ x: 0.1, y: 0.1, w: 0.5, h: 0.5 }]), true);
  assert.equal(covered(face, [{ x: 0.25, y: 0.25, w: 0.05, h: 0.05 }]), false, '눈만 가렸으면 얼굴도 가린다');
});

test('얼굴은 머리까지 넓혀 가리되 사진을 벗어나지 않는다', () => {
  const { x, y, w, h } = covering({ x: 10, y: 10, w: 100, h: 100 }, 200, 400);
  assert.deepEqual([x * 200, y * 400, w * 200, h * 400].map(Math.round), [0, 0, 130, 125]);
});

test('사진을 통째로 보고 나서 나눠 보되, 아주 큰 사진도 볼 곳이 지나치게 많아지지 않는다', () => {
  assert.deepEqual(looks(200, 100), [{ x: 0, y: 0, w: 200, h: 200 }]);
  assert.ok(looks(2400, 1600).length > 20);
  assert.ok(looks(12000, 9000).length < 700);
});
