import init, { HwpDocument } from '@rhwp/core';
import wasmUrl from '@rhwp/core/rhwp_bg.wasm?url';
import type { Heading } from '../outline.ts';
import { HwpCheck } from './hwp-check.ts';
import { provideMeasure } from './hwp-measure.ts';
import { hasEquation, type Letter } from './hwp-print.ts';
import { piecesOf } from './hwp-text.ts';
import type { Piece } from './text.ts';

export type HwpRequest =
  /** 암호를 잘못 넣어 다시 열 때에는 data 를 보내지 않는다. */
  | { id: number; op: 'open'; data?: ArrayBuffer; password: string }
  | { id: number; op: 'render'; page: number; scale: number }
  | { id: number; op: 'paint'; page: number }
  | { id: number; op: 'text'; page: number }
  | { id: number; op: 'outline' };

export interface Painted {
  svg: string;
  letters: Letter[];
}

export type HwpResult = ImageBitmap | Painted | Piece[] | Heading[] | undefined;

export type HwpReply =
  | { kind: 'pages'; sizes: { width: number; height: number }[]; complete: boolean }
  | { kind: 'checked'; problems: number[]; missingFonts: string[] }
  | { kind: 'done'; id: number; result: HwpResult }
  | { kind: 'failed'; id?: number; message: string };

/** 엔진이 주는 개요 한 줄. page 는 1부터 센다. */
interface OutlineEntry {
  level: number;
  number: string;
  title: string;
  page: number;
}

declare const self: Worker;

const measure = provideMeasure();

/** 한 번에 배치할 문단 수. 그사이 들어온 그리기 요청이 오래 기다리지 않을 만큼만 한다. */
const PARAGRAPHS_PER_STEP = 200;
/** 한 번에 검사할 페이지 수 */
const PAGES_PER_STEP = 10;

let doc: HwpDocument | undefined;
/** 열 때까지만 들고 있는 파일 */
let bytes = new Uint8Array();
let known = 0;
const canvas = new OffscreenCanvas(1, 1);
const post = (reply: HwpReply, transfer: Transferable[] = []) => self.postMessage(reply, transfer);

/** 배치를 조금 진행하고 새로 정해진 페이지를 알린다. 다 끝나면 true. */
function advance(throughPage: number): boolean {
  const state = JSON.parse(doc!.advanceViewportLayout(throughPage, PARAGRAPHS_PER_STEP));
  const sizes = [];
  for (; known < state.readyPages; known++) {
    const { width, height } = JSON.parse(doc!.getPageInfo(known));
    sizes.push({ width, height });
  }
  if (sizes.length || state.complete) post({ kind: 'pages', sizes, complete: state.complete });
  return state.complete;
}

function layoutRest(): void {
  try {
    setTimeout(advance(0xffffffff) ? check : layoutRest);
  } catch (error) {
    post({ kind: 'failed', message: String(error) });
  }
}

/** 글꼴이 있으면 뒤에 어떤 글꼴을 이어 붙여도 글자 폭이 같다. */
function installed(name: string): boolean {
  const width = (fallback: string): number => measure(`40px "${name}", ${fallback}`, 'mmiillWW');
  return width('monospace') === width('serif');
}

/** 글꼴 자리에 후보가 쉼표로 여러 개 적힌 문서도 있다. 하나라도 있으면 된다. */
const missingFonts = (families: Iterable<string>): string[] =>
  [...families]
    .map((family) => family.split(',').map((name) => name.replace(/["'\\]/g, '').trim()).filter(Boolean))
    .filter((names) => names.length && !names.some(installed))
    .map((names) => names[0]);

/** 페이지를 모두 정한 뒤, 잘못 그려질 페이지와 없는 글꼴을 뒤에서 찾는다. 실패해도 문서를 보는 데는 지장이 없다. */
function check(): void {
  const work = new HwpCheck(doc!);
  let page = 0;
  const step = () => {
    try {
      for (const end = Math.min(known, page + PAGES_PER_STEP); page < end; page++) work.addPage(page);
      if (page < known) setTimeout(step);
      else post({ kind: 'checked', problems: work.finish(), missingFonts: missingFonts(work.fonts) });
    } catch (error) {
      console.error(error);
      post({ kind: 'checked', problems: [], missingFonts: [] });
    }
  };
  step();
}

/** 화면에 그리면서 쓴 글자를 적어 둔다. */
function lettersOn(page: number): Letter[] {
  const letters: Letter[] = [];
  const pen = OffscreenCanvasRenderingContext2D.prototype;
  const { fillText } = pen;
  pen.fillText = function (text, x, y, ...rest) {
    const at = this.getTransform().transformPoint({ x, y });
    letters.push({ text, font: this.font, x: at.x, y: at.y });
    fillText.call(this, text, x, y, ...rest);
  };
  try {
    doc!.renderViewportPageToCanvas(page, canvas, 1);
  } finally {
    pen.fillText = fillText;
  }
  return letters;
}

self.onmessage = async ({ data: request }: MessageEvent<HwpRequest>) => {
  try {
    if (request.op === 'open') {
      await init({ module_or_path: wasmUrl });
      if (request.data) bytes = new Uint8Array(request.data);
      // 화면만 보는 방식은 암호가 걸린 문서를 열지 못한다.
      doc = request.password ? HwpDocument.openWithPassword(bytes, request.password) : HwpDocument.openForViewport(bytes, null);
      bytes = new Uint8Array();
      let complete = false;
      while (known === 0 && !complete) complete = advance(0);
      post({ kind: 'done', id: request.id, result: undefined });
      // 첫 페이지를 먼저 그리게 하고 나머지 배치는 그 뒤에 한다.
      setTimeout(complete ? check : layoutRest, 100);
    } else if (request.op === 'render') {
      doc!.renderViewportPageToCanvas(request.page, canvas, request.scale);
      const bitmap = canvas.transferToImageBitmap();
      post({ kind: 'done', id: request.id, result: bitmap }, [bitmap]);
    } else if (request.op === 'paint') {
      const svg = doc!.renderPageSvg(request.page);
      post({ kind: 'done', id: request.id, result: { svg, letters: hasEquation(svg) ? lettersOn(request.page) : [] } });
    } else if (request.op === 'text') {
      post({ kind: 'done', id: request.id, result: piecesOf(doc!.getPageTextLayout(request.page)) });
    } else {
      const { outline } = JSON.parse(doc!.getOutlineNavigation()) as { outline: OutlineEntry[] };
      const top = Math.min(...outline.map((entry) => entry.level));
      const result = outline.map(({ level, number, title, page }) => ({
        title: `${number} ${title}`.trim(),
        level: level - top,
        page: page - 1,
      }));
      post({ kind: 'done', id: request.id, result });
    }
  } catch (error) {
    post({ kind: 'failed', id: request.id, message: String(error) });
  }
};
