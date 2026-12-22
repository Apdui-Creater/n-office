/** 스캔한 쪽에서 글자를 읽는다. 모델을 돌리는 일은 밖에서 넣어 준다. */

export interface Tensor {
  data: Float32Array;
  dims: number[];
}

export interface Models {
  /** 글자가 있을 만한 자리의 지도. 들어간 그림과 크기가 같다. */
  detect(input: Tensor): Promise<Tensor>;
  /** 글줄 하나를 왼쪽부터 훑은 글자별 점수 [1, 걸음, 글자 수] */
  recognize(input: Tensor): Promise<Tensor>;
  /** 첫 자리는 빈칸표(blank), 끝은 띄어쓰기 */
  letters: string[];
}

export interface Photo {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface Spot {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Read extends Spot {
  text: string;
  /** 0에서 1 */
  sure: number;
}

const ON = 0.3;
const GOOD = 0.6;
const LINE = 48;

export async function readPage(photo: Photo, models: Models, crop: (spot: Spot, width: number, height: number) => Photo): Promise<Read[]> {
  const reads: Read[] = [];
  for (const spot of await findLines(photo, models)) {
    const width = Math.min(3200, Math.max(16, Math.round((spot.w / spot.h) * LINE)));
    const { text, sure } = decode(await models.recognize(tensor(crop(spot, width, LINE), [0.5, 0.5, 0.5], [0.5, 0.5, 0.5])), models.letters);
    if (text.trim() && sure > 0.5) reads.push({ ...spot, text: text.trim(), sure });
  }
  return reads;
}

/** 그림의 폭과 높이는 32의 배수여야 한다. */
export async function findLines(photo: Photo, { detect }: Pick<Models, 'detect'>): Promise<Spot[]> {
  const { width, height } = photo;
  const { data } = await detect(tensor(photo, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]));
  const seen = new Uint8Array(width * height);
  const spots: Spot[] = [];
  const queue = new Int32Array(width * height);
  for (let start = 0; start < seen.length; start++) {
    if (seen[start] || data[start] < ON) continue;
    seen[start] = 1;
    let [head, tail, sum] = [0, 1, 0];
    queue[0] = start;
    let [x1, x2, y1, y2] = [width, 0, height, 0];
    while (head < tail) {
      const at = queue[head++];
      sum += data[at];
      const [x, y] = [at % width, Math.floor(at / width)];
      [x1, x2, y1, y2] = [Math.min(x1, x), Math.max(x2, x), Math.min(y1, y), Math.max(y2, y)];
      for (const [next, ok] of [[at - 1, x > 0], [at + 1, x < width - 1], [at - width, y > 0], [at + width, y < height - 1]] as const) {
        if (!ok || seen[next] || data[next] < ON) continue;
        seen[next] = 1;
        queue[tail++] = next;
      }
    }
    const [w, h] = [x2 - x1 + 1, y2 - y1 + 1];
    if (sum / tail < GOOD || w < 4 || h < 4) continue;
    // 모델은 글줄의 안쪽만 짚어 주므로 둘레를 넓힌다.
    const grow = ((w * h) / (2 * (w + h))) * 1.6;
    const [left, top] = [Math.max(0, x1 - grow), Math.max(0, y1 - grow)];
    spots.push({ x: left, y: top, w: Math.min(width, x2 + 1 + grow) - left, h: Math.min(height, y2 + 1 + grow) - top });
  }
  return spots.sort((a, b) => a.y - b.y || a.x - b.x);
}

/** 모델은 파랑, 초록, 빨강 차례로 배웠다. */
function tensor({ data, width, height }: Photo, mean: number[], deviation: number[]): Tensor {
  const size = width * height;
  const made = new Float32Array(size * 3);
  for (let i = 0; i < size; i++) for (let c = 0; c < 3; c++) made[c * size + i] = (data[i * 4 + 2 - c] / 255 - mean[c]) / deviation[c];
  return { data: made, dims: [1, 3, height, width] };
}

/** 같은 글자가 이어지면 하나로 치고 빈칸표는 뺀다. */
export function decode({ data, dims }: Tensor, letters: string[]): { text: string; sure: number } {
  const [, steps, kinds] = dims;
  let [text, before, sum, count] = ['', 0, 0, 0];
  for (let step = 0; step < steps; step++) {
    let best = 0;
    for (let kind = 1; kind < kinds; kind++) if (data[step * kinds + kind] > data[step * kinds + best]) best = kind;
    if (best && best !== before) {
      text += letters[best] ?? '';
      sum += data[step * kinds + best];
      count++;
    }
    before = best;
  }
  return { text: text.normalize('NFC'), sure: count ? sum / count : 0 };
}
