import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { Heading } from '../outline.ts';
import { PieceText, type Piece } from './text.ts';
import type { Engine, OpenOptions, PageSize } from './types.ts';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** 한글 PDF 에 필요한 글자표와 글꼴은 프로그램 안에서 찾는다. named 면 글꼴 이름까지 남긴다. */
export const loadPdf = (data: ArrayBuffer, named = false): pdfjs.PDFDocumentLoadingTask =>
  pdfjs.getDocument({
    data,
    cMapUrl: '/pdfjs/cmaps/',
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    wasmUrl: '/pdfjs/wasm/',
    fontExtraProperties: named,
  });

export const wrongPassword = (reason: number): boolean => reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD;

/** 인쇄, 복사, 편집 가운데 하나라도 막아 둔 문서인가 */
export async function isRestricted(doc: pdfjs.PDFDocumentProxy): Promise<boolean> {
  const allowed = await doc.getPermissions();
  return !!allowed && !Object.values(pdfjs.PermissionFlag).every((flag) => allowed.has(flag));
}

/** PDF 의 1pt 는 1/72인치, 화면의 1px 는 1/96인치다. */
const PX_PER_PT = 96 / 72;

type Page = Awaited<ReturnType<pdfjs.PDFDocumentProxy['getPage']>>;

const ruler = document.createElement('canvas').getContext('2d')!;

/** PDF 는 조각의 전체 폭만 알려 준다. 비슷한 글꼴로 잰 글자 폭의 비율대로 나눈다. */
function edgesOf(text: string, width: number, fontFamily: string): number[] {
  ruler.font = `100px ${fontFamily}`;
  const edges = Array.from({ length: text.length + 1 }, (_, i) => ruler.measureText(text.slice(0, i)).width);
  const total = edges[text.length] || 1;
  return edges.map((edge) => (edge / total) * width);
}

/**
 * 글자가 기준선에서 위아래로 차지하는 몫(글자 크기에 대한 비율).
 * 글꼴에 적힌 값은 줄 간격까지 넣은 것이 많아, 그대로 쓰면 칠한 자리가 글자 위로 밀린다.
 */
const TOP = 0.9;
const BOTTOM = 0.2;

async function textOf(page: Page): Promise<PieceText> {
  const { items, styles } = await page.getTextContent();
  const { transform } = page.getViewport({ scale: PX_PER_PT });
  const pieces: Piece[] = [];
  let starts = true;
  for (const item of items) {
    if (!('str' in item)) continue;
    if (item.str) {
      const [a, b, , , x, y] = pdfjs.Util.transform(transform, item.transform);
      const { fontFamily } = styles[item.fontName];
      const h = item.height * PX_PER_PT || Math.hypot(a, b);
      const w = item.width * PX_PER_PT;
      // 파일에 회전값이 있거나 글을 눕혀 쓴 페이지에서는 글이 아래나 위로 흐른다.
      const turns = (Math.round(Math.atan2(b, a) / (Math.PI / 2)) + 4) % 4;
      const [up, down, tall] = [h * TOP, h * BOTTOM, h * (TOP + BOTTOM)];
      const box = [
        { x, y: y - up, w, h: tall },
        { x: x - down, y, w: tall, h: w },
        { x: x - w, y: y - down, w, h: tall },
        { x: x - up, y: y - w, w: tall, h: w },
      ][turns];
      pieces.push({ text: item.str, ...box, turns, edges: edgesOf(item.str, w, fontFamily), starts });
      starts = false;
    }
    // PDF 에는 문단이 없어 줄마다 나눈다.
    if (item.hasEOL) starts = true;
  }
  return new PieceText(pieces);
}

/** 페이지에 붙은 메모. 그림 위에 마우스를 올리면 내용이 보인다. */
async function memosOf(page: Page): Promise<HTMLElement[]> {
  const viewport = page.getViewport({ scale: 1 });
  const { width, height } = viewport;
  const annots = (await page.getAnnotations()) as { subtype?: string; rect: number[]; contentsObj?: { str: string } }[];
  return annots.flatMap(({ subtype, rect, contentsObj }) => {
    if (!contentsObj?.str || !['Text', 'Highlight', 'Underline', 'StrikeOut'].includes(subtype ?? '')) return [];
    const [x1, y1] = viewport.convertToViewportPoint(rect[0], rect[1]) as number[];
    const [x2, y2] = viewport.convertToViewportPoint(rect[2], rect[3]) as number[];
    const memo = document.createElement('div');
    memo.className = 'pdf-memo';
    memo.title = contentsObj.str;
    memo.style.cssText = `left:${(Math.min(x1, x2) / width) * 100}%;top:${(Math.min(y1, y2) / height) * 100}%;width:${(Math.abs(x2 - x1) / width) * 100}%;height:${(Math.abs(y2 - y1) / height) * 100}%`;
    return [memo];
  });
}

type PdfOutline = Awaited<ReturnType<pdfjs.PDFDocumentProxy['getOutline']>>;

async function outlineOf(doc: pdfjs.PDFDocumentProxy): Promise<Heading[]> {
  const headings: Heading[] = [];
  const add = async (items: PdfOutline, level: number): Promise<void> => {
    for (const { title, dest, items: children } of items ?? []) {
      const target = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
      const page = target?.[0];
      // 가리키는 페이지가 없는 항목은 건너뛰되 아래 항목은 남긴다.
      const index = typeof page === 'number' ? page : page ? await doc.getPageIndex(page).catch(() => -1) : -1;
      if (index >= 0) headings.push({ title, level, page: index });
      await add(children, level + 1);
    }
  };
  await add(await doc.getOutline(), 0);
  return headings;
}

export async function openPdf(data: ArrayBuffer, { signal, askPassword }: OpenOptions): Promise<Engine> {
  const task = loadPdf(data);
  signal.addEventListener('abort', () => void task.destroy(), { once: true });
  task.onPassword = (answer: (password: string) => void, reason: number) => {
    void askPassword(wrongPassword(reason)).then(answer, () => task.destroy());
  };
  const doc = await task.promise;
  const allowed = await doc.getPermissions();
  const blocked = !!allowed && !allowed.has(pdfjs.PermissionFlag.COPY);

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
      host.replaceChildren(canvas, ...(await memosOf(page)));
      return () => {
        host.replaceChildren();
        page.cleanup();
      };
    },
    text: async (index) => textOf(await doc.getPage(index + 1)),
    outline: () => outlineOf(doc),
    copyBlocked: () => blocked,
    // 암호화하지 않은 파일에는 권한도 적혀 있지 않다.
    encrypted: !!allowed,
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
