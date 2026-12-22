/** 사진을 알아보는 모델에 넣고 꺼내는 셈. 모델을 돌리는 일은 밖에서 한다. 사진은 점마다 빨강, 초록, 파랑, 투명도 차례다. */

export interface Photo {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface Tensor {
  data: Float32Array;
  dims: number[];
}

/** 단위는 점이다. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Face = Box & { sure: number };

/** 빛깔별로 모아 놓은 수. 모델이 배울 때 쓴 평균과 흩어진 정도로 맞춘다. */
export function planes({ data, width, height }: Photo, mean: number[], deviation: number[]): Float32Array {
  const size = width * height;
  const made = new Float32Array(size * 3);
  for (let i = 0; i < size; i++) for (let c = 0; c < 3; c++) made[c * size + i] = (data[i * 4 + c] / 255 - mean[c]) / deviation[c];
  return made;
}

// ── 얼굴 ──────────────────────────────

export const FACE_SIDE = 192;
const FACE_CELLS = 48;

/** 얼굴 모델은 사진을 48×48 칸으로 나눠, 칸마다 얼굴의 가운데와 크기를 칸에서 떨어진 만큼으로 적는다. */
export function decodeFaces(places: Float32Array, scores: Float32Array, { x, y, w }: Box, least = 0.5): Face[] {
  const faces: Face[] = [];
  const step = places.length / scores.length;
  for (const [i, score] of scores.entries()) {
    const sure = 1 / (1 + Math.exp(-score));
    if (sure < least) continue;
    const [across, down, wide, tall] = [...places.subarray(i * step, i * step + 4)].map((each) => each / FACE_SIDE);
    const [left, top] = [((i % FACE_CELLS) + 0.5) / FACE_CELLS + across - wide / 2, (Math.floor(i / FACE_CELLS) + 0.5) / FACE_CELLS + down - tall / 2];
    faces.push({ sure, x: x + left * w, y: y + top * w, w: wide * w, h: tall * w });
  }
  return faces;
}

const shared = (a: Box, b: Box): number => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
};

/** 이미 거의 다 덮인 자리인지. 일부만 덮였으면 아니다. */
export const covered = (box: Box, by: Box[]): boolean => by.some((each) => shared(box, each) > box.w * box.h * 0.8);

/** 같은 얼굴을 여러 번 찾은 것은 가장 자신 있는 하나만 남긴다. */
export function distinct<T extends Box>(boxes: T[]): T[] {
  const kept: T[] = [];
  for (const box of boxes) if (!kept.some((each) => shared(each, box) > Math.min(each.w * each.h, box.w * box.h) * 0.3)) kept.push(box);
  return kept;
}

/** 작은 얼굴도 찾게 사진을 통째로, 그리고 점점 잘게 나눠 본다. 이웃한 조각은 겹친다. */
export function looks(width: number, height: number): Box[] {
  const long = Math.max(width, height);
  const boxes: Box[] = [{ x: 0, y: 0, w: long, h: long }];
  // 아주 큰 사진에서 점처럼 작은 얼굴까지 찾느라 오래 걸리지 않게 한다.
  for (let w = long / 2; w >= Math.max(FACE_SIDE * 1.2, long / 20); w /= 2) {
    for (let y = 0; y < height - w * 0.25; y += w * 0.75) for (let x = 0; x < width - w * 0.25; x += w * 0.75) boxes.push({ x, y, w, h: w });
  }
  return boxes;
}

/** 조각의 가장자리에서 잘린 얼굴은 이웃 조각이 제대로 찾는다. */
export const whole = (face: Box, look: Box, width: number, height: number): boolean =>
  (look.x <= 0 || face.x > look.x) && (look.y <= 0 || face.y > look.y) && (look.x + look.w >= width || face.x + face.w < look.x + look.w) && (look.y + look.h >= height || face.y + face.h < look.y + look.h);

/** 모델은 눈썹에서 턱까지만 짚는다. 머리와 귀까지 덮게 넓히고 사진에 대한 비율로 바꾼다. */
export function covering({ x, y, w, h }: Box, width: number, height: number): Box {
  const [left, top] = [Math.max(0, x - w * 0.2), Math.max(0, y - h * 0.4)];
  const [right, bottom] = [Math.min(width, x + w * 1.2), Math.min(height, y + h * 1.15)];
  return { x: left / width, y: top / height, w: (right - left) / width, h: (bottom - top) / height };
}

// ── 확대 ──────────────────────────────

/** 모델이 늘리는 배수 */
export const GROWTH = 4;
/** 조각의 한 변과, 이음매가 보이지 않게 둘레를 더 보는 너비 */
const TILE = 240;
const RIM = 12;

export interface Tile {
  /** 모델에 넣을 자리 */
  from: Box;
  /** 그 가운데 쓸 자리 */
  use: Box;
}

export function tiles(width: number, height: number): Tile[] {
  const made: Tile[] = [];
  for (let y = 0; y < height; y += TILE) {
    for (let x = 0; x < width; x += TILE) {
      const use = { x, y, w: Math.min(TILE, width - x), h: Math.min(TILE, height - y) };
      const [left, top] = [Math.max(0, x - RIM), Math.max(0, y - RIM)];
      made.push({ use, from: { x: left, y: top, w: Math.min(width, x + use.w + RIM) - left, h: Math.min(height, y + use.h + RIM) - top } });
    }
  }
  return made;
}

/** 모델이 내놓은 0~1 의 수를 사진으로. */
export function pictured(values: Float32Array, width: number, height: number): Photo {
  const size = width * height;
  const data = new Uint8ClampedArray(size * 4).fill(255);
  for (let i = 0; i < size; i++) for (let c = 0; c < 3; c++) data[i * 4 + c] = values[c * size + i] * 255;
  return { data, width, height };
}
