import { OPS, Util, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist';
import type { Rect } from '../images/edit.ts';
import type { Reader } from '../ocr/reader.ts';
import { countMissed, readScan, type Layer } from '../ocr/scan.ts';
import { findPrivate, type Found, type PrivateKind, type Row } from './private.ts';
import { turned, type Mark } from './marks.ts';

type Span = Found['spans'][number];

/** 한 줄로 이어진 글 조각. 단위는 보이는 페이지의 pt 이고 왼쪽 위에서부터 잰다. */
export interface Piece {
  text: string;
  /** 글이 시작하는 자리. y 는 글자가 놓이는 줄이다. */
  x: number;
  y: number;
  /** 글이 가는 방향(라디안). 오른쪽으로 갈수록 내려가면 0보다 크다. */
  angle: number;
  w: number;
  size: number;
  /** 글자마다 왼쪽 끝과 오른쪽 끝. 어림한 자리라 조금 넉넉하다. */
  left: number[];
  right: number[];
}

/** 글줄이 아닌 자리에 적힌 것. 양식 칸이나 메모처럼 통째로 가린다. */
interface Whole {
  text: string;
  rect: Rect;
}

/** 한 페이지에서 읽은 것 */
export interface Leaf {
  page: string;
  /** 읽을 때 페이지가 보이던 방향과 그때의 크기 */
  turns: number;
  width: number;
  height: number;
  pieces: Piece[];
  /** 글자 인식으로 읽은 것. 이미 글로 적힌 것과 겹칠 수 있다. */
  scanned: Piece[];
  wholes: Whole[];
  /** 흐려서 읽지 못한 곳의 수 */
  missed: number;
  /** 거의 읽지 못한 페이지 */
  poor: boolean;
}

/** 가릴 만한 것 하나. rects 는 보이는 페이지에 대한 비율이다. */
export interface Hit {
  id: string;
  kind: PrivateKind;
  text: string;
  page: string;
  turns: number;
  rects: Rect[];
  /** 주민등록번호의 뒷자리만 덮는 자리. 앞뒤를 나눌 수 없으면 없다. */
  back?: Rect[] | undefined;
}

/** 글자 하나의 폭을 어림한다. 글꼴에서 알아낸 것이 없을 때 쓴다. */
const rough = (letter: string): number => (letter === ' ' ? 0.3 : letter > '\u2e80' ? 1 : /[A-Z@%]/.test(letter) ? 0.68 : /[.,:;'|ilI]/.test(letter) ? 0.28 : 0.55);

/** 페이지에 쓰인 글꼴마다 글자의 폭. 글자 크기에 대한 비율이다. */
async function widthsOf(page: PDFPageProxy): Promise<Map<string, Map<string, number>>> {
  const { fnArray, argsArray } = await page.getOperatorList();
  const fonts = new Map<string, Map<string, number>>();
  let now: Map<string, number> | undefined;
  const saved: (typeof now)[] = [];
  for (const [i, fn] of fnArray.entries()) {
    if (fn === OPS.save) saved.push(now);
    else if (fn === OPS.restore) now = saved.pop();
    else if (fn === OPS.setFont) {
      const [name] = argsArray[i] as [string];
      now = fonts.get(name);
      if (!now) fonts.set(name, (now = new Map()));
    } else if (fn === OPS.showText && now) {
      for (const glyph of argsArray[i][0] as ({ unicode?: string; width?: number } | number | null)[]) {
        if (glyph && typeof glyph === 'object' && glyph.unicode && glyph.width) now.set(glyph.unicode.normalize('NFC'), glyph.width / 1000);
      }
    }
  }
  return fonts;
}

/** 글 조각의 폭을 글자마다 나눈다. 남는 폭이 빈칸에 있는지 글자 사이에 있는지 알 수 없으면 둘 다 덮는다. */
export function spread(text: string, w: number, size: number, known?: Map<string, number>): Pick<Piece, 'left' | 'right'> {
  const own = Array.from({ length: text.length }, (_, i) => (known?.get(text[i]) ?? rough(text[i])) * size);
  const sum = own.reduce((total, each) => total + each, 0) || 1;
  const spaces = [...text].filter((letter) => letter === ' ').length;
  const rest = w - sum;
  const edges = (widths: number[]) => {
    let at = 0;
    return [0, ...widths.map((each) => (at += each))];
  };
  const ways = [edges(own.map((each) => (each * w) / sum))];
  // 많이 다르면 폭의 단위가 다른 글꼴이거나 눌러 쓴 글이라, 비율만 믿는다.
  const near = Math.abs(rest) < w * 0.3;
  if (near) ways.push(edges(own.map((each) => each + rest / own.length)));
  if (near && spaces) ways.push(edges(own.map((each, i) => each + (text[i] === ' ' ? rest / spaces : 0))));
  const pad = size * 0.06;
  const within = (value: number) => Math.min(w + pad, Math.max(-pad, value));
  return {
    left: own.map((_, i) => within(Math.min(...ways.map((way) => way[i])) - pad)),
    right: own.map((_, i) => within(Math.max(...ways.map((way) => way[i + 1])) + pad)),
  };
}

/** PDF 에 글로 적힌 것 */
async function written(page: PDFPageProxy, turns: number): Promise<Pick<Leaf, 'pieces' | 'wholes' | 'width' | 'height'>> {
  const view = page.getViewport({ scale: 1, rotation: (page.rotate + turns * 90) % 360 });
  const { items, styles } = await page.getTextContent();
  const fonts = items.length ? await widthsOf(page) : undefined;
  const pieces = items.flatMap((item): Piece[] => {
    if (!('str' in item) || !item.str.trim()) return [];
    const text = item.str.normalize('NFC');
    const [a, b, c, d, x, y] = Util.transform(view.transform, item.transform);
    const size = Math.hypot(c, d) || Math.hypot(a, b);
    if (!size) return [];
    if (styles[item.fontName]?.vertical) {
      // 세로쓰기는 글자 가운데를 지나는 줄을 따라 내려간다.
      const angle = Math.atan2(d, c) + Math.PI;
      const way = [Math.cos(angle), Math.sin(angle)];
      const w = Math.max(item.height, item.width);
      return [{ text, x: x - way[1] * size * -0.34, y: y + way[0] * size * -0.34, angle, w, size, ...spread(text, w, size) }];
    }
    return [{ text, x, y, angle: Math.atan2(b, a), w: item.width, size, ...spread(text, item.width, size, fonts?.get(item.fontName)) }];
  });
  const wholes = ((await page.getAnnotations()) as { rect: number[]; subtype?: string; hidden?: boolean; fieldValue?: unknown; contentsObj?: { str?: string }; url?: string }[]).flatMap(({ rect, fieldValue, contentsObj, url }): Whole[] => {
    const texts = [[fieldValue].flat().filter((value) => typeof value === 'string').join(' '), contentsObj?.str ?? '', url?.startsWith('mailto:') ? '' : (url ?? '')].filter((text) => text.trim());
    if (!texts.length) return [];
    const [x1, y1] = view.convertToViewportPoint(rect[0], rect[1]) as number[];
    const [x2, y2] = view.convertToViewportPoint(rect[2], rect[3]) as number[];
    const box = fit({ x: Math.min(x1, x2) / view.width, y: Math.min(y1, y2) / view.height, w: Math.abs(x2 - x1) / view.width, h: Math.abs(y2 - y1) / view.height });
    return texts.map((text) => ({ text: text.normalize('NFC'), rect: box }));
  });
  return { pieces, wholes, width: view.width, height: view.height };
}

/** 글자 인식으로 읽은 것. 기운 페이지는 원래 자리로 되돌린다. */
export function scannedPieces({ readings, tilt, width, height }: Pick<Layer, 'readings' | 'tilt' | 'width' | 'height'>): Piece[] {
  const [cos, sin] = [Math.cos(tilt), Math.sin(tilt)];
  return readings.map(({ text, x, y, w, size, spans }) => {
    const [across, down] = [x - width / 2, y - height / 2];
    const pad = size * 0.08;
    return {
      text,
      x: width / 2 + across * cos - down * sin,
      y: height / 2 + across * sin + down * cos,
      angle: tilt,
      w,
      size,
      left: spans.map(([left]) => left * w - pad),
      right: spans.map(([, right]) => right * w + pad),
    };
  });
}

/** 한 페이지의 글을 읽는다. 스캔한 자리는 글자 인식으로 읽고, 누웠거나 뒤집힌 스캔은 돌려 가며 읽는다. */
export async function readLeaf(doc: PDFDocumentProxy, index: number, turns: number, name: string, reader: Reader, signal: AbortSignal): Promise<Leaf[]> {
  const page = await doc.getPage(index + 1);
  const leaf: Leaf = { page: name, turns, scanned: [], missed: 0, poor: false, ...(await written(page, turns)) };
  // 복합기가 넣어 둔 글은 틀린 것이 많아, 이미 글이 있어도 그림에서 한 번 더 읽는다.
  let layer = await readScan(doc, index, turns, reader, signal, { again: true });
  let by = 0;
  while (layer?.poor && by < 3) {
    by++;
    const next = await readScan(doc, index, (turns + by) % 4, reader, signal, { again: true });
    if (next && !next.poor && next.readings.length) layer = next;
  }
  if (!layer) return [leaf];
  if (layer.poor) return [{ ...leaf, poor: true }];
  const missed = countMissed(layer);
  if (!by) return [{ ...leaf, scanned: scannedPieces(layer), missed }];
  return [leaf, { page: name, turns: (turns + by) % 4, width: layer.width, height: layer.height, pieces: [], scanned: scannedPieces(layer), wholes: [], missed, poor: false }];
}

/** 가는 방향이 같고 나란히 놓인 조각을 한 줄로 잇는다. */
export function rowsOf(page: string, pieces: Piece[]): { row: Row; pieces: Piece[]; starts: number[] }[] {
  const lines: { angle: number; low: number; size: number; own: { piece: Piece; at: number }[] }[] = [];
  const placed = pieces.map((piece) => {
    const [cos, sin] = [Math.cos(piece.angle), Math.sin(piece.angle)];
    return { piece, at: piece.x * cos + piece.y * sin, low: -piece.x * sin + piece.y * cos };
  });
  for (const { piece, at, low } of placed.sort((a, b) => a.low - b.low || a.at - b.at)) {
    const line = lines.find((each) => Math.abs(each.angle - piece.angle) < 0.02 && Math.abs(each.low - low) < Math.min(each.size, piece.size) * 0.5);
    if (line) line.own.push({ piece, at });
    else lines.push({ angle: piece.angle, low, size: piece.size, own: [{ piece, at }] });
  }
  return lines.map(({ own }) => {
    own.sort((a, b) => a.at - b.at);
    let text = '';
    let end = 0;
    const cells: Row['cells'] = [];
    const starts = own.map(({ piece, at }, i) => {
      const gap = at - end;
      const apart = gap > piece.size * 1.1;
      if (i) text += apart ? '\t' : gap > piece.size * 0.18 && !/\s$/.test(text) ? ' ' : '';
      end = Math.max(end, at + piece.w);
      const from = text.length;
      text += piece.text;
      // 한 칸의 글이 글꼴마다 나뉘어 있기도 하다.
      const last = cells.at(-1);
      if (last && !apart) [last.text, last.w] = [text.slice(last.from), end - last.x];
      else cells.push({ from, text: piece.text, x: at, w: piece.w });
      return from;
    });
    return { row: { page, text, cells }, pieces: own.map(({ piece }) => piece), starts };
  });
}

/** 줄 안의 글자들이 차지하는 자리. 기운 줄은 여러 토막으로 나누어 옆 줄까지 가리지 않게 한다. inset 은 첫 글자의 왼쪽을 남기는 비율이다. */
function cover({ pieces, starts }: { pieces: Piece[]; starts: number[] }, from: number, to: number, { width, height }: Pick<Leaf, 'width' | 'height'>, inset = 0): Rect[] {
  return pieces.flatMap((piece, i) => {
    const start = Math.max(0, from - starts[i]);
    const last = Math.min(piece.text.length, to - starts[i]) - 1;
    if (last < start) return [];
    const spared = from >= starts[i] ? inset * (piece.right[start] - piece.left[start]) : 0;
    const [left, right] = [Math.min(...piece.left.slice(start, last + 1)) + spared, Math.max(...piece.right.slice(start, last + 1))];
    const [cos, sin] = [Math.cos(piece.angle), Math.sin(piece.angle)];
    const [above, below] = [piece.size * 1.04, piece.size * 0.32];
    const parts = Math.max(1, Math.min(40, Math.ceil(((right - left) * Math.min(Math.abs(cos), Math.abs(sin))) / (piece.size * 0.35))));
    return Array.from({ length: parts }, (_, part) => {
      const [a, b] = [left + ((right - left) * part) / parts, left + ((right - left) * (part + 1)) / parts];
      const corners = [a, b].flatMap((along) => [-above, below].map((down) => [piece.x + along * cos - down * sin, piece.y + along * sin + down * cos]));
      const [xs, ys] = [corners.map(([x]) => x), corners.map(([, y]) => y)];
      const [x, y] = [Math.min(...xs), Math.min(...ys)];
      return fit({ x: x / width, y: y / height, w: (Math.max(...xs) - x) / width, h: (Math.max(...ys) - y) / height });
    });
  });
}

/** 페이지 밖으로 나간 것을 자른다. */
function fit({ x, y, w, h }: Rect): Rect {
  const [left, top] = [Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))];
  return { x: left, y: top, w: Math.max(0, Math.min(1, x + w) - left), h: Math.max(0, Math.min(1, y + h) - top) };
}

/** 앞의 것이 뒤의 것에 덮인 비율 */
const shared = (a: Rect, b: Rect): number => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? (w * h) / (a.w * a.h || 1) : 0;
};

/**
 * 주민등록번호의 뒷자리. 붙임표부터 덮는다. 글자 인식이 숫자를 빠뜨리거나 더 읽었을 수 있으므로 붙임표와 여섯 자리 다음 가운데 앞선 쪽에서 나눈다.
 * 열세 자리도 아니고 붙임표도 없으면 어디서 나눌지 알 수 없다.
 */
function backOf(spans: readonly Span[], textOf: (row: number) => string): (Span & { inset: number })[] {
  const letters = spans.flatMap(({ row, from, to }) => [...textOf(row).slice(from, to)].map((letter, i) => ({ row, at: from + i, dash: /[-~‐-―－～ㅡ─]/.test(letter), own: /\S/.test(letter) })));
  const signs = letters.filter(({ own }) => own);
  const numbers = signs.filter(({ dash }) => !dash);
  const dash = signs.findIndex((sign, i) => sign.dash && i > 4);
  const cut = Math.min(dash < 0 ? Infinity : dash, numbers.length === 13 ? signs.indexOf(numbers[5]) + 1 : Infinity);
  const first = signs[cut];
  if (!first) return [];
  const start = letters.indexOf(first);
  return spans.flatMap(({ row, from, to }) => {
    const at = letters.findIndex((letter, i) => i >= start && letter.row === row && letter.at >= from && letter.at < to);
    // 글자의 자리는 넉넉히 잡혀 있어, 붙임표의 왼쪽 끝부터 덮으면 앞 숫자가 잘려 보인다.
    return at < 0 ? [] : [{ row, from: letters[at].at, to, inset: letters[at].dash ? 0.35 : 0 }];
  });
}

/** 가린 자리들이 빠짐없이 덮었는지. 옮기거나 줄여서 조금이라도 드러나면 아니다. */
export function isCovered({ rects, turns }: Pick<Hit, 'rects' | 'turns'>, covers: readonly Mark[]): boolean {
  return rects.every((rect) => covers.some((mark) => shared(turned(rect, (mark.turns - turns + 4) % 4), mark.rect) > 0.97));
}

/** 스캔한 글줄 하나. rect 는 줄의 가운데에서 잰 높이이고, slope 는 오른쪽 끝까지 갈 때 내려가는 비율이다. */
export interface ScanLine {
  rect: Rect;
  slope: number;
}

/** 그을 때 맞출 글줄. 옆으로 누운 줄은 뺀다. */
export const linesIn = ({ scanned, width, height }: Leaf): ScanLine[] =>
  scanned.flatMap(({ angle, x, y, w, size }) => {
    if (Math.abs(angle) > 0.36) return [];
    const middle = y + (Math.sin(angle) * w) / 2;
    return [{ rect: fit({ x: x / width, y: (middle - size * 0.98) / height, w: (w * Math.cos(angle)) / width, h: (size * 1.28) / height }), slope: Math.abs(angle) < 0.003 ? 0 : (Math.tan(angle) * width) / height }];
  });

/** 기운 글줄을 따라 그은 자리. 가로로 곧게만 그으면 줄의 끝에서 글자가 드러난다. */
export function along({ rect, slope }: ScanLine, left: number, right: number): Rect[] {
  const parts = Math.max(1, Math.min(60, Math.ceil((Math.abs(slope) * (right - left)) / (rect.h * 0.3))));
  const wide = (right - left) / parts;
  const drop = Math.abs(slope * wide);
  return Array.from({ length: parts }, (_, i) => {
    const middle = left + wide * (i + 0.5);
    return fit({ x: left + wide * i, y: rect.y + slope * (middle - rect.x - rect.w / 2) - drop / 2, w: wide, h: rect.h + drop });
  });
}

/** 읽은 페이지들에서 가릴 만한 것을 찾는다. 이름은 모든 페이지를 함께 보아야 하므로 한꺼번에 찾는다. */
export function hitsIn(leaves: Leaf[]): Hit[] {
  const lines = leaves.flatMap((leaf) => [
    ...rowsOf(leaf.page, leaf.pieces).map((line) => ({ ...line, leaf, whole: undefined })),
    ...rowsOf(`${leaf.page} 스캔`, leaf.scanned).map((line) => ({ ...line, leaf, whole: undefined })),
    ...leaf.wholes.map(({ text, rect }, i) => ({ leaf, whole: rect, pieces: [], starts: [], row: { page: `${leaf.page} 칸 ${i}`, text: text.replace(/\s+/g, ' '), cells: [] } })),
  ]);
  const made: Hit[] = [];
  for (const { kind, text, spans } of findPrivate(lines.map(({ row }) => row))) {
    const { leaf } = lines[spans[0].row];
    const { page, turns } = leaf;
    const rectsOf = (parts: readonly (Span & { inset?: number })[]) => parts.flatMap(({ row, from, to, inset }) => (lines[row].whole ? [lines[row].whole] : cover(lines[row], from, to, leaf, inset))).filter(({ w, h }) => w > 0 && h > 0);
    const rects = rectsOf(spans);
    const parts = kind === 'resident' && !spans.some(({ row }) => lines[row].whole) ? rectsOf(backOf(spans, (row) => lines[row].row.text)) : [];
    const back = parts.length ? parts : undefined;
    if (!rects.length) continue; // 페이지 밖에 적혀 보이지 않는다
    // 글로도 적혀 있고 그림에서도 읽은 것은 하나로 보여 주되, 자리는 둘 다 가린다.
    const same = made.find((hit) => hit.page === page && hit.kind === kind && rects.some((rect) => hit.rects.some((own) => shared(turned(rect, (hit.turns - turns + 4) % 4), own) > 0.5)));
    const over = (list: Rect[]) => list.map((rect) => turned(rect, (same!.turns - turns + 4) % 4));
    if (same) {
      // 한쪽이라도 앞뒤를 나눌 수 없으면, 그쪽은 모두 가린다.
      if (same.back || back) same.back = [...(same.back ?? same.rects), ...over(back ?? rects)];
      same.rects.push(...over(rects));
    } else made.push({ id: '', kind, text, page, turns, rects, back });
  }
  const seen = new Map<string, number>();
  for (const hit of made) {
    // 페이지를 더 읽어도 고른 것이 바뀌지 않게, 순서가 아니라 내용으로 이름을 붙인다.
    const key = `${hit.page} ${hit.kind} ${hit.text}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
    hit.id = `${key} ${seen.get(key)}`;
  }
  return made;
}
