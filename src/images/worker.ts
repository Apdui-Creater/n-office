import type { ImageKind } from '../detect.ts';
import type { Edit, Output } from './edit.ts';
import type { Answer, Job } from './edit.worker.ts';

/** 사진 처리를 맡은 일꾼. 한 번에 하나씩 하고, 그만두면 하던 일도 바로 멈춘다. */
export class Editor {
  private worker: Worker | undefined;
  private last: Promise<unknown> = Promise.resolve();
  private stopped = new AbortController();

  run(file: Blob, from: ImageKind, edit: Edit, output: Output, page = 0): Promise<Answer> {
    const { signal } = this.stopped;
    const next = this.last.then(async () => {
      signal.throwIfAborted();
      const source = from === 'svg' ? await drawSvg(file) : file;
      signal.throwIfAborted();
      return this.ask({ source, from, page, edit, output }, signal);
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

  private ask(job: Job, signal: AbortSignal): Promise<Answer> {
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
      worker.postMessage(job, job.source instanceof ImageBitmap ? [job.source] : []);
    });
  }
}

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
