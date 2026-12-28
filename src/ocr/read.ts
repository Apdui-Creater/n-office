/** 스캔한 페이지에서 글자를 읽는다. 모델을 돌리는 일은 밖에서 넣어 준다. */

import type { Photo, Tensor } from '../ai/photo.ts';

export interface Models {
  /** 글자가 있을 만한 자리의 지도. 들어간 그림과 크기가 같다. */
  detect(input: Tensor): Promise<Tensor>;
  /** 글줄 하나를 왼쪽부터 훑은 글자별 점수 [1, 걸음, 글자 수] */
  recognize(input: Tensor): Promise<Tensor>;
  /** 첫 자리는 빈칸표(blank), 끝은 띄어쓰기 */
  letters: string[];
}

export interface Spot {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 줄의 폭에 대한 비율 */
export type Span = [left: number, right: number];

export interface Found {
  spots: Spot[];
  /** 페이지가 오른쪽 아래로 기운 각도(라디안) */
  tilt: number;
}

const ON = 0.3;
const GOOD = 0.4;
export const LINE = 48;
/** 깨끗한 줄은 0.9를 넘는다. 이보다 낮으면 이름이나 숫자가 틀리기 쉽고, 뒤집힌 글은 0.62를 넘지 않는다. */
const SURE = 0.85;
/** 세 글자까지는 깨끗해도 점수가 낮을 때가 많다. */
const SHORT = 0.65;

/** 모델에 넣을 글줄 그림의 폭. 높이는 LINE 이다. */
export const widthOf = ({ w, h }: Spot): number => Math.min(3200, Math.max(16, Math.round((w / h) * LINE)));

/** 자신이 없는 글은 비운다. 얼룩이나 도장을 글로 읽은 것이 많다. spans 는 글자마다의 왼쪽 끝과 오른쪽 끝이다. */
export async function readLine(photo: Photo, { recognize, letters }: Pick<Models, 'recognize' | 'letters'>): Promise<{ text: string; sure: number; spans: Span[] }> {
  const { read, at, steps, sure } = decode(await recognize(tensor(photo, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5])), letters);
  if (sure <= (read.length > 3 ? SURE : SHORT)) return { text: '', sure, spans: [] };
  const pieces = spacing(read, at, steps, photo).map((piece) => piece.normalize('NFC'));
  const whole = pieces.join('');
  const text = whole.trim();
  const from = whole.length - whole.trimStart().length;
  const ends = spansOf(read, at, steps, photo);
  return { text, sure, spans: pieces.flatMap((piece, i) => Array.from({ length: piece.length }, () => ends[i])).slice(from, from + text.length) };
}

/** 그림의 폭과 높이는 32의 배수여야 한다. */
export async function findLines(photo: Photo, { detect }: Pick<Models, 'detect'>): Promise<Found> {
  const { width, height } = photo;
  const { data } = await detect(tensor(photo, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]));
  const seen = new Uint8Array(width * height);
  const spots: Spot[] = [];
  const tilts: { angle: number; w: number }[] = [];
  const queue = new Int32Array(width * height);
  for (let start = 0; start < seen.length; start++) {
    if (seen[start] || data[start] < ON) continue;
    seen[start] = 1;
    let [head, tail, sum] = [0, 1, 0];
    queue[0] = start;
    let [x1, x2, y1, y2] = [width, 0, height, 0];
    let [sx, sy, sxx, sxy] = [0, 0, 0, 0];
    while (head < tail) {
      const at = queue[head++];
      sum += data[at];
      const [x, y] = [at % width, Math.floor(at / width)];
      [x1, x2, y1, y2] = [Math.min(x1, x), Math.max(x2, x), Math.min(y1, y), Math.max(y2, y)];
      [sx, sy, sxx, sxy] = [sx + x, sy + y, sxx + x * x, sxy + x * y];
      for (const [next, ok] of [[at - 1, x > 0], [at + 1, x < width - 1], [at - width, y > 0], [at + width, y < height - 1]] as const) {
        if (!ok || seen[next] || data[next] < ON) continue;
        seen[next] = 1;
        queue[tail++] = next;
      }
    }
    const [w, h] = [x2 - x1 + 1, y2 - y1 + 1];
    if (sum / tail < GOOD || w < 4 || h < 4) continue;
    if (w > h * 8) tilts.push({ angle: Math.atan((tail * sxy - sx * sy) / (tail * sxx - sx * sx)), w });
    // 모델은 글줄의 안쪽만 짚어 주므로 둘레를 넓힌다.
    const grow = ((w * h) / (2 * (w + h))) * 1.6;
    const [left, top] = [Math.max(0, x1 - grow), Math.max(0, y1 - grow)];
    spots.push({ x: left, y: top, w: Math.min(width, x2 + 1 + grow) - left, h: Math.min(height, y2 + 1 + grow) - top });
  }
  // 긴 글줄일수록 기울기를 바르게 안다.
  tilts.sort((a, b) => a.angle - b.angle);
  const half = tilts.reduce((sum, { w }) => sum + w, 0) / 2;
  let sum = 0;
  const tilt = tilts.find(({ w }) => (sum += w) >= half)?.angle ?? 0;
  return { spots: spots.sort((a, b) => a.y - b.y || a.x - b.x), tilt };
}

/** 모델은 파랑, 초록, 빨강 차례로 배웠다. */
function tensor({ data, width, height }: Photo, mean: number[], deviation: number[]): Tensor {
  const size = width * height;
  const made = new Float32Array(size * 3);
  for (let i = 0; i < size; i++) for (let c = 0; c < 3; c++) made[c * size + i] = (data[i * 4 + 2 - c] / 255 - mean[c]) / deviation[c];
  return { data: made, dims: [1, 3, height, width] };
}

/** 같은 글자가 이어지면 하나로 치고 빈칸표는 뺀다. at 은 글자마다 읽은 걸음이다. */
export function decode({ data, dims }: Tensor, letters: string[]): { read: string[]; at: number[]; steps: number; sure: number } {
  const [, steps, kinds] = dims;
  const read: string[] = [];
  const at: number[] = [];
  let [before, sum] = [0, 0];
  for (let step = 0; step < steps; step++) {
    let best = 0;
    for (let kind = 1; kind < kinds; kind++) if (data[step * kinds + kind] > data[step * kinds + best]) best = kind;
    if (best && best !== before) {
      read.push(letters[best] ?? '');
      at.push(step);
      sum += data[step * kinds + best];
    }
    before = best;
  }
  return { read, at, steps, sure: read.length ? sum / read.length : 0 };
}

/** 모델은 띄어쓰기를 자주 빠뜨린다. 글자 사이의 빈 자리를 그림에서 재어 채운다. */
export const spaced = (read: string[], at: number[], steps: number, photo: Photo): string => spacing(read, at, steps, photo).join('');

/**
 * 글자마다 차지하는 자리. 모델은 글자의 가운데쯤만 알려 주므로, 옆 글자와의 가운데와 그 사이의 가장 넓은 빈 자리 가운데 먼 쪽까지를 그 글자로 본다.
 * 가릴 때 쓰므로 모자라는 것보다 넘치는 것이 낫다.
 */
export function spansOf(read: string[], at: number[], steps: number, { data, width, height }: Photo): Span[] {
  const dark = new Uint8Array(width); // 세로줄마다 가장 짙은 정도
  for (let x = 0; x < width; x++) for (let y = Math.round(height * 0.12); y < height * 0.88; y++) dark[x] = Math.max(dark[x], 255 - data[(y * width + x) * 4 + 1]);
  const paper = dark.reduce((least, each) => Math.min(least, each), 255);
  const most = dark.reduce((top, each) => Math.max(top, each), 0);
  const blank = paper + (most - paper) * 0.35;
  const middle = (i: number) => ((at[i] + 0.5) / steps) * width;
  const own = [...read.keys()].filter((i) => read[i].trim());
  const spans: Span[] = read.map((_, i) => [middle(i), middle(i)]);
  for (const [n, i] of own.entries()) {
    // 한글은 줄 높이의 0.7배쯤이고 숫자와 영문은 그 절반이 조금 넘는다.
    const half = height * (read[i] > '\u2e80' ? 0.36 : 0.22);
    const next = own[n + 1];
    if (!n) spans[i][0] = 0;
    if (next === undefined) {
      spans[i][1] = width;
      continue;
    }
    const [from, to] = [middle(i), middle(next)];
    let [best, widest, start] = [(from + to) / 2, 0, -1];
    for (let x = Math.ceil(from); x <= to; x++) {
      if (x < to && dark[x] <= blank) start = start < 0 ? x : start;
      else if (start >= 0) {
        if (x - start > widest) [best, widest] = [(start + x) / 2, x - start];
        start = -1;
      }
    }
    spans[i][1] = Math.max(best, (from + to) / 2, from + half);
    spans[next][0] = Math.min(best, (from + to) / 2, to - height * (read[next] > '\u2e80' ? 0.36 : 0.22));
  }
  return spans.map(([left, right]) => [Math.max(0, left / width), Math.min(1, right / width)]);
}

/** 글자마다, 앞을 띄어야 하면 빈칸을 붙인 것 */
function spacing(read: string[], at: number[], steps: number, { data, width, height }: Photo): string[] {
  // 바탕보다 짙은 점이 없는 세로줄
  const light = new Float32Array(width);
  let [low, high] = [255, 0];
  for (let x = 0; x < width; x++) {
    let least = 255;
    let most = 0;
    for (let y = Math.round(height * 0.12); y < height * 0.88; y++) {
      const i = (y * width + x) * 4;
      const bright = data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11;
      least = Math.min(least, bright);
      most = Math.max(most, bright);
    }
    light[x] = least;
    [low, high] = [Math.min(low, least), Math.max(high, most)];
  }
  const blank = high - (high - low) * 0.35;
  const stride = width / steps;
  /** 두 글자 가운데 사이에서 가장 넓은 빈 자리 */
  const gapBetween = (from: number, to: number): number => {
    let [widest, run] = [0, 0];
    for (let x = Math.round((from + 0.5) * stride); x < (to + 0.5) * stride && x < width; x++) {
      run = light[x] > blank ? run + 1 : 0;
      widest = Math.max(widest, run);
    }
    return widest;
  };
  const middle = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
  const tight: number[] = [];
  const loose: number[] = [];
  const gaps = read.map((letter, i) => {
    if (!i || letter === ' ') return 0;
    const parted = read[i - 1] === ' ' && i > 1;
    const gap = gapBetween(at[parted ? i - 2 : i - 1], at[i]);
    (parted ? loose : tight).push(gap);
    return gap;
  });
  // 줄마다 글자 사이가 다르므로, 그 줄의 붙여 쓴 사이와 띄어 쓴 사이를 견준다.
  const inner = middle(tight);
  const outer = Math.max(inner + height * 0.16, loose.length > 1 ? middle(loose) : inner + height * 0.26);
  const enough = inner + (outer - inner) * 0.6;
  return read.map((letter, i) => {
    const before = read[i - 1];
    if (!i || before === ' ' || letter === ' ' || gaps[i] < enough) return letter;
    const close = /[([{‘“「『<·]/.test(before) || /[)\]}’”」』>·,.:;]/.test(letter) || (/[\d.,-]/.test(before) && /[\d.,-]/.test(letter));
    return close ? letter : ` ${letter}`;
  });
}

/** 짙은 점이 없는 빈 자리인지 */
export function isBlank({ data }: Photo): boolean {
  let [low, high] = [255, 0];
  for (let i = 1; i < data.length; i += 4) [low, high] = [Math.min(low, data[i]), Math.max(high, data[i])];
  return high - low < 40;
}

/** 정한 자리 밖에서 종이보다 짙은 점의 비율 */
export function inkOutside({ data, width, height }: Photo, spots: Spot[]): number {
  const bright = new Uint8Array(width * height);
  const counts = new Uint32Array(256);
  for (let i = 0; i < bright.length; i++) counts[(bright[i] = data[i * 4] * 0.3 + data[i * 4 + 1] * 0.59 + data[i * 4 + 2] * 0.11)]++;
  // 가장 흔한 밝기가 종이의 색이다.
  const paper = counts.indexOf(Math.max(...counts));
  for (const { x, y, w, h } of spots) for (let row = Math.max(0, Math.floor(y)); row < Math.min(height, y + h); row++) bright.fill(255, row * width + Math.max(0, Math.floor(x)), row * width + Math.max(0, Math.min(width, Math.ceil(x + w))));
  return bright.reduce((sum, each) => sum + (each < paper - 40 ? 1 : 0), 0) / bright.length;
}
