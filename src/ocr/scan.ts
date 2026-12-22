import { OPS, Util, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist';
import { canvasOf } from '../pdf/export.ts';
import type { Reader } from './reader.ts';
import type { Stroke } from './rules.ts';

/** 읽어 낸 글줄. 왼쪽 위에서부터 잰 pt 이고, y 는 글자가 놓이는 줄의 높이다. */
export interface Reading {
  text: string;
  x: number;
  y: number;
  w: number;
  size: number;
}

/** 한 쪽에서 읽은 것. 기운 쪽은 바로 세운 뒤의 자리다. */
export interface Layer {
  readings: Reading[];
  rules: Stroke[];
  /** 거의 읽지 못해 버린 쪽. 눕거나 뒤집힌 쪽일 때가 많다. */
  poor: boolean;
  /** 쪽 가운데를 중심으로 이만큼 오른쪽으로 돌리면 원래 자리가 된다(라디안) */
  tilt: number;
  /** 읽은 방향에서 본 쪽의 크기 */
  width: number;
  height: number;
}

/** 읽을 때의 선명도. 이보다 높여도 더 잘 읽지는 못한다. */
const DPI = 200;
/** 이보다 글자가 많으면 이미 글이 있는 쪽이다. */
const FEW = 100;

/** 글은 거의 없고 큰 그림이 있는 쪽인지 */
export async function isScan(page: PDFPageProxy): Promise<boolean> {
  const { items } = await page.getTextContent();
  if (items.reduce((sum, item) => sum + ('str' in item ? item.str.replace(/\s/g, '').length : 0), 0) >= FEW) return false;
  const { width, height } = page.getViewport({ scale: 1, rotation: 0 });
  const { fnArray, argsArray } = await page.getOperatorList();
  let now = [1, 0, 0, 1, 0, 0];
  const saved: number[][] = [];
  let area = 0;
  for (const [i, fn] of fnArray.entries()) {
    if (fn === OPS.save) saved.push(now);
    else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) now = saved.pop() ?? now;
    else if (fn === OPS.transform) now = Util.transform(now, argsArray[i]);
    else if (fn === OPS.paintFormXObjectBegin) {
      saved.push(now);
      if (argsArray[i][0]) now = Util.transform(now, argsArray[i][0]);
    } else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) area += Math.abs(now[0] * now[3] - now[1] * now[2]);
  }
  return area > width * height * 0.3;
}

/** 스캔한 쪽이면 글자를 읽는다. 이미 글이 있는 쪽이면 비운다. */
export async function readScan(doc: PDFDocumentProxy, index: number, turns: number, reader: Reader, signal: AbortSignal): Promise<Layer | undefined> {
  const page = await doc.getPage(index + 1);
  if (!(await isScan(page))) return undefined;
  const view = page.getViewport({ scale: 1, rotation: (page.rotate + turns * 90) % 360 });
  const canvas = await canvasOf(doc, index, turns, DPI, signal);
  try {
    const scale = canvas.width / view.width;
    const { texts, rules, tilt, poor } = await reader.read(canvas, scale * 72);
    // 쪽 번호처럼 이미 글로 적힌 것은 두 번 넣지 않는다.
    const { items } = await page.getTextContent();
    const known = items.flatMap((item) => {
      if (!('str' in item) || !item.str.trim()) return [];
      const [, , c, d, e, f] = Util.transform(view.transform, item.transform);
      return [{ x: e, y: f - Math.hypot(c, d) / 2, w: item.width }];
    });
    const lines = (poor ? [] : texts)
      .map(({ text, x, y, w, h }) => ({ text, x: x / scale, y: y / scale, w: w / scale, h: h / scale }))
      .filter(({ x, y, w, h }) => !known.some((each) => each.x + each.w / 2 > x && each.x + each.w / 2 < x + w && each.y > y && each.y < y + h));
    const sizes = sizesOf(lines);
    return {
      readings: lines.map(({ text, x, y, w, h }, i) => ({ text, x, y: y + h / 2 + sizes[i] * 0.36, w, size: sizes[i] })),
      rules: rules.map(({ x1, y1, x2, y2, width }) => ({ x1: x1 / scale, y1: y1 / scale, x2: x2 / scale, y2: y2 / scale, width: width / scale })),
      tilt,
      poor,
      width: view.width,
      height: view.height,
    };
  } finally {
    canvas.width = canvas.height = 0;
  }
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

export const poorNote = (pages: number[]): string => `${pages.slice(0, 5).join(', ')}쪽${pages.length > 5 ? ` 등 ${pages.length}쪽` : ''}은 읽지 못함. 눕거나 뒤집혔으면 [쪽 정리]에서 돌린 뒤 다시 하세요`;
