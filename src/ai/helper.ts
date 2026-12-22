import { DocumentError } from '../errors.ts';
import { canDraw, type Rect, type Size } from '../images/edit.ts';
import type { Source } from '../images/decode.ts';
import type { AiJob, AiReply } from './ai.worker.ts';
import { covering, GROWTH, tiles, type Photo } from './photo.ts';
import { Pool } from './pool.ts';

/** 이보다 큰 사진은 늘리는 데 너무 오래 걸리고, 이미 크다. 2048×1536 까지다. */
const MOST = 3_200_000;
/** 배경을 찾는 모델은 기억 공간을 2GB 넘게 쓴다. 쉬는 동안에는 돌려준다. */
const REST = 15_000;

const makeWorker = () => new Worker(new URL('./ai.worker.ts', import.meta.url), { type: 'module' });
const sourceOf = ({ source }: Source): Transferable[] => (source instanceof ImageBitmap ? [source] : []);

function failed(reply: AiReply): never {
  if ('unreadable' in reply && reply.unreadable) throw new DocumentError('사진을 읽을 수 없습니다', '');
  throw new DocumentError('기억 공간이 모자라 하지 못했습니다', '다른 프로그램을 닫고 다시 해 보세요');
}

/** 배경과 얼굴을 찾는다. 기억 공간을 많이 쓰므로 한 번에 하나씩 한다. */
export class Finder {
  private stopped = new AbortController();
  private pool: Pool<AiJob, AiReply> | undefined;
  private waiting = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** 남길 곳만 불투명한 작은 그림. 남길 것이 없으면 null. 기다리는 사이 wanted 가 아니라고 하면 하지 않는다. */
  async cut(from: Source, fine: boolean, wanted: () => boolean): Promise<ImageBitmap | null> {
    const reply = await this.ask({ do: 'cut', from, fine }, wanted);
    return 'mask' in reply ? reply.mask : failed(reply);
  }

  async faces(from: Source): Promise<Rect[]> {
    const reply = await this.ask({ do: 'faces', from });
    return 'faces' in reply ? reply.faces.map((face) => covering(face, reply.width, reply.height)) : failed(reply);
  }

  /** 기다리던 일은 모두 AbortError 로 끝난다. */
  stop(): void {
    clearTimeout(this.timer);
    this.stopped.abort();
    this.stopped = new AbortController();
    this.pool = undefined;
  }

  private async ask(job: Exclude<AiJob, { do: 'grow' }>, wanted?: () => boolean): Promise<AiReply> {
    clearTimeout(this.timer);
    const { signal } = this.stopped;
    const pool = (this.pool ??= new Pool(makeWorker, signal, 1));
    this.waiting++;
    try {
      return await pool.ask(job, sourceOf(job.from), wanted).catch((error) => {
        if (signal.aborted || error?.name === 'AbortError') throw error;
        console.error(error);
        return { failed: '' };
      });
    } finally {
      this.waiting--;
      if (!this.waiting && !signal.aborted) this.timer = setTimeout(() => this.stop(), REST);
    }
  }
}

export const tooBig = ({ width, height }: Size, times: number): boolean => width * height > MOST || !canDraw({ width: width * times, height: height * times });

/** 사진을 4배로 또렷하게 늘린다. 조각으로 나눠 여럿이 하고, 다 한 비율(0~1)을 알린다. */
export async function grow(from: Source, signal: AbortSignal, progress: (done: number) => void): Promise<ImageBitmap> {
  const pool = new Pool<AiJob, AiReply>(makeWorker, signal);
  try {
    const opened = await pool.ask({ do: 'open', from }, sourceOf(from));
    if (!('image' in opened)) return failed(opened);
    const { image } = opened;
    const { width, height } = image;
    if (tooBig(image, GROWTH)) throw new DocumentError('이미 큰 사진이라 늘리지 않음', '');
    const source = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
    // 투명한 곳의 색은 알 수 없으므로 흰 바탕에 놓고 늘린 뒤, 투명한 정도만 따로 되돌린다.
    source.fillStyle = '#fff';
    source.fillRect(0, 0, width, height);
    source.drawImage(image, 0, 0);
    const made = new OffscreenCanvas(width * GROWTH, height * GROWTH);
    const pen = made.getContext('2d')!;
    const parts = tiles(width, height);
    let done = 0;
    await Promise.all(
      parts.map(async ({ from: { x, y, w, h }, use }) => {
        const { data } = source.getImageData(x, y, w, h);
        const reply = await pool.ask({ do: 'grow', tile: { data, width: w, height: h } satisfies Photo }, [data.buffer]);
        if (!('tile' in reply)) return failed(reply);
        const tile = new ImageData(reply.tile.data as Uint8ClampedArray<ArrayBuffer>, reply.tile.width, reply.tile.height);
        const [left, top, wide, tall] = [use.x - x, use.y - y, use.w, use.h].map((each) => each * GROWTH);
        pen.putImageData(tile, x * GROWTH, y * GROWTH, left, top, wide, tall);
        progress(++done / parts.length);
      }),
    );
    pen.globalCompositeOperation = 'destination-in';
    pen.imageSmoothingQuality = 'high';
    pen.drawImage(image, 0, 0, made.width, made.height);
    image.close();
    return made.transferToImageBitmap();
  } catch (error) {
    if (signal.aborted || error instanceof DocumentError) throw error;
    console.error(error);
    return failed({ failed: '' });
  } finally {
    pool.close();
  }
}
