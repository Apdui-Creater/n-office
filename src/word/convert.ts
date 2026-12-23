import type { PDFDocumentProxy } from 'pdfjs-dist';
import { DocumentError } from '../errors.ts';
import { pictureOf } from '../pdf/export.ts';
import { layOut } from './layout.ts';
import { browser, Painter } from './painter.ts';
import { countMissed, missedNote, poorNote, readScan } from '../ocr/scan.ts';
import { Reader } from '../ocr/reader.ts';
import { readLeaf } from './pdf.ts';
import { writeSlides, type Slide } from './slides.ts';
import type { WordJob, WordReply } from './word.worker.ts';

export interface Turned {
  /** 0부터 */
  index: number;
  turns: number;
}

type Step = (text: string) => void;
type Made = { data: ArrayBuffer; notes: string[] };

/** 고칠 수 있는 글로 만드는 형식 */
export type Editable = 'docx' | 'md';

/** 다른 일꾼에서 만들어, 큰 문서도 화면을 멈추지 않는다. */
function work(job: WordJob, signal: AbortSignal, transfer: Transferable[] = []): Promise<Made> {
  const worker = new Worker(new URL('./word.worker.ts', import.meta.url), { type: 'module' });
  return new Promise<Made>((resolve, reject) => {
    signal.throwIfAborted();
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    const fail = () => reject(new DocumentError('바꾸지 못함', ''));
    worker.onmessage = ({ data }: MessageEvent<WordReply>) => ('failed' in data ? fail() : resolve(data));
    worker.onerror = (event) => (console.error(event.message), fail());
    worker.postMessage(job, transfer);
  }).finally(() => worker.terminate());
}

/** 한글 문서에 적힌 글, 표, 그림을 그대로 옮긴다. */
export const hwpToWord = (data: ArrayBuffer, zipped: boolean, as: Editable, signal: AbortSignal): Promise<Made> => work({ data, zipped, as }, signal, [data]);

/** PDF 는 글자의 자리만 알므로 문단과 표를 어림해 다시 짠다. scans 면 스캔한 페이지의 글자도 읽는다. doc 은 글꼴 이름을 남겨 연 것이어야 한다. */
export async function pdfToWord(doc: PDFDocumentProxy, pages: Turned[], scans: boolean, as: Editable, signal: AbortSignal, step: Step): Promise<Made> {
  const painter = new Painter(browser);
  const reader = new Reader(signal);
  let read = false;
  const poor: number[] = [];
  const missed: { page: number; count: number }[] = [];
  try {
    const writing = await layOut(pages.length, async (i) => {
      signal.throwIfAborted();
      step(`글과 표를 찾는 중… ${i + 1} / ${pages.length}페이지`);
      const { index, turns } = pages[i];
      const leaf = await readLeaf(doc, index, turns, painter);
      const layer = scans && (await readScan(doc, index, turns, reader, signal, true));
      if (layer && layer.poor) poor.push(i + 1);
      if (!layer || !layer.readings.length || layer.width !== leaf.width) return leaf;
      read = true;
      const count = countMissed(layer);
      if (count) missed.push({ page: i + 1, count });
      leaf.scan = { bare: layer.bare, missed: layer.missed.flatMap(({ picture, x, y, w, h }) => (picture ? [{ x, y, w, h, data: picture, type: 'png' }] : [])) };
      leaf.words.push(...layer.readings.map((reading) => ({ ...reading, font: '', bold: false, italic: false, color: '000000', hidden: true })));
      leaf.rules.push(...layer.rules.map((rule) => ({ ...rule, color: '000000' })));
      return leaf;
    });
    signal.throwIfAborted();
    // Markdown 에는 그림을 넣지 않는다.
    if (as === 'md') writing.notes = writing.notes.map((each) => each.replace('그림으로만 옮김', '글이 빠짐').replace('글 뒤에 둠', '뺌'));
    if (missed.length) writing.notes.unshift(missedNote(missed, as === 'md' ? '원본에서 확인해 주세요' : '그 자리는 그림으로 남김'));
    if (poor.length) writing.notes.unshift(poorNote(poor));
    if (read) writing.notes.unshift('스캔에서 읽은 글자는 틀릴 수 있음');
    step(as === 'md' ? 'Markdown 파일을 만드는 중…' : 'Word 파일을 만드는 중…');
    return await work({ writing, as }, signal);
  } finally {
    reader.close();
    painter.close();
  }
}

/** 페이지마다 그림 한 장인 PPT 로 만든다. */
export async function toSlides(doc: PDFDocumentProxy, pages: Turned[], dpi: number, signal: AbortSignal, step: Step): Promise<Made> {
  const slides: Slide[] = [];
  for (const [i, { index, turns }] of pages.entries()) {
    signal.throwIfAborted();
    step(`페이지를 그리는 중… ${i + 1} / ${pages.length}페이지`);
    const page = await doc.getPage(index + 1);
    const { width, height } = page.getViewport({ scale: 1, rotation: (page.rotate + turns * 90) % 360 });
    slides.push({ data: await pictureOf(doc, index, turns, 'jpg', dpi, signal), width, height });
  }
  step('PPT 파일을 만드는 중…');
  return { data: await writeSlides(slides, signal), notes: [] };
}
