import { damaged, locked } from '../errors.ts';
import type { HwpReply, HwpRequest } from './hwp.worker.ts';
import type { Engine, PageSize } from './types.ts';

type Pending = { resolve: (bitmap?: ImageBitmap) => void; reject: (error: Error) => void };
type WithoutId<T> = T extends { id: number } ? Omit<T, 'id'> : never;

/** 한글 문서. 문서마다 작업자를 하나씩 띄워, 한 문서가 멈춰도 다른 창에 영향이 없다. */
export async function openHwp(data: ArrayBuffer): Promise<Engine> {
  const worker = new Worker(new URL('./hwp.worker.ts', import.meta.url), { type: 'module' });
  const pending = new Map<number, Pending>();
  const pages: PageSize[] = [];
  const limits: string[] = [];
  let complete = false;
  let nextId = 0;

  const call = (request: WithoutId<HwpRequest>, transfer: Transferable[] = []) =>
    new Promise<ImageBitmap | undefined>((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      worker.postMessage({ ...request, id }, transfer);
    });

  const failAll = (error: Error) => {
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
    engine.onProgress?.(error);
  };

  const engine: Engine = {
    pages,
    limits,
    get complete() {
      return complete;
    },
    async render(page, host, scale) {
      const bitmap = (await call({ op: 'render', page, scale: scale * devicePixelRatio }))!;
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext('bitmaprenderer')!.transferFromImageBitmap(bitmap);
      host.replaceChildren(canvas);
      return () => host.replaceChildren();
    },
    close: () => worker.terminate(),
  };

  worker.onerror = (event) => failAll(new Error(event.message));
  worker.onmessage = ({ data: reply }: MessageEvent<HwpReply>) => {
    if (reply.kind === 'pages') {
      pages.push(...reply.sizes);
      complete = reply.complete;
      if (reply.fonts.length) limits.push(`이 PC에 없는 글꼴 ${reply.fonts.length}개를 다른 글꼴로 표시했습니다`);
      engine.onProgress?.();
    } else if (reply.kind === 'done') {
      pending.get(reply.id)?.resolve(reply.bitmap);
      pending.delete(reply.id);
    } else if (reply.id === undefined) {
      failAll(new Error(reply.message));
    } else {
      pending.get(reply.id)?.reject(new Error(reply.message));
      pending.delete(reply.id);
    }
  };

  try {
    await call({ op: 'open', data }, [data]);
  } catch (error) {
    worker.terminate();
    throw /암호|password|encrypt/i.test(String(error)) ? locked() : damaged();
  }
  return engine;
}
