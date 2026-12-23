import type { PptxViewer } from '@aiden0z/pptx-renderer';
import { MAX_ROWS, rangeOf, readBook, type Book, type Borders, type Cell, type Edge, type Font, type Look, type Missing, type Range, type Run, type Sheet } from '../excel/book.ts';
import { inside, resolve, type Extra } from '../excel/conditions.ts';
import { drawingOf, drawingsIn, moveTo, toSlides, type Drawing, type ValuesOf } from '../excel/drawing.ts';
import { WIDEST, paginate, place, SMALLEST, type Grid, type Tile } from '../excel/pages.ts';
import { tableLook, type TableLook } from '../excel/table-style.ts';
import { shorter, show, type Shown } from '../excel/value.ts';
import { DomText, createStage, stagedText } from './dom-text.ts';
import type { Engine, Limit, PageSize } from './types.ts';

const PT = 96 / 72;
/** 칸의 양옆에 비우는 자리(px) */
const PAD = 3;
const FALLBACK = "'Malgun Gothic', '맑은 고딕', sans-serif";

const canvas = document.createElement('canvas').getContext('2d')!;
const familyOf = (name: string | undefined) => (name ? `'${name.replace(/['\\]/g, '')}', ${FALLBACK}` : FALLBACK);
function widthOf(text: string, { name, size = 11, bold, italic }: Font): number {
  canvas.font = `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${size * PT}px ${familyOf(name)}`;
  return canvas.measureText(text).width;
}

/** 모든 정함을 겹친 한 칸의 모양 */
interface Dressed extends Look {
  extra?: Extra;
}

const key = (row: number, column: number) => row * 16384 + column;

/** 쓰는 자리에서 이보다 더 나간 병합과 표는 줄이나 칸 전체를 고른 것으로 본다. */
const SLACK = { rows: 200, columns: 100 };

/** 시트 하나를 그릴 준비를 해 둔 것 */
class Paper {
  readonly sheet: Sheet;
  readonly grid: Grid;
  /** 화면에 나오는 전체 범위. 없으면 빈 시트이다. */
  readonly used?: Range;
  drawings: Drawing[] = [];
  private book: Book;
  private cells = new Map<number, Cell>();
  /** 병합한 칸. 왼쪽 위 칸에는 범위를, 나머지 칸에는 왼쪽 위 칸의 자리를 둔다. */
  private merged = new Map<number, Range>();
  private extraOf: ReturnType<typeof resolve>;
  /** 쓰는 자리 너머의 빈칸까지 이어 쓴 글. 페이지를 나눌 때 가운데를 자르지 않는다. */
  readonly spilled: Range[] = [];
  private columnLooks: (number | undefined)[] = [];
  private tables: { range: Range; at: (row: number, column: number) => TableLook }[];

  constructor(book: Book, sheet: Sheet, reach: { rows: number; columns: number }) {
    this.book = book;
    this.sheet = sheet;
    for (const cell of sheet.cells) this.cells.set(key(cell.row, cell.column), cell);
    this.used = this.findUsed();
    for (const range of sheet.merges) {
      const { bottom, right } = this.near(range);
      for (let row = range.top; row <= bottom; row++) for (let column = range.left; column <= right; column++) this.merged.set(key(row, column), range);
    }
    this.extraOf = resolve(sheet, book.palette);
    this.tables = sheet.tables.map((table) => ({ range: table.range, at: (row, column) => tableLook(table, book.palette, row, column) }));
    for (const { from, to, look } of sheet.columns) if (look !== undefined) for (let i = from; i <= Math.min(to, 1023); i++) this.columnLooks[i] = look;
    this.grid = { x: this.columnsAt(Math.max(reach.columns, (this.used?.right ?? 0) + 2 + SLACK.columns, 1)), y: [0] };
    this.spill();
    this.grid.y = this.rowsAt(Math.max(reach.rows, (this.used?.bottom ?? 0) + 2, 1));
  }

  /** 열이나 줄 전체를 병합하거나 표로 만든 것은 쓰는 자리에서 조금 더 간 곳까지만 본다. */
  private near({ top, left, bottom, right }: Range, used = this.used): Range {
    return { top, left, bottom: Math.min(bottom, (used?.bottom ?? 0) + SLACK.rows), right: Math.min(right, (used?.right ?? 0) + SLACK.columns) };
  }

  /** 값이나 테두리가 있는 자리. 바탕만 칠한 칸은 바로 곁에 있을 때만 넣는다. */
  private findUsed(): Range | undefined {
    const used: Range = { top: Infinity, left: Infinity, bottom: -1, right: -1 };
    const add = (range: Range) => {
      used.top = Math.min(used.top, range.top);
      used.left = Math.min(used.left, range.left);
      used.bottom = Math.max(used.bottom, range.bottom);
      used.right = Math.max(used.right, range.right);
    };
    const one = ({ row, column }: Cell): Range => ({ top: row, bottom: row, left: column, right: column });
    const filled: Cell[] = [];
    for (const cell of this.sheet.cells) {
      const { fill, borders } = this.book.looks[cell.look] ?? this.book.looks[0];
      if ((cell.value !== undefined && cell.value !== '') || borders.left || borders.right || borders.top || borders.bottom) add(one(cell));
      else if (fill && fill !== '#ffffff') filled.push(cell);
    }
    const near = { bottom: used.bottom + 3, right: used.right + 3 };
    if (used.bottom >= 0) for (const cell of filled) if (cell.row <= near.bottom && cell.column <= near.right) add(one(cell));
    const known = { ...used };
    const wide = [...this.sheet.tables.map(({ range }) => range), ...this.sheet.merges.filter(({ top, left }) => inside(used, top, left))];
    for (const range of wide) {
      // 끝없이 잡은 것은 쓰는 자리를 늘리지 않는다.
      const { bottom, right } = this.near(range, known);
      add({ ...range, bottom: bottom < range.bottom ? Math.max(range.top, known.bottom) : bottom, right: right < range.right ? Math.max(range.left, known.right) : right });
    }
    return used.bottom < 0 ? undefined : used;
  }

  /** 쓰는 자리의 끝을 넘어 이어지는 글까지 넣는다. 아주 긴 글은 화면에 채워 읽을 수 있는 너비까지만 따라간다. */
  private spill(): void {
    const { used, grid: { x } } = this;
    if (!used) return;
    const ends = new Map<number, { first: Cell; last: Cell }>();
    for (const cell of this.sheet.cells) {
      if (this.empty(cell.row, cell.column)) continue;
      const end = ends.get(cell.row);
      if (!end) ends.set(cell.row, { first: cell, last: cell });
      else if (cell.column > end.last.column) end.last = cell;
      else if (cell.column < end.first.column) end.first = cell;
    }
    // 옆으로 나눠도 마지막 페이지에 들어갈 만큼만 넓힌다.
    const wide = { ...used, left: 0, right: Math.max(used.right, x.findLastIndex((at) => at <= x[used.right] + WIDEST) - 1) };
    const end = x[used.right + 1];
    let [from, to] = [x[used.left], end];
    for (const { first, last } of ends.values()) {
      if (!inside(used, first.row, first.column)) continue;
      for (const cell of first === last ? [first] : [first, last]) {
        const look = this.lookAt(cell.row, cell.column);
        const { side, wraps } = flowOf(cell, look);
        if (!this.spreads(cell, look, wraps) || look.horizontal === 'centerContinuous') continue;
        const need = widest(String(cell.value), look.font) + PAD * 2 + look.indent * 9;
        if (need <= x[cell.column + 1] - x[cell.column]) continue;
        const [left, right] = this.reach(cell.row, cell.column, need, wide, side);
        if (right > end) this.spilled.push({ top: cell.row, bottom: cell.row, left: cell.column, right: x.indexOf(right) - 1 });
        [from, to] = [Math.min(from, left), Math.max(to, right)];
      }
    }
    used.left = Math.min(used.left, x.indexOf(from));
    used.right = Math.max(used.right, x.indexOf(to) - 1);
  }

  /** 옆의 빈칸까지 이어 쓰는 글인가 */
  private spreads(cell: Cell, look: Look, wraps: boolean): boolean {
    return typeof cell.value === 'string' && !cell.error && !wraps && !this.merged.has(key(cell.row, cell.column)) && !look.shrink && !look.turn && look.horizontal !== 'fill';
  }

  private columnsAt(count: number): number[] {
    const { sheet, book } = this;
    const normal = book.looks[0].font;
    // 너비는 기본 글꼴의 숫자 하나를 단위로 적혀 있다.
    const digit = Math.max(1, Math.round(digitOf(normal)));
    const px = (letters: number) => Math.trunc(((256 * letters + Math.trunc(128 / digit)) / 256) * digit);
    const basic = sheet.defaultWidth ? px(sheet.defaultWidth) : Math.ceil((sheet.baseWidth * digit + 5) / 8) * 8;
    const at = [0];
    for (let i = 0; i < count; i++) {
      const info = sheet.columns.find(({ from, to }) => i >= from && i <= to);
      at.push(at[i] + (info?.hidden ? 0 : info?.width === undefined ? basic : px(info.width)));
    }
    return at;
  }

  private rowsAt(count: number): number[] {
    const { sheet, book } = this;
    const basic = (sheet.defaultHeight ?? ((book.looks[0].font.size ?? 11) * 1.5)) * PT;
    const loose = this.looseRows(basic);
    const at = [0];
    for (let i = 0; i < count; i++) {
      const info = sheet.rows.get(i);
      const height = info ? (info.hidden ? 0 : info.height ? info.height * PT : (loose.get(i) ?? basic)) : sheet.hideRows ? 0 : basic;
      at.push(at[i] + Math.round(height));
    }
    return at;
  }

  /** 높이를 적지 않은 줄은 엑셀이 열 때 글에 맞춘다. 다른 프로그램이 만든 파일이 그렇다. */
  private looseRows(basic: number): Map<number, number> {
    const heights = new Map<number, number>();
    const waiting: [number, HTMLElement][] = [];
    for (const cell of this.sheet.cells) {
      const info = this.sheet.rows.get(cell.row);
      if (!info || info.height || info.hidden || cell.value === undefined || this.merged.has(key(cell.row, cell.column))) continue;
      const look = this.lookAt(cell.row, cell.column);
      const tall = (look.font.size ?? 11) * PT * 1.36;
      if (tall > basic) heights.set(cell.row, Math.max(heights.get(cell.row) ?? 0, tall));
      const text = String(cell.value);
      const width = this.grid.x[cell.column + 1] - this.grid.x[cell.column];
      if (!look.wrap || !width || (!text.includes('\n') && widthOf(text, look.font) < width - PAD * 2)) continue;
      const box = document.createElement('div');
      box.style.cssText = `width:${width}px;padding:0 ${PAD}px;box-sizing:border-box;white-space:pre-wrap;overflow-wrap:anywhere`;
      this.write(box, cell, look, { text });
      waiting.push([cell.row, box]);
    }
    if (waiting.length) {
      const stage = createStage();
      stage.append(...waiting.map(([, box]) => box));
      for (const [row, box] of waiting) heights.set(row, Math.max(heights.get(row) ?? basic, box.offsetHeight + 2));
      stage.remove();
    }
    return heights;
  }

  lookAt(row: number, column: number): Dressed {
    const { looks } = this.book;
    const cell = this.cells.get(key(row, column));
    const base = looks[cell?.look ?? this.sheet.rows.get(row)?.look ?? this.columnLooks[column] ?? 0] ?? looks[0];
    const table = this.tables.find(({ range }) => inside(range, row, column))?.at(row, column);
    const extra = this.extraOf(row, column);
    if (!table && !extra) return base;
    const made: Dressed = { ...base, extra };
    if (table) {
      const plain = looks[0].font;
      made.fill = base.fill ?? table.fill;
      made.borders = { ...table.borders, ...base.borders };
      // 칸에 따로 정하지 않은 글자색과 굵기만 표 모양을 따른다.
      made.font = { ...base.font, ...(base.font.color === plain.color && table.font.color && { color: table.font.color }), ...(table.font.bold && { bold: true }) };
    }
    if (extra?.fill) made.fill = extra.fill;
    // 앞선 조건이 이긴다.
    for (const change of [...(extra?.changes ?? [])].reverse()) {
      made.font = { ...made.font, ...change.font };
      made.fill = change.fill ?? made.fill;
      made.borders = { ...made.borders, ...change.borders };
      made.format = change.format ?? made.format;
    }
    return made;
  }

  /** 보여 줄 글. 숫자가 칸보다 길면 엑셀처럼 줄이거나 #으로 채운다. */
  private shownIn(cell: Cell, look: Look, room: number): Shown {
    const { value } = cell;
    if (value === undefined || (value === 0 && this.sheet.hideZeros)) return { text: '' };
    if (cell.error) return { text: String(value) };
    const shown = show(value, look.format, this.book.date1904);
    if (typeof value !== 'number' || look.shrink || look.turn) return shown;
    // 칸의 너비는 숫자 하나의 폭을 반올림해 정한 것이므로, 글의 폭도 그만큼 줄여 견준다.
    const digit = digitOf(look.font);
    const share = Math.min(1, Math.round(digit) / digit);
    const fits = (text: string) => (widthOf(text, look.font) + widthOf(shown.left ?? '', look.font)) * share <= room + 1;
    if (fits(shown.text)) return shown;
    const short = /^general$/i.test(look.format) ? shorter(value, fits) : undefined;
    return short !== undefined ? { ...shown, text: short } : { text: '#'.repeat(Math.max(1, Math.floor(room / widthOf('#', look.font)))) };
  }

  private write(host: HTMLElement, { runs }: Pick<Cell, 'runs'>, look: Look, { text, color }: Shown): void {
    dress(host, { ...look.font, ...(color && { color }) });
    if (!runs || runs.map((run) => run.text).join('') !== text) return host.append(text);
    for (const { text: piece, font } of runs as Run[]) {
      const span = document.createElement('span');
      if (font) dress(span, { ...font, name: font.name ?? look.font.name });
      span.textContent = piece;
      host.append(span);
    }
  }

  private empty(row: number, column: number): boolean {
    const value = this.cells.get(key(row, column))?.value;
    return (value === undefined || value === '') && !this.merged.has(key(row, column));
  }

  /** 줄바꿈하지 않는 글은 옆의 빈칸까지 이어 쓴다. 이어 쓸 수 있는 왼쪽과 오른쪽 끝(px) */
  private reach(row: number, column: number, need: number, { left, right }: Range, side: string): [number, number] {
    const { x } = this.grid;
    let [from, to] = [column, column + 1];
    const own = x[to] - x[from];
    const half = side === 'center' ? (need - own) / 2 : need - own;
    if (side !== 'right') while (to <= right && x[to] - x[column + 1] < half && this.empty(row, to)) to++;
    if (side === 'right' || side === 'center') while (from > left && x[column] - x[from] < half && this.empty(row, from - 1)) from--;
    return [x[from], x[to]];
  }

  /** 한 묶음의 칸을 그린다. */
  draw(host: HTMLElement, { range, dx, dy }: Tile): void {
    const { x, y } = this.grid;
    const under = document.createDocumentFragment();
    const over = document.createDocumentFragment();
    const seen = new Set<Range>();
    const edges = new Edges();
    for (let row = range.top; row <= range.bottom; row++) {
      if (y[row + 1] === y[row]) continue;
      for (let column = range.left; column <= range.right; column++) {
        if (x[column + 1] === x[column]) continue;
        const area = this.merged.get(key(row, column));
        const look = this.lookAt(row, column);
        edges.add(row, column, area ? around(look.borders, area, row, column) : look.borders);
        if (this.sheet.gridLines) edges.add(row, column, area ? around(GRID, area, row, column) : GRID, true);
        if (area) {
          if (seen.has(area)) continue;
          seen.add(area);
        }
        // 병합한 칸은 왼쪽 위 칸이 다른 페이지에 있어도 그 글을 보여 준다.
        const [top, left] = area ? [area.top, area.left] : [row, column];
        const cell = this.cells.get(key(top, left));
        const own = area ? this.lookAt(top, left) : look;
        const box = area
          ? { x: x[Math.max(left, range.left)], y: y[Math.max(top, range.top)], right: x[Math.min(area.right, range.right) + 1], bottom: y[Math.min(area.bottom, range.bottom) + 1] }
          : { x: x[column], y: y[row], right: x[column + 1], bottom: y[row + 1] };
        const [width, height] = [box.right - box.x, box.bottom - box.y];
        const at = `left:${box.x + dx}px;top:${box.y + dy}px;width:${width}px;height:${height}px;`;
        if (own.fill || own.extra?.bar || own.borders.down || own.borders.up) {
          const back = document.createElement('div');
          back.className = 'xl-back';
          back.style.cssText = at;
          if (own.fill) back.style.background = own.fill;
          if (own.extra?.bar) back.append(barOf(own.extra.bar));
          if (own.borders.down || own.borders.up) back.append(slantOf(own.borders, width, height));
          under.append(back);
        }
        if (own.extra?.icon) {
          const icon = document.createElement('div');
          icon.className = 'xl-icon';
          icon.style.cssText = `${at}color:${own.extra.icon.color};font-size:${(own.font.size ?? 11) * PT}px`;
          icon.dataset.mark = own.extra.icon.mark;
          over.append(icon);
        }
        if (cell?.value === undefined || cell.value === '' || own.extra?.alone) continue;
        over.append(this.textBox(cell, own, { x: box.x, width, height, top: box.y + dy }, range, dx));
      }
    }
    host.append(under);
    edges.draw(host, this.grid, dx, dy, range);
    host.append(over);
  }

  private textBox(cell: Cell, look: Dressed, box: { x: number; width: number; height: number; top: number }, range: Range, dx: number): HTMLElement {
    const { value } = cell;
    const indent = look.indent * 9;
    const { side, wraps } = flowOf(cell, look);
    const room = box.width - PAD * 2 - indent;
    const shown = this.shownIn(cell, look, room);
    let font = look.font;
    const natural = () => widest(shown.text, font);
    if (look.shrink && !wraps && natural() > room) font = { ...font, size: Math.max(1, ((font.size ?? 11) * room) / natural()) };

    let [from, to] = [box.x, box.x + box.width];
    if (this.spreads(cell, look, wraps)) {
      const need = natural() + PAD * 2 + indent;
      if (look.horizontal === 'centerContinuous') {
        // 뒤에 이어지는 같은 정렬의 빈칸까지가 한 칸이다.
        let last = cell.column + 1;
        while (last <= range.right && this.empty(cell.row, last) && this.lookAt(cell.row, last).horizontal === 'centerContinuous') last++;
        to = this.grid.x[last];
      } else if (need > box.width) [from, to] = this.reach(cell.row, cell.column, need, range, side);
    }

    const made = document.createElement('div');
    made.className = 'xl-cell';
    const inner = document.createElement('div');
    // 가운데 맞춤은 넘친 쪽이 달라도 제 칸의 가운데를 지킨다.
    const shift = side === 'center' ? box.x + box.width / 2 - (from + to) / 2 : 0;
    made.style.cssText = `left:${from + dx}px;top:${box.top}px;width:${to - from}px;height:${box.height}px;justify-content:${{ top: 'flex-start', center: 'center' }[look.vertical] ?? (['justify', 'distributed'].includes(look.vertical) ? 'flex-start' : 'flex-end')}`;
    inner.style.cssText = `text-align:${side};padding:0 ${PAD + (side === 'right' ? indent : 0)}px 0 ${PAD + (side === 'right' ? 0 : indent)}px;white-space:${wraps ? 'pre-wrap' : 'pre'}`;
    if (wraps) inner.style.overflowWrap = 'anywhere';
    if (side === 'center' && !wraps) {
      inner.style.position = 'relative';
      inner.style.left = `${shift}px`;
      // 칸보다 긴 글도 가운데에 둔다.
      inner.style.alignSelf = 'center';
    }
    this.write(inner, cell, { ...look, font }, shown);
    // 들어간다고 본 숫자가 조금 넘치면 글자 사이를 좁힌다.
    const over = typeof value === 'number' && !look.turn && !wraps ? natural() + widthOf(shown.left ?? '', font) - room : 0;
    if (over > 0) inner.style.letterSpacing = `${-over / (shown.text.length + (shown.left?.length ?? 0))}px`;
    if (shown.left) {
      const mark = document.createElement('span');
      mark.className = 'xl-left';
      mark.textContent = shown.left;
      inner.prepend(mark);
    }
    if (look.turn) turn(made, inner, look.turn);
    made.append(inner);
    return made;
  }
}

/** 가장 넓은 숫자의 폭 */
const digitOf = (font: Font): number => Math.max(...[...'0123456789'].map((letter) => widthOf(letter, font)));

const widest = (text: string, font: Font): number => Math.max(...text.split('\n').map((line) => widthOf(line, font)));

/** 글이 놓이는 쪽과, 칸 안에서 줄을 바꾸는지 */
function flowOf({ value, error }: Cell, { horizontal, wrap }: Look): { side: string; wraps: boolean } {
  const general = error || typeof value === 'boolean' ? 'center' : typeof value === 'number' ? 'right' : 'left';
  const side = { general, left: 'left', right: 'right', center: 'center', centerContinuous: 'center', distributed: 'center', justify: 'justify', fill: 'left' }[horizontal] ?? general;
  return { side, wraps: wrap || horizontal === 'justify' || horizontal === 'distributed' };
}

function dress(host: HTMLElement, { name, size, color, bold, italic, underline, strike, raised }: Font): void {
  const { style } = host;
  if (name) style.fontFamily = familyOf(name);
  if (size) style.fontSize = `${size * PT}px`;
  if (color) style.color = /^[\da-f]{6}$/i.test(color) ? `#${color}` : color;
  if (bold !== undefined) style.fontWeight = bold ? 'bold' : 'normal';
  if (italic) style.fontStyle = 'italic';
  if (underline || strike) style.textDecoration = `${underline ? 'underline ' : ''}${strike ? 'line-through' : ''}`;
  if (raised) {
    style.verticalAlign = raised;
    style.fontSize = `${(size ?? 11) * PT * 0.65}px`;
  }
}

/** 90도와 세로쓰기는 글의 흐름을 바꾸고, 비스듬한 글은 그대로 돌린다. */
function turn(box: HTMLElement, inner: HTMLElement, angle: number): void {
  const { style } = inner;
  if (angle === 255) style.cssText += ';writing-mode:vertical-rl;text-orientation:upright;align-self:center;padding:3px 0';
  else if (angle === 90 || angle === 180) style.cssText += `;writing-mode:vertical-rl;text-orientation:sideways;align-self:center;padding:3px 0${angle === 90 ? ';transform:rotate(180deg)' : ''}`;
  else {
    style.cssText += `;align-self:center;transform:rotate(${angle > 90 ? angle - 90 : -angle}deg)`;
    box.style.justifyContent = 'center';
  }
}

function barOf({ from, to, color }: NonNullable<Extra['bar']>): HTMLElement {
  const bar = document.createElement('i');
  bar.style.cssText = `left:${from * 100}%;width:${(to - from) * 100}%;background:${color}`;
  return bar;
}

const SVG = 'http://www.w3.org/2000/svg';
function slantOf({ down, up }: Borders, width: number, height: number): SVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  const line = ({ color, style }: Edge, y1: number, y2: number) => {
    const made = document.createElementNS(SVG, 'line');
    for (const [name, value] of Object.entries({ x1: 0, y1, x2: width, y2, stroke: color, 'stroke-width': STROKES[style]?.[0] ?? 1 })) made.setAttribute(name, String(value));
    svg.append(made);
  };
  if (down) line(down, 0, height);
  if (up) line(up, height, 0);
  return svg;
}

const STROKES: Record<string, [width: number, css: string]> = {
  hair: [1, 'dotted'], dotted: [1, 'dotted'], dashed: [1, 'dashed'], dashDot: [1, 'dashed'], dashDotDot: [1, 'dashed'], thin: [1, 'solid'],
  mediumDashed: [2, 'dashed'], mediumDashDot: [2, 'dashed'], mediumDashDotDot: [2, 'dashed'], slantDashDot: [2, 'dashed'], medium: [2, 'solid'], double: [3, 'double'], thick: [3, 'solid'],
};
const RANK = Object.keys(STROKES);
const faint: Edge = { style: 'thin', color: '#d4d4d4' };
const GRID: Borders = { right: faint, bottom: faint };

/** 병합한 칸은 바깥 테두리만 보인다. */
const around = ({ left, right, top, bottom }: Borders, area: Range, row: number, column: number): Borders => ({
  left: column === area.left ? left : undefined,
  right: column === area.right ? right : undefined,
  top: row === area.top ? top : undefined,
  bottom: row === area.bottom ? bottom : undefined,
});

/** 이웃한 두 칸이 한 선을 함께 쓰므로, 굵은 쪽을 골라 이어서 긋는다. */
class Edges {
  private across = new Map<number, Edge>();
  private down = new Map<number, Edge>();

  add(row: number, column: number, { left, right, top, bottom }: Borders, weak = false): void {
    const put = (list: Map<number, Edge>, at: number, edge: Edge | undefined) => {
      const now = list.get(at);
      if (edge && (!now || (!weak && RANK.indexOf(edge.style) > RANK.indexOf(now.style)))) list.set(at, edge);
    };
    put(this.across, key(row, column), top);
    put(this.across, key(row + 1, column), bottom);
    put(this.down, key(row, column), left);
    put(this.down, key(row, column + 1), right);
  }

  draw(host: HTMLElement, { x, y }: Grid, dx: number, dy: number, range: Range): void {
    const same = (a: Edge | undefined, b: Edge | undefined) => a?.style === b?.style && a?.color === b?.color;
    const line = (edge: Edge, flat: boolean, at: number, from: number, to: number) => {
      const [width, css] = STROKES[edge.style] ?? STROKES.thin;
      const made = document.createElement('div');
      made.className = 'xl-line';
      const start = at - Math.floor(width / 2) - (width === 1 ? 1 : 0);
      made.style.cssText = flat
        ? `left:${from + dx - 1}px;top:${start + dy}px;width:${to - from + 1}px;border-top:${width}px ${css} ${edge.color}`
        : `left:${start + dx}px;top:${from + dy - 1}px;height:${to - from + 1}px;border-left:${width}px ${css} ${edge.color}`;
      host.append(made);
    };
    for (let row = range.top; row <= range.bottom + 1; row++) {
      for (let from = range.left; from <= range.right; ) {
        const edge = this.across.get(key(row, from));
        let to = from + 1;
        while (to <= range.right && same(this.across.get(key(row, to)), edge)) to++;
        if (edge) line(edge, true, y[row], x[from], x[to]);
        from = to;
      }
    }
    for (let column = range.left; column <= range.right + 1; column++) {
      for (let from = range.top; from <= range.bottom; ) {
        const edge = this.down.get(key(from, column));
        let to = from + 1;
        while (to <= range.bottom && same(this.down.get(key(to, column)), edge)) to++;
        if (edge) line(edge, false, x[column], y[from], y[to]);
        from = to;
      }
    }
  }
}

interface Page extends PageSize {
  paper: Paper;
  tiles: Tile[];
  /** 같은 시트에서 몇 번째 페이지인가 */
  number: number;
  count: number;
  /** 얹은 것을 그리는 슬라이드의 번호 */
  slide?: number;
}

const LIMITS: Record<Missing, Omit<Limit, 'pages'>> = {
  values: { text: '계산된 값이 없는 수식이 있습니다', detail: '다른 프로그램이 만든 파일입니다. 엑셀에서 열어 한 번 저장하면 값이 보입니다.' },
  rows: { text: `긴 시트는 앞의 ${MAX_ROWS.toLocaleString('ko-KR')}줄만 보여 줍니다` },
  sparklines: { text: '칸 안의 작은 차트(스파크라인)는 표시하지 않습니다' },
  comments: { text: '칸에 단 메모는 표시하지 않습니다' },
  rules: { text: '수식으로 정한 조건부 서식은 표시하지 않습니다' },
  outside: { text: '인쇄 영역 밖의 내용은 보이지 않습니다', detail: '이 시트는 인쇄할 곳이 정해져 있어 그곳만 보여 줍니다. 엑셀에서 인쇄 영역을 해제하고 저장하면 모두 보입니다.' },
  charts: { text: '폭포, 트리맵 같은 새 차트는 표시하지 않습니다' },
};

/** 큰 차트 시트가 쓰는 크기 */
const CHART: Range = { top: 0, left: 0, bottom: 0, right: 0 };

async function papersOf(book: Book): Promise<{ paper: Paper; pages: Page[] }[]> {
  const made = [];
  for (const sheet of book.sheets) {
    const drawn = sheet.drawing && book.zip.file(sheet.drawing) ? await drawingOf(book.zip, sheet.drawing) : undefined;
    const paper = new Paper(book, sheet, drawn ?? { rows: 0, columns: 0 });
    const { grid } = paper;
    if (sheet.chart) grid.x = [0, SMALLEST.width], (grid.y = [0, SMALLEST.height]);
    if (drawn) paper.drawings = drawingsIn(drawn.root, sheet.drawing!, grid, () => sheet.missing.add('charts'));
    if (sheet.chart) {
      const box = { x: 0, y: 0, w: SMALLEST.width, h: SMALLEST.height };
      for (const drawing of paper.drawings) drawing.box = box;
      made.push({ paper, pages: [{ paper, tiles: [{ range: CHART, dx: 0, dy: 0 }], ...SMALLEST, number: 0, count: 1 }] });
      continue;
    }
    const lines = (at: number[], from: number, to: number): [number, number] => {
      const start = Math.max(0, at.findLastIndex((line) => line <= from));
      const end = at.findIndex((line) => line >= to);
      return [Math.min(start, at.length - 2), (end < 0 ? at.length - 1 : Math.max(end, start + 1)) - 1];
    };
    const covers = paper.drawings.map(({ box }): Range => {
      const [left, right] = lines(grid.x, box.x, box.x + box.w);
      const [top, bottom] = lines(grid.y, box.y, box.y + box.h);
      return { left, right, top, bottom };
    });
    const whole = [...(paper.used ? [paper.used] : []), ...covers].reduce<Range | undefined>(
      (sum, each) => (sum ? { top: Math.min(sum.top, each.top), left: Math.min(sum.left, each.left), bottom: Math.max(sum.bottom, each.bottom), right: Math.max(sum.right, each.right) } : each),
      undefined,
    );
    // 줄이나 칸 전체를 인쇄 영역으로 정했으면 쓰는 자리까지만 본다.
    const last = { row: Math.min(grid.y.length - 2, (whole?.bottom ?? 0) + 2), column: Math.min(grid.x.length - 2, (whole?.right ?? 0) + 2) };
    const areas = (sheet.areas.length && whole ? sheet.areas : whole ? [whole] : []).map((area) => ({
      top: area.top,
      left: area.left,
      bottom: Math.min(area.bottom, Number.isFinite(area.bottom) ? last.row : whole!.bottom),
      right: Math.min(area.right, Number.isFinite(area.right) ? last.column : whole!.right),
    }));
    const kept = (row: number, column: number) => areas.some((area) => inside(area, row, column));
    if (sheet.areas.length && (sheet.cells.some(({ row, column, value }) => value !== undefined && value !== '' && !kept(row, column)) || covers.some(({ top, left }) => !kept(top, left)))) sheet.missing.add('outside');
    const keep = [...sheet.merges.filter(({ bottom, right }) => Number.isFinite(bottom + right)), ...covers, ...paper.spilled];
    const parts = areas.filter(({ top, left, bottom, right }) => top <= bottom && left <= right).flatMap((area) => paginate(sheet, area, grid, keep));
    const pages = parts.map((part, number): Page => ({ paper, ...place(part, grid), number, count: parts.length }));
    // 빈 시트도 차례를 알 수 있게 한 페이지로 보여 준다.
    if (!pages.length) pages.push({ paper, tiles: [], ...SMALLEST, number: 0, count: 1 });
    made.push({ paper, pages });
  }
  return made;
}

/** "'1월 매출'!$B$2:$B$5" 가 가리키는 값. 숨긴 시트의 것은 찾지 못한다. */
function valuesIn(book: Book): ValuesOf {
  return (address) => {
    const [, quoted, name = quoted?.replaceAll("''", "'"), place] = /^(?:'((?:[^']|'')+)'|([^'!]+))!(.+)$/.exec(address.trim()) ?? [];
    const sheet = book.sheets.find((each) => each.name === name);
    const range = place && rangeOf(place);
    if (!sheet || !range || (range.bottom - range.top + 1) * (range.right - range.left + 1) > MAX_ROWS) return undefined;
    const found = new Map(sheet.cells.filter(({ row, column }) => inside(range, row, column)).map((cell) => [key(cell.row, cell.column), cell]));
    const values = [];
    for (let row = range.top; row <= range.bottom; row++) {
      for (let column = range.left; column <= range.right; column++) {
        const cell = found.get(key(row, column));
        values.push({ value: cell?.error ? undefined : cell?.value, format: book.looks[cell?.look ?? 0]?.format ?? 'General' });
      }
    }
    return values;
  };
}

/** 페이지마다 얹은 것을 한 장으로 옮겨 PPTX 엔진에 맡긴다. */
async function slidesFor(book: Book, pages: Page[]): Promise<{ viewer: PptxViewer } | undefined> {
  const slides: { from: string; nodes: Element[] }[] = [];
  const size = { width: 0, height: 0 };
  for (const page of pages) {
    const { x, y } = page.paper.grid;
    const nodes: Element[] = [];
    for (const { range, dx, dy } of page.tiles) {
      const area = { x: x[range.left], y: y[range.top], right: x[range.right + 1], bottom: y[range.bottom + 1] };
      for (const { box, node } of page.paper.drawings) {
        // 두 페이지에 걸친 것은 양쪽에 모두 그린다. 살짝 닿은 것은 제 페이지에만 둔다.
        const shared = Math.min(box.x + box.w, area.right) - Math.max(box.x, area.x);
        const height = Math.min(box.y + box.h, area.bottom) - Math.max(box.y, area.y);
        if (shared < Math.min(4, box.w) || height < Math.min(4, box.h)) continue;
        const copy = node.cloneNode(true) as Element;
        moveTo(copy, { ...box, x: box.x + dx, y: box.y + dy });
        nodes.push(copy);
      }
    }
    if (!nodes.length) continue;
    page.slide = slides.length;
    slides.push({ from: page.paper.sheet.drawing!, nodes });
    size.width = Math.max(size.width, page.width);
    size.height = Math.max(size.height, page.height);
  }
  if (!slides.length) return undefined;
  const { PptxViewer, RECOMMENDED_ZIP_LIMITS, buildPresentation, parseZipLazyMedia } = await import('@aiden0z/pptx-renderer');
  const viewer = new PptxViewer(document.createElement('div'), { pdfjs: false });
  viewer.load(buildPresentation(await parseZipLazyMedia(await toSlides(book.zip, slides, size, valuesIn(book)), RECOMMENDED_ZIP_LIMITS), { lazySlides: true }));
  return { viewer };
}

export async function openXlsx(data: ArrayBuffer): Promise<Engine> {
  const book = await readBook(data);
  await document.fonts.ready;
  const papers = await papersOf(book);
  const pages = papers.flatMap((each) => each.pages);
  const { viewer } = (await slidesFor(book, pages)) ?? {};
  const stage = createStage();
  let staged: (() => void) | undefined;

  const limits: Limit[] = [];
  for (const [kind, limit] of Object.entries(LIMITS)) {
    const where = pages.flatMap(({ paper, number }, i) => (paper.sheet.missing.has(kind as Missing) && number === 0 ? [i] : []));
    if (where.length) limits.push({ ...limit, pages: where });
  }
  if (book.hiddenSheets) limits.push({ text: `숨긴 시트 ${book.hiddenSheets}개는 보이지 않습니다` });

  const build = (index: number, host: HTMLElement, scale: number): (() => void) => {
    const page = pages[index];
    const root = document.createElement('div');
    root.className = 'xl-page';
    root.style.cssText = `width:${page.width}px;height:${page.height}px;transform:scale(${scale})`;
    if (!page.paper.sheet.chart) for (const tile of page.tiles) page.paper.draw(root, tile);
    host.replaceChildren(root);
    let handle: ReturnType<PptxViewer['renderSlideToContainer']> | undefined;
    if (viewer && page.slide !== undefined) {
      const over = document.createElement('div');
      over.className = 'xl-over';
      root.append(over);
      handle = viewer.renderSlideToContainer(page.slide, over, 1);
      if (handle) handle.element.style.backgroundColor = 'transparent';
    }
    return () => {
      handle?.dispose();
      host.replaceChildren();
    };
  };

  return {
    pages,
    complete: true,
    limits,
    placeOf: (index) => {
      const { paper, number, count } = pages[index];
      return count > 1 ? `${paper.sheet.name} ${number + 1}/${count}페이지` : paper.sheet.name;
    },
    render: async (index, host, scale) => build(index, host, scale),
    text: async (index) =>
      stagedText(() => {
        staged?.();
        staged = build(index, stage, 1);
        return new DomText(stage.firstElementChild as HTMLElement);
      }),
    outline: async () => pages.flatMap(({ paper, number }, page) => (number ? [] : [{ title: paper.sheet.name, level: 0, page }])),
    close() {
      staged?.();
      stage.remove();
      viewer?.destroy();
    },
  };
}
