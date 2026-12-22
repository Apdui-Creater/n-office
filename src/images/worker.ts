import type { ImageKind } from '../detect.ts';
import type { Edit, Output } from './edit.ts';
import type { Answer, Job, JoinJob } from './edit.worker.ts';

/** 사진 처리를 맡은 일꾼. 한 번에 하나씩 하고, 그만두면 하던 일도 바로 멈춘다. */
export class Editor {
  private worker: Worker | undefined;
  private last: Promise<unknown> = Promise.resolve();
  private stopped = new AbortController();

  run(file: Blob | ImageBitmap, from: ImageKind, edit: Edit, output: Output, page = 0): Promise<Answer> {
    return this.queue(async () => ({ source: await ready(file, from), from, page, edit, output }));
  }

  join(parts: { blob: Blob; kind: ImageKind }[], job: Omit<JoinJob, 'parts'>): Promise<Answer> {
    return this.queue(async () => {
      const made: JoinJob['parts'] = [];
      for (const { blob, kind } of parts) made.push({ source: await ready(blob, kind), from: kind });
      return { ...job, parts: made };
    });
  }

  private queue(prepare: () => Promise<Job | JoinJob>): Promise<Answer> {
    const { signal } = this.stopped;
    const next = this.last.then(async () => {
      signal.throwIfAborted();
      const job = await prepare();
      signal.throwIfAborted();
      return this.ask(job, signal);
    });
    this.last = next.catch(() => undefined);
    return next;
  }

  /** 기다리던 일은 모두 AbortError 로 끝난다. */
  stop(): void {
    this.stopped.abort();
    this.stopped = new AbortController();
    this.worker?.terminate();
    this.worker = undefined;
  }

  private ask(job: Job | JoinJob, signal: AbortSignal): Promise<Answer> {
    const worker = (this.worker ??= new Worker(new URL('./edit.worker.ts', import.meta.url), { type: 'module' }));
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      worker.onmessage = ({ data }: MessageEvent<Answer>) => resolve(data);
      worker.onerror = (event) => {
        // 기억 공간이 모자라 일꾼이 죽었을 수 있다. 다음 사진은 새 일꾼이 맡는다.
        this.worker?.terminate();
        this.worker = undefined;
        reject(new Error(event.message));
      };
      const sources = 'parts' in job ? job.parts.map(({ source }) => source) : [job.source];
      worker.postMessage(job, sources.filter((source) => source instanceof ImageBitmap));
    });
  }
}

/** 일꾼에게 넘길 수 있게 한다. */
export const ready = async (file: Blob | ImageBitmap, from: ImageKind): Promise<Blob | ImageBitmap> => (from === 'svg' && file instanceof Blob ? drawSvg(file) : file);

/** 일꾼은 SVG 를 그리지 못한다. <img> 로 읽으면 안에 든 스크립트는 돌지 않는다. */
async function drawSvg(file: Blob): Promise<ImageBitmap> {
  const url = URL.createObjectURL(new Blob([file], { type: 'image/svg+xml' }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return await createImageBitmap(image);
  } finally {
    URL.revokeObjectURL(url);
  }
}
