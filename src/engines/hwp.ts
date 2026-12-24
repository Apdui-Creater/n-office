import { isReadOnlyHwp } from '../detect.ts';
import { damaged } from '../errors.ts';
import type { Heading } from '../outline.ts';
import type { HwpReply, HwpRequest, HwpResult, Painted } from './hwp.worker.ts';
import { placeSvg } from './hwp-print.ts';
import { PieceText, type Piece } from './text.ts';
import type { Engine, Limit, OpenOptions, PageSize } from './types.ts';

type Pending = { resolve: (result: HwpResult) => void; reject: (error: Error) => void };
type WithoutId<T> = T extends { id: number } ? Omit<T, 'id'> : never;

/** 한글 문서. 문서마다 작업자를 하나씩 띄워, 한 문서가 멈춰도 다른 창에 영향이 없다. */
export async function openHwp(data: ArrayBuffer, { signal, askPassword }: OpenOptions): Promise<Engine> {
  const blocked = isReadOnlyHwp(new Uint8Array(data));
  const worker = new Worker(new URL('./hwp.worker.ts', import.meta.url), { type: 'module' });
  const pending = new Map<number, Pending>();
  const pages: PageSize[] = [];
  const limits: Limit[] = [];
  let complete = false;
  let nextId = 0;
  let endCheck: () => void;
  const checked = new Promise<void>((done) => (endCheck = done));

  const call = (request: WithoutId<HwpRequest>, transfer: Transferable[] = []) =>
    new Promise<HwpResult>((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      worker.postMessage({ ...request, id }, transfer);
    });

  const failAll = (error: Error) => {
    endCheck();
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
      const bitmap = (await call({ op: 'render', page, scale: scale * devicePixelRatio })) as ImageBitmap;
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext('bitmaprenderer')!.transferFromImageBitmap(bitmap);
      host.replaceChildren(canvas);
      return () => host.replaceChildren();
    },
    checked,
    async paint(page, host) {
      const { svg, letters } = (await call({ op: 'paint', page })) as Painted;
      placeSvg(host, svg, page, letters);
    },
    text: async (page) => new PieceText((await call({ op: 'text', page })) as Piece[]),
    outline: async () => (await call({ op: 'outline' })) as Heading[],
    copyBlocked: () => blocked,
    close: () => worker.terminate(),
  };

  worker.onerror = (event) => failAll(new Error(event.message));
  worker.onmessage = ({ data: reply }: MessageEvent<HwpReply>) => {
    if (reply.kind === 'pages') {
      pages.push(...reply.sizes);
      complete = reply.complete;
      engine.onProgress?.();
    } else if (reply.kind === 'checked') {
      if (reply.problems.length) {
        limits.push({
          text: `글이 겹치거나 빠졌을 수 있는 페이지 ${reply.problems.length}곳`,
          detail: '누르면 해당 페이지로 차례로 갑니다. 중요한 내용은 원래 프로그램에서 확인해 주세요.',
          pages: reply.problems,
        });
      }
      if (reply.missingFonts.length) {
        limits.push({
          text: `없는 글꼴 ${reply.missingFonts.length}개를 다른 글꼴로 표시`,
          detail: reply.missingFonts.join(', '),
        });
      }
      endCheck();
      engine.onProgress?.();
    } else if (reply.kind === 'done') {
      pending.get(reply.id)?.resolve(reply.result);
      pending.delete(reply.id);
    } else if (reply.id === undefined) {
      failAll(new Error(reply.message));
    } else {
      pending.get(reply.id)?.reject(new Error(reply.message));
      pending.delete(reply.id);
    }
  };

  signal.addEventListener('abort', () => {
    worker.terminate();
    failAll(new Error('취소됨'));
  });

  let [file, password]: [ArrayBuffer | undefined, string] = [data, ''];
  for (;;) {
    try {
      await call({ op: 'open', data: file, password }, file ? [file] : []);
      return engine;
    } catch (error) {
      if (signal.aborted) throw error;
      if (!/암호|비밀번호|password|encrypt/i.test(String(error))) {
        worker.terminate();
        throw damaged();
      }
      file = undefined;
      password = await askPassword(password !== '').catch((reason) => (worker.terminate(), Promise.reject(reason)));
    }
  }
}
