import init, { HwpDocument } from '@rhwp/core';
import wasmUrl from '@rhwp/core/rhwp_bg.wasm?url';

export type HwpRequest =
  | { id: number; op: 'open'; data: ArrayBuffer }
  | { id: number; op: 'render'; page: number; scale: number };

export type HwpReply =
  | { kind: 'pages'; sizes: { width: number; height: number }[]; complete: boolean; fonts: string[] }
  | { kind: 'done'; id: number; bitmap?: ImageBitmap }
  | { kind: 'failed'; id?: number; message: string };

declare const self: Worker;

// 엔진이 줄바꿈과 자간을 계산할 때 부르는 글자 폭 측정 함수
const measure = new OffscreenCanvas(1, 1).getContext('2d')!;
let measureFont = '';
(globalThis as Record<string, unknown>).measureTextWidth = (font: string, text: string) => {
  if (font !== measureFont) measure.font = measureFont = font;
  return measure.measureText(text).width;
};

/** 한 번에 배치할 문단 수. 그사이 들어온 그리기 요청이 오래 기다리지 않을 만큼만 한다. */
const PARAGRAPHS_PER_STEP = 200;

let doc: HwpDocument | undefined;
let known = 0;
const canvas = new OffscreenCanvas(1, 1);
const post = (reply: HwpReply, transfer: Transferable[] = []) => self.postMessage(reply, transfer);

/** 배치를 조금 진행하고 새로 정해진 쪽을 알린다. 다 끝나면 true. */
function advance(throughPage: number): boolean {
  const state = JSON.parse(doc!.advanceViewportLayout(throughPage, PARAGRAPHS_PER_STEP));
  const sizes = [];
  for (; known < state.readyPages; known++) {
    const { width, height } = JSON.parse(doc!.getPageInfo(known));
    sizes.push({ width, height });
  }
  const fonts: string[] = state.complete
    ? JSON.parse(doc!.getDeclaredFontFallbackRequests()).map((f: { family: string }) => f.family)
    : [];
  if (sizes.length || state.complete) post({ kind: 'pages', sizes, complete: state.complete, fonts: [...new Set(fonts)] });
  return state.complete;
}

function layoutRest(): void {
  try {
    if (!advance(0xffffffff)) setTimeout(layoutRest);
  } catch (error) {
    post({ kind: 'failed', message: String(error) });
  }
}

self.onmessage = async ({ data: request }: MessageEvent<HwpRequest>) => {
  try {
    if (request.op === 'open') {
      await init({ module_or_path: wasmUrl });
      doc = HwpDocument.openForViewport(new Uint8Array(request.data));
      let complete = false;
      while (known === 0 && !complete) complete = advance(0);
      post({ kind: 'done', id: request.id });
      // 첫 쪽을 먼저 그리게 하고 나머지 배치는 그 뒤에 한다.
      if (!complete) setTimeout(layoutRest, 100);
    } else {
      doc!.renderViewportPageToCanvas(request.page, canvas, request.scale);
      const bitmap = canvas.transferToImageBitmap();
      post({ kind: 'done', id: request.id, bitmap }, [bitmap]);
    }
  } catch (error) {
    post({ kind: 'failed', id: request.id, message: String(error) });
  }
};
