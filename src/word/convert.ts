import type { PDFDocumentProxy } from 'pdfjs-dist';
import { DocumentError } from '../errors.ts';
import { pictureOf } from '../pdf/export.ts';
import { layOut } from './layout.ts';
import { browser, Painter } from './painter.ts';
import { countMissed, missedNote, poorNote, readScan, type Layer, type Reading } from '../ocr/scan.ts';
import type { Box, Word } from './leaf.ts';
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
type Made = { data: ArrayBuffer; notes: string[]; count?: number };

/** 고칠 수 있는 글로 만드는 형식 */
export type Editable = 'docx' | 'md';

const plainWord = ({ text, x, y, w, size }: Reading): Word => ({ text, x, y, w, size, font: '', bold: false, italic: false, color: '000000' });
const pictureIn = ({ picture, x, y, w, h }: Layer['missed'][0]) => (picture ? [{ x, y, w, h, data: picture, type: 'png' }] : []);
const within = ({ x, y, w, h }: Box, px: number, py: number): boolean => px >= x && px <= x + w && py >= y && py <= y + h;

/** 사진 속 간판이나 차트의 이름표가 아니라, 문장이 그림 대부분을 채우고 있는지 */
export function isProse(readings: Reading[], area: Box): boolean {
  const letters = readings.reduce((sum, { text }) => sum + text.replace(/\s/g, '').length, 0);
  const ys = readings.map(({ y }) => y);
  return letters >= 40 && letters / readings.length >= 8 && Math.max(...ys) - Math.min(...ys) > area.h * 0.5;
}

/** 다른 일꾼에서 만들어, 큰 문서도 화면을 멈추지 않는다. */
function work(job: WordJob, signal: AbortSignal, transfer: Transferable[] = []): Promise<Made> {
  const worker = new Worker(new URL('./word.worker.ts', import.meta.url), { type: 'module' });
  return new Promise<Made>((resolve, reject) => {
    signal.throwIfAborted();
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    const fail = (why = '바꾸지 못함') => reject(new DocumentError(why, ''));
    worker.onmessage = ({ data }: MessageEvent<WordReply>) => ('failed' in data ? fail(data.refused ? data.failed : undefined) : resolve(data));
    worker.onerror = (event) => (console.error(event.message), fail());
    worker.postMessage(job, transfer);
  }).finally(() => worker.terminate());
}

/** 한글 문서에 적힌 글, 표, 그림을 그대로 옮긴다. */
export const hwpToWord = (data: ArrayBuffer, zipped: boolean, as: Editable, signal: AbortSignal, password?: string): Promise<Made> => work({ data, zipped, as, password }, signal, [data]);

/** 뒤 Word 문서에, 앞 문서와 달라진 글을 변경 내용으로 적는다. */
export function markUp(before: ArrayBuffer, after: ArrayBuffer, signal: AbortSignal): Promise<Made> {
  // Word 는 표시한 때를 그 PC 의 시각으로 읽는다.
  const now = new Date();
  const date = `${new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 19)}Z`;
  return work({ before, after, date }, signal, [before, after]);
}

/** PDF 는 글자의 자리만 알므로 문단과 표를 어림해 다시 짠다. scans 면 스캔한 페이지의 글자도 읽는다. doc 은 글꼴 이름을 남겨 연 것이어야 한다. */
export async function pdfToWord(doc: PDFDocumentProxy, pages: Turned[], scans: boolean, as: Editable, signal: AbortSignal, step: Step): Promise<Made> {
  const painter = new Painter(browser);
  const reader = new Reader(signal);
  let read = false;
  const poor: number[] = [];
  const missed: { page: number; count: number }[] = [];
  const kept = new Set<number>();
  try {
    const writing = await layOut(pages.length, async (i) => {
      signal.throwIfAborted();
      step(`글과 표를 찾는 중… ${i + 1} / ${pages.length}페이지`);
      const { index, turns } = pages[i];
      const leaf = await readLeaf(doc, index, turns, painter);
      const layer = scans && (await readScan(doc, index, turns, reader, signal, { keep: true }));
      if (layer && layer.poor) poor.push(i + 1);
      if (!layer || !layer.readings.length || layer.width !== leaf.width) return leaf;
      read = true;
      const count = countMissed(layer);
      if (count) missed.push({ page: i + 1, count });
      if (layer.areas) {
        // 글이 있는 페이지에 낀 그림은, 글을 찍은 것일 때만 글로 바꾼다. 사진이나 차트에 적힌 낱말은 그림으로 두는 편이 낫다.
        const { readings, missed, rules } = layer;
        for (const area of layer.areas) {
          const own = readings.filter(({ x, y, w }) => within(area, x + w / 2, y));
          if (!(as === 'md' ? own.length : layer.bare && isProse(own, area))) {
            if (own.length) kept.add(i + 1);
            continue;
          }
          leaf.words.push(...own.map(plainWord));
          leaf.rules.push(...rules.filter(({ x1, y1, x2, y2 }) => within(area, (x1 + x2) / 2, (y1 + y2) / 2)).map((rule) => ({ ...rule, color: '000000' })));
          leaf.images = leaf.images.filter(({ x, y, w, h }) => !within(area, x + w / 2, y + h / 2));
          leaf.images.push(...missed.filter(({ x, y, w, h }) => within(area, x + w / 2, y + h / 2)).flatMap(pictureIn));
        }
        return leaf;
      }
      leaf.scan = { bare: layer.bare, missed: layer.missed.flatMap(pictureIn) };
      leaf.words.push(...layer.readings.map((reading) => ({ ...plainWord(reading), hidden: true })));
      leaf.rules.push(...layer.rules.map((rule) => ({ ...rule, color: '000000' })));
      return leaf;
    });
    signal.throwIfAborted();
    // Markdown 에는 그림을 넣지 않는다.
    if (as === 'md') writing.notes = writing.notes.map((each) => each.replace('그림으로만 옮김', '글이 빠짐').replace('글 뒤에 둠', '뺌'));
    if (missed.length) writing.notes.unshift(missedNote(missed, as === 'md' ? '원본에서 확인해 주세요' : '그 자리는 그림으로 남김'));
    if (poor.length) writing.notes.unshift(poorNote(poor));
    if (kept.size) writing.notes.unshift(`사진이나 그림에 적힌 글은 그림으로 남김: ${[...kept].join(', ')}페이지`);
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
