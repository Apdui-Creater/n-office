import type { PDFDocumentProxy } from 'pdfjs-dist';
import { MAX_AREA, MAX_SIDE } from '../images/edit.ts';

export type Picture = 'jpg' | 'png';

/** 페이지 하나를 그린 그림판. 너무 큰 페이지는 넓이가 most 점을 넘지 않게 줄인다. 다 쓰면 크기를 0으로 해 바로 놓는다. */
export async function canvasOf(doc: PDFDocumentProxy, index: number, turns: number, dpi: number, signal: AbortSignal, most = MAX_AREA): Promise<HTMLCanvasElement> {
  const page = await doc.getPage(index + 1);
  signal.throwIfAborted();
  const rotation = (page.rotate + turns * 90) % 360;
  const { width, height } = page.getViewport({ scale: 1, rotation });
  const scale = Math.min(dpi / 72, MAX_SIDE / Math.max(width, height), Math.sqrt(most / (width * height)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(width * scale));
  canvas.height = Math.max(1, Math.floor(height * scale));
  const task = page.render({ canvas, viewport: page.getViewport({ scale, rotation }) });
  const stop = () => task.cancel();
  signal.addEventListener('abort', stop, { once: true });
  try {
    await task.promise;
    return canvas;
  } catch (error) {
    canvas.width = canvas.height = 0;
    throw error;
  } finally {
    signal.removeEventListener('abort', stop);
    page.cleanup();
  }
}

/** 페이지 하나를 그림 파일로. */
export async function pictureOf(doc: PDFDocumentProxy, index: number, turns: number, kind: Picture, dpi: number, signal: AbortSignal): Promise<ArrayBuffer> {
  const canvas = await canvasOf(doc, index, turns, dpi, signal);
  try {
    return await encoded(canvas, kind);
  } finally {
    canvas.width = canvas.height = 0; // 큰 그림이 치워지기를 기다리지 않고 바로 놓는다
  }
}

export async function encoded(canvas: HTMLCanvasElement, kind: Picture): Promise<ArrayBuffer> {
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, kind === 'jpg' ? 'image/jpeg' : 'image/png', 0.92));
  if (!blob) throw new Error('페이지가 너무 커서 그림으로 만들지 못했습니다');
  return blob.arrayBuffer();
}
