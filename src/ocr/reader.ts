import { findRules, type Stroke } from './rules.ts';
import { inkOutside, isBlank, LINE, widthOf, type Found, type Photo, type Spot } from './read.ts';
import type { OcrJob, OcrReply } from './ocr.worker.ts';

/** 읽어 낸 글줄. 단위는 그림의 점이고, 기운 쪽을 바로 세운 뒤의 자리다. */
export interface Text extends Spot {
  text: string;
}

/** 글줄은 있는데 읽지 못한 자리. picture 는 달라고 했을 때만 있다. */
export interface Missed extends Spot {
  picture?: Uint8Array;
  /** 글줄이 아니라 도장이나 기호일 듯한 것 */
  mark: boolean;
}

export interface Page {
  texts: Text[];
  missed: Missed[];
  rules: Stroke[];
  /** 글줄은 많은데 거의 읽지 못했다. 눕거나 뒤집힌 쪽일 때가 많다. */
  poor: boolean;
  /** 글과 선을 빼면 거의 빈 종이인지. 사진이나 그림이 있으면 아니다. */
  bare: boolean;
  /** 바로 세우려고 그림 가운데를 중심으로 왼쪽으로 돌린 각도(라디안) */
  tilt: number;
}

/** 글줄을 찾을 때 그림의 긴 변 */
const SIDE = 1600;
const TILTED = 0.004;

/** 스캔한 쪽을 읽는 일꾼들. 모델을 읽는 데 시간이 걸리므로 다 쓸 때까지 둔다. */
export class Reader {
  private idle: Worker[] = [];
  private busy = new Set<Worker>();
  private waiting: ((worker: Worker) => void)[] = [];
  private readonly most = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
  private readonly signal: AbortSignal;

  constructor(signal: AbortSignal) {
    this.signal = signal;
    signal.addEventListener('abort', () => this.close(), { once: true });
  }

  /** 넘겨받은 그림판은 손대지 않는다. dpi 는 그림의 선명도다. keep 이면 읽지 못한 자리를 그림으로 떠 둔다. */
  async read(canvas: HTMLCanvasElement, dpi: number, keep = false): Promise<Page> {
    let found = await this.find(canvas);
    let straight = canvas;
    let tilt = 0;
    if (Math.abs(found.tilt) > TILTED && Math.abs(found.tilt) < 0.35) {
      tilt = found.tilt;
      straight = rotated(canvas, -tilt);
      found = await this.find(straight);
    }
    const { spots } = found;
    // 비슷한 길이끼리 고르게 나눈다.
    const shares = Array.from({ length: Math.min(this.most, Math.ceil(spots.length / 6)) || 0 }, (): number[] => []);
    for (const [n, i] of [...spots.keys()].sort((a, b) => widthOf(spots[b]) - widthOf(spots[a])).entries()) shares[n % shares.length].push(i);
    const texts: Text[] = [];
    await Promise.all(
      shares.map(async (share) => {
        const reply = await this.ask({ read: share.map((i) => pick(straight, spots[i], widthOf(spots[i]), LINE)) });
        if (!('texts' in reply)) throw new Error('글자를 읽지 못했습니다');
        for (const [n, i] of share.entries()) if (reply.texts[n]) texts[i] = { ...spots[i], text: reply.texts[n] };
      }),
    );
    const pen = straight.getContext('2d', { willReadFrequently: true })!;
    const rules = findRules(pen.getImageData(0, 0, straight.width, straight.height), dpi * 0.35, dpi / 24);
    const read = texts.filter(Boolean);
    const lost = spots.filter((spot, i) => !texts[i] && !isBlank(pick(straight, spot, widthOf(spot), LINE)));
    const poor = read.length < spots.length * 0.5 && (spots.length >= 5 || lost.some(({ w, h }) => Math.max(w / h, h / w) > 3));
    const missed: Missed[] = [];
    for (const spot of poor ? [] : lost) missed.push({ ...spot, mark: spot.w < spot.h * 2, picture: keep ? await cut(straight, spot) : undefined });
    const bare = isBare(straight, spots, rules);
    if (straight !== canvas) straight.width = straight.height = 0;
    return { texts: read, missed, rules, tilt, poor, bare };
  }

  close(): void {
    for (const worker of [...this.idle, ...this.busy]) worker.terminate();
    this.idle = [];
    this.busy.clear();
  }

  /** 글줄의 자리. 돌려주는 자리는 원래 그림에 맞춘 것이다. */
  private async find(canvas: HTMLCanvasElement): Promise<Found> {
    const scale = Math.min(1.5, SIDE / Math.max(canvas.width, canvas.height));
    const [w, h] = [canvas.width, canvas.height].map((side) => Math.max(1, Math.round((side * scale) / 32)) * 32);
    const reply = await this.ask({ find: pick(canvas, { x: 0, y: 0, w: canvas.width, h: canvas.height }, w, h) });
    if (!('found' in reply)) throw new Error('글자를 찾지 못했습니다');
    const [across, down] = [canvas.width / w, canvas.height / h];
    return { tilt: reply.found.tilt, spots: reply.found.spots.map(({ x, y, w, h }) => ({ x: x * across, y: y * down, w: w * across, h: h * down })) };
  }

  private async ask(job: OcrJob): Promise<OcrReply> {
    const worker = await this.take();
    try {
      return await new Promise<OcrReply>((resolve, reject) => {
        this.signal.throwIfAborted();
        this.signal.addEventListener('abort', () => reject(this.signal.reason), { once: true });
        worker.onmessage = ({ data }: MessageEvent<OcrReply>) => resolve(data);
        worker.onerror = (event) => (console.error(event.message), reject(new Error('글자를 읽는 중 멈췄습니다')));
        worker.postMessage(job, ('find' in job ? [job.find] : job.read).map(({ data }) => data.buffer));
      });
    } finally {
      this.busy.delete(worker);
      const next = this.waiting.shift();
      if (this.signal.aborted) worker.terminate();
      else if (next) (this.busy.add(worker), next(worker));
      else this.idle.push(worker);
    }
  }

  private async take(): Promise<Worker> {
    this.signal.throwIfAborted();
    const worker = this.idle.pop() ?? (this.busy.size < this.most ? new Worker(new URL('./ocr.worker.ts', import.meta.url), { type: 'module' }) : undefined);
    if (!worker) return new Promise((take) => this.waiting.push(take));
    this.busy.add(worker);
    return worker;
  }
}

/** 그림의 한 부분을 정한 크기로 떠낸다. */
function pick(canvas: HTMLCanvasElement, { x, y, w, h }: Spot, width: number, height: number): Photo {
  const pen = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, width, height);
  pen.imageSmoothingQuality = 'high';
  pen.drawImage(canvas, x, y, w, h, 0, 0, width, height);
  const { data } = pen.getImageData(0, 0, width, height);
  return { data, width, height };
}

/** 그림의 한 부분을 그대로 떠낸다. */
async function cut(canvas: HTMLCanvasElement, { x, y, w, h }: Spot): Promise<Uint8Array> {
  const made = new OffscreenCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  made.getContext('2d')!.drawImage(canvas, x, y, w, h, 0, 0, made.width, made.height);
  return new Uint8Array(await (await made.convertToBlob()).arrayBuffer());
}

function isBare(canvas: HTMLCanvasElement, spots: Spot[], rules: Stroke[]): boolean {
  const width = 400;
  const scale = width / canvas.width;
  const photo = pick(canvas, { x: 0, y: 0, w: canvas.width, h: canvas.height }, width, Math.max(1, Math.round(canvas.height * scale)));
  const lines = rules.map(({ x1, y1, x2, y2 }) => ({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 }));
  return inkOutside(photo, [...spots, ...lines].map(({ x, y, w, h }) => ({ x: x * scale - 2, y: y * scale - 2, w: w * scale + 4, h: h * scale + 4 }))) < 0.03;
}

function rotated(canvas: HTMLCanvasElement, angle: number): HTMLCanvasElement {
  const made = document.createElement('canvas');
  [made.width, made.height] = [canvas.width, canvas.height];
  const pen = made.getContext('2d', { willReadFrequently: true })!;
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, made.width, made.height);
  pen.translate(made.width / 2, made.height / 2);
  pen.rotate(angle);
  pen.imageSmoothingQuality = 'high';
  pen.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
  return made;
}
