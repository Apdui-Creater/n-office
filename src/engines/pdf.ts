import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { locked } from '../errors.ts';
import type { Engine, PageSize } from './types.ts';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** PDF 의 1pt 는 1/72인치, 화면의 1px 는 1/96인치다. */
const PX_PER_PT = 96 / 72;

export async function openPdf(data: ArrayBuffer): Promise<Engine> {
  const task = pdfjs.getDocument({
    data,
    cMapUrl: '/pdfjs/cmaps/',
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    wasmUrl: '/pdfjs/wasm/',
  });
  let doc;
  try {
    doc = await task.promise;
  } catch (error) {
    if (error instanceof pdfjs.PasswordException) throw locked();
    throw error;
  }

  const sizeOf = async (index: number): Promise<PageSize> => {
    const { width, height } = (await doc.getPage(index + 1)).getViewport({ scale: PX_PER_PT });
    return { width, height };
  };
  const pages: PageSize[] = [await sizeOf(0)];
  let closed = false;

  const engine: Engine = {
    pages,
    limits: [],
    get complete() {
      return pages.length === doc.numPages;
    },
    async render(index, host, scale) {
      const page = await doc.getPage(index + 1);
      const viewport = page.getViewport({ scale: PX_PER_PT * scale * devicePixelRatio });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      await page.render({ canvas, viewport }).promise;
      host.replaceChildren(canvas);
      return () => {
        host.replaceChildren();
        page.cleanup();
      };
    },
    close() {
      closed = true;
      void task.destroy();
    },
  };

  void (async () => {
    try {
      while (!closed && pages.length < doc.numPages) {
        pages.push(await sizeOf(pages.length));
        if (pages.length % 50 === 0 || engine.complete) engine.onProgress?.();
      }
    } catch (error) {
      if (!closed) engine.onProgress?.(error);
    }
  })();
  return engine;
}
