import { OPS, Util, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist';
import { canvasOf } from '../pdf/export.ts';
import type { Span, Spot } from './read.ts';
import type { Missed, Reader } from './reader.ts';
import type { Stroke } from './rules.ts';

/** 읽어 낸 글줄. 왼쪽 위에서부터 잰 pt 이고, y 는 글자가 놓이는 줄의 높이다. */
export interface Reading {
  text: string;
  x: number;
  y: number;
  w: number;
  size: number;
  /** 글자마다의 왼쪽 끝과 오른쪽 끝. 줄의 폭에 대한 비율이다. */
  spans: Span[];
}

/** 한 페이지에서 읽은 것. 기운 페이지는 바로 세운 뒤의 자리다. */
export interface Layer {
  readings: Reading[];
  /** 읽지 못한 자리. 단위는 pt 다. */
  missed: Missed[];
  rules: Stroke[];
  /** 거의 읽지 못해 버린 페이지. 눕거나 뒤집힌 페이지일 때가 많다. */
  poor: boolean;
  /** 글 말고는 거의 빈 종이인지 */
  bare: boolean;
  /** 페이지 가운데를 중심으로 이만큼 오른쪽으로 돌리면 원래 자리가 된다(라디안) */
  tilt: number;
  /** 읽은 방향에서 본 페이지의 크기 */
  width: number;
  height: number;
  /** 글과 섞인 페이지에서 읽은 그림의 자리. 페이지 전체를 읽었으면 없다. */
  areas?: Area[];
}

/** 읽을 때의 선명도. 이보다 높여도 더 잘 읽지는 못한다. */
const DPI = 200;
/** 읽을 그림의 넓이. A1 까지는 그대로이고, 더 큰 도면이나 점 하나를 1pt 로 적은 스캔은 줄인다. 그대로 두면 한 페이지에 1GB 넘게 든다. */
const AREA = 32e6;
/** 이보다 글자가 많으면 이미 글이 있는 페이지다. */
const FEW = 100;

/** 글이 있는 페이지에서, 이만큼은 차지하는 그림만 읽는다. 로고나 도장은 읽지 않는다. */
const SHARE = 0.06;
/** 가릴 것을 찾을 때는 명함이나 신분증 사본처럼 작은 그림도 읽는다. */
const SMALL = 0.003;
/** 이보다 굽은 선이 많으면 글자를 윤곽선으로 바꾼 것일 수 있다. */
const CURVES = 150;
/** 그림 위에 이만큼 글이 있으면 이미 읽어 둔 것이다. */
const COVERED = 30;

type Area = Pick<Spot, 'x' | 'y' | 'w' | 'h'>;

/** 그림이 놓인 자리. 단위는 돌리지 않은 페이지의 pt 이고, y 는 아래에서부터 잰다. */
async function picturesOn(page: PDFPageProxy): Promise<{ pictures: Area[]; paths: number; curves: number }> {
  const { fnArray, argsArray } = await page.getOperatorList();
  let now = [1, 0, 0, 1, 0, 0];
  const saved: number[][] = [];
  const found: Area[] = [];
  for (const [i, fn] of fnArray.entries()) {
    if (fn === OPS.save) saved.push(now);
    else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) now = saved.pop() ?? now;
    else if (fn === OPS.transform) now = Util.transform(now, argsArray[i]);
    else if (fn === OPS.paintFormXObjectBegin) {
      saved.push(now);
      if (argsArray[i][0]) now = Util.transform(now, argsArray[i][0]);
    } else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) {
      const [a, b, c, d, e, f] = now;
      found.push({ x: e + Math.min(0, a) + Math.min(0, c), y: f + Math.min(0, b) + Math.min(0, d), w: Math.abs(a) + Math.abs(c), h: Math.abs(b) + Math.abs(d) });
    }
  }
  // 글자를 윤곽선으로 바꾼 PDF 는 글도 그림도 없고 그린 모양만 있다.
  const paths = argsArray.filter((_, i) => fnArray[i] === OPS.constructPath) as [number, (ArrayLike<number> | null)[]][];
  return { pictures: found, paths: paths.length, curves: paths.reduce((sum, [, [path]]) => sum + (path ? curvesIn(path) : 0), 0) };
}

/** pdf.js 는 선을 [종류, 좌표…]로 늘어놓는다. 0 옮기기, 1 곧은 선, 2와 3 굽은 선, 4 닫기 */
function curvesIn(path: ArrayLike<number>): number {
  let count = 0;
  for (let i = 0; i < path.length; i += [3, 3, 7, 5, 1][path[i]] ?? path.length) if (path[i] === 2 || path[i] === 3) count++;
  return count;
}

/** 스캔한 그림 하나를 띠 여러 장으로 나눠 넣기도 한다. 위아래로 맞닿은 것은 잇는다. */
function stacked(areas: Area[]): Area[] {
  const made: Area[] = [];
  for (const area of [...areas].sort((a, b) => a.x - b.x || a.y - b.y)) {
    const last = made.at(-1);
    if (last && Math.abs(last.x - area.x) < 2 && Math.abs(last.w - area.w) < 4 && area.y < last.y + last.h + 2) last.h = Math.max(last.h, area.y + area.h - last.y);
    else made.push({ ...area });
  }
  return made;
}

/** 읽어야 할 자리. 글이 거의 없는 스캔이면 'whole', 글과 스캔이 섞였으면 아직 글이 없는 큰 그림들, 읽을 것이 없으면 빈 목록. again 이면 그림 위에 이미 글이 있어도 다시 읽고, 작은 그림과 윤곽선으로 바꾼 글, 글꼴에 글자표가 없어 깨진 글도 읽는다. */
export async function toRead(page: PDFPageProxy, again = false): Promise<'whole' | Area[]> {
  const { items } = await page.getTextContent();
  const texts = items.flatMap((item) => ('str' in item && item.str.trim() ? [{ x: item.transform[4] + item.width / 2, y: item.transform[5], count: item.str.replace(/\s/g, '').length }] : []));
  const { width, height } = page.getViewport({ scale: 1, rotation: 0 });
  const { pictures, paths, curves } = await picturesOn(page);
  const count = (list: typeof texts) => list.reduce((sum, each) => sum + each.count, 0);
  if (again) {
    const letters = items.map((item) => ('str' in item ? item.str : '')).join('').replace(/\s/g, '');
    const broken = letters.match(/[\u0000-\u001f\u007f-\u009f\ue000-\uf8ff\ufffd]/g)?.length ?? 0;
    if ((count(texts) < FEW && paths >= 8) || curves > CURVES || broken > letters.length * 0.2) return 'whole';
  }
  if ((again || count(texts) < FEW) && pictures.reduce((sum, { w, h }) => sum + w * h, 0) > width * height * 0.3) return 'whole';
  return stacked(pictures).filter((area) => area.w * area.h > width * height * (again ? SMALL : SHARE) && Math.min(area.w, area.h) > (again ? 20 : 40) && (again || count(texts.filter(({ x, y }) => x > area.x && x < area.x + area.w && y > area.y && y < area.y + area.h)) < COVERED));
}

/** 스캔한 자리의 글자를 읽는다. 읽을 자리가 없으면 비운다. keep 이면 읽지 못한 자리를 그림으로 떠 두고, again 이면 이미 글로 적힌 자리도 읽는다. */
export async function readScan(doc: PDFDocumentProxy, index: number, turns: number, reader: Reader, signal: AbortSignal, { keep = false, again = false } = {}): Promise<Layer | undefined> {
  const page = await doc.getPage(index + 1);
  try {
    return await readFrom(page, doc, index, turns, reader, signal, keep, again);
  } finally {
    // 그림의 자리를 알아보느라 푼 그림이 남는다. 읽을 것이 없는 페이지는 그리지 않아 여기서 치워야 한다.
    page.cleanup();
  }
}

async function readFrom(page: PDFPageProxy, doc: PDFDocumentProxy, index: number, turns: number, reader: Reader, signal: AbortSignal, keep: boolean, again: boolean): Promise<Layer | undefined> {
  const wanted = await toRead(page, again);
  if (!wanted.length) return undefined;
  const view = page.getViewport({ scale: 1, rotation: (page.rotate + turns * 90) % 360 });
  const areas =
    wanted === 'whole'
      ? undefined
      : wanted.map(({ x, y, w, h }) => {
          const [a, b, c, d, e, f] = Util.transform(view.transform, [w, 0, 0, h, x, y]);
          return { x: e + Math.min(0, a) + Math.min(0, c), y: f + Math.min(0, b) + Math.min(0, d), w: Math.abs(a) + Math.abs(c), h: Math.abs(b) + Math.abs(d) };
        });
  const canvas = await canvasOf(doc, index, turns, DPI, signal, AREA);
  try {
    if (areas) only(canvas, areas, canvas.width / view.width);
    const scale = canvas.width / view.width;
    const { texts, missed, rules, tilt, poor, bare } = await reader.read(canvas, scale * 72, keep);
    // 페이지 번호처럼 이미 글로 적힌 것은 두 번 넣지 않는다.
    const { items } = again ? { items: [] } : await page.getTextContent();
    const known = items.flatMap((item) => {
      if (!('str' in item) || !item.str.trim()) return [];
      const [, , c, d, e, f] = Util.transform(view.transform, item.transform);
      return [{ x: e, y: f - Math.hypot(c, d) / 2, w: item.width }];
    });
    const placed = <T extends Spot>(spots: T[]): T[] =>
      spots
        .map((spot) => ({ ...spot, x: spot.x / scale, y: spot.y / scale, w: spot.w / scale, h: spot.h / scale }))
        .filter(({ x, y, w, h }) => !known.some((each) => each.x + each.w / 2 > x && each.x + each.w / 2 < x + w && each.y > y && each.y < y + h));
    const lines = placed(poor ? [] : texts);
    const sizes = sizesOf(lines);
    return {
      readings: lines.map(({ text, spans, x, y, w, h }, i) => ({ text, spans, x, y: y + h / 2 + sizes[i] * 0.36, w, size: sizes[i] })),
      rules: rules.map(({ x1, y1, x2, y2, width }) => ({ x1: x1 / scale, y1: y1 / scale, x2: x2 / scale, y2: y2 / scale, width: width / scale })),
      missed: placed(missed),
      tilt,
      poor,
      bare,
      width: view.width,
      height: view.height,
      ...(areas && { areas }),
    };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

/** 읽을 자리만 남기고 하얗게 지운다. 이미 글로 적힌 것을 또 읽느라 기다리지 않게 한다. */
function only(canvas: HTMLCanvasElement, areas: Area[], scale: number): void {
  const pen = canvas.getContext('2d')!;
  const outside = new Path2D();
  outside.rect(0, 0, canvas.width, canvas.height);
  for (const { x, y, w, h } of areas) outside.rect(x * scale, y * scale, w * scale, h * scale);
  pen.save();
  pen.resetTransform();
  pen.fillStyle = '#fff';
  pen.fill(outside, 'evenodd');
  pen.restore();
}

/** 글줄마다 글자 크기를 어림한다. 비슷한 것은 같은 크기로 맞춘다. */
export function sizesOf(lines: { text: string; w: number; h: number }[]): number[] {
  const rough = lines.map(({ text, w, h }) => {
    // 한글은 폭이 글자 크기와 거의 같다. 짧은 글은 높이가 더 믿을 만하다.
    const wide = [...text].reduce((sum, letter) => sum + (letter === ' ' ? 0.32 : letter > '\u2e80' ? 1 : 0.55), 0);
    const tall = h * 0.8;
    return wide >= 8 ? Math.min(tall * 1.25, Math.max(tall * 0.7, w / wide)) : tall;
  });
  const made = [...rough];
  let rest = [...rough.keys()];
  while (rest.length) {
    // 글자가 가장 많은 크기부터 묶는다.
    const weigh = (at: number) => rest.reduce((sum, i) => sum + (Math.abs(rough[i] - rough[at]) < rough[at] * 0.13 ? lines[i].text.length : 0), 0);
    const [, best] = rest.reduce<[number, number]>(([most, at], i) => (weigh(i) > most ? [weigh(i), i] : [most, at]), [-1, rest[0]]);
    const own = rest.filter((i) => i === best || Math.abs(rough[i] - rough[best]) < rough[best] * 0.13);
    const size = own.map((i) => rough[i]).sort((a, b) => a - b)[Math.floor(own.length / 2)];
    for (const i of own) made[i] = Math.round(size * 2) / 2;
    rest = rest.filter((i) => !own.includes(i));
  }
  return made;
}

/** 도장이나 기호일 듯한 것은 세지 않는다. */
export const countMissed = ({ missed }: Layer): number => missed.filter(({ mark }) => !mark).length;

export function missedNote(pages: { page: number; count: number }[], ending: string): string {
  const total = pages.reduce((sum, { count }) => sum + count, 0);
  return `${pages.slice(0, 5).map(({ page, count }) => `${page}페이지 ${count}곳`).join(', ')}${pages.length > 5 ? ` 등 모두 ${total}곳` : ''}은 흐려서 읽지 못함. ${ending}`;
}

export const poorNote = (pages: number[]): string => `${pages.slice(0, 5).join(', ')}페이지${pages.length > 5 ? ` 등 ${pages.length}페이지` : ''}는 읽지 못함. 눕거나 뒤집혔으면 [페이지 정리]에서 돌린 뒤 다시 하세요`;
