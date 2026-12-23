import type { Range, Sheet } from './book.ts';

/** 0부터 세는 줄이나 칸마다의 시작 자리(px). 끝 자리가 하나 더 있다. */
export interface Grid {
  x: number[];
  y: number[];
}
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
/** 한 페이지에 놓을 줄과 칸의 묶음. 되풀이하는 제목이 앞에 온다. 끝은 넣지 않는다. */
export interface Part {
  rows: [from: number, to: number][];
  columns: [from: number, to: number][];
}
/** 놓을 자리(px). 격자의 자리에 dx, dy 를 더한 곳이다. */
export interface Tile {
  range: Range;
  dx: number;
  dy: number;
}

/** 화면에 채웠을 때 글이 읽히는 가장 큰 너비. 이보다 넓으면 옆으로 나눈다. */
export const WIDEST = 1800;
/** 페이지의 가장 작은 크기. 작은 표가 화면을 가득 채워 너무 커지지 않게 한다. */
export const SMALLEST = { width: 960, height: 540 };
export const MARGIN = 24;
/** 이보다 낮은 시트는 나누지 않는다. 큰 화면에 띄우면 글이 원래 크기로 보이는 높이이다. */
const LOW = 1000;
/** 조금 넘치는 것은 나누지 않고 한 페이지에 둔다. */
const SPARE = 1.15;

/** 넘치지 않게 자른 자리. keep 은 잘리면 안 되는 것(병합한 칸, 그림)이다. */
function cut(at: number[], from: number, to: number, room: number, forced: number[], keep: [number, number][]): [number, number][] {
  const pieces: [number, number][] = [];
  let start = from;
  while (start < to) {
    const stop = Math.min(to, forced.find((line) => line > start) ?? to);
    let end = start + 1;
    if (at[stop] - at[start] <= room * SPARE) end = stop;
    else {
      while (end < stop && at[end + 1] - at[start] <= room) end++;
      // 걸친 것이 있으면 그 앞에서 자른다. 그러면 페이지가 반도 차지 않을 때는 그대로 자른다.
      const before = keep.filter(([a, b]) => a < end && b > end).reduce((least, [a]) => Math.min(least, a), end);
      if (at[before] - at[start] >= room / 2) end = before;
    }
    pieces.push([start, end]);
    start = end;
  }
  // 숨긴 줄만 남은 조각은 빈 페이지가 된다.
  return pieces.filter(([a, b]) => at[b] > at[a]);
}

/** 되풀이할 제목. 조각이 그 뒤에서 시작하고, 자리를 너무 많이 차지하지 않을 때만 쓴다. */
function repeated(title: [number, number] | undefined, at: number[], room: number): [number, number] | undefined {
  if (!title || title[1] + 1 >= at.length) return undefined;
  const size = at[title[1] + 1] - at[title[0]];
  return size > 0 && size <= room * 0.4 ? [title[0], title[1] + 1] : undefined;
}

/** 시트에서 보여 줄 범위를 페이지로 나눈다. 인쇄 영역과 나누기를 정해 두었으면 따른다. `spilled` 는 마지막 칸의 글이 옆의 빈칸으로 이어져 닿는 칸이다. */
export function paginate(sheet: Pick<Sheet, 'titleRows' | 'titleColumns' | 'rowBreaks' | 'columnBreaks' | 'fit'>, range: Range, { x, y }: Grid, keep: Range[], spilled = -1): Part[] {
  const [left, right, top, bottom] = [range.left, range.right + 1, range.top, range.bottom + 1];
  const wide = x[right] - x[left];
  const tall = y[bottom] - y[top];
  if (!wide || !tall) return [];
  const whole = sheet.fit?.wide === 1;
  const titleColumns = whole ? undefined : repeated(sheet.titleColumns, x, WIDEST);
  const titleWidth = titleColumns ? x[titleColumns[1]] - x[titleColumns[0]] : 0;
  const columns = whole ? [[left, right] as [number, number]] : cut(x, left, right, WIDEST - titleWidth, sheet.columnBreaks, keep.map((each) => [each.left, each.right + 1]));
  // 이어 쓴 글 때문에 페이지가 늘지는 않게, 마지막 페이지만 넓힌다.
  const last = columns[columns.length - 1];
  const limit = x[last[0]] + Math.max(WIDEST - titleWidth, (x[last[1]] - x[last[0]]) * 1.35);
  while (last[1] <= spilled && x[last[1] + 1] <= limit) last[1]++;
  const widest = Math.max(...columns.map(([a, b]) => x[b] - x[a] + (titleColumns && a >= titleColumns[1] ? titleWidth : 0)));
  const room = (Math.max(SMALLEST.width, widest + MARGIN * 2) * 9) / 16 - MARGIN * 2;

  const single = ((whole && sheet.fit?.tall === 1) || tall <= LOW) && !sheet.rowBreaks.length;
  const titleRows = single ? undefined : repeated(sheet.titleRows, y, room);
  const titleHeight = titleRows ? y[titleRows[1]] - y[titleRows[0]] : 0;
  const rows: [number, number][] = [];
  const blocks = keep.map((each): [number, number] => [each.top, each.bottom + 1]);
  if (single) rows.push([top, bottom]);
  else {
    // 첫 페이지에는 제목이 제자리에 있으므로 자리를 다 쓴다.
    const [first] = cut(y, top, bottom, room, sheet.rowBreaks, blocks);
    rows.push(first);
    if (first[1] < bottom) rows.push(...cut(y, first[1], bottom, room - titleHeight, sheet.rowBreaks, blocks));
  }
  // 엑셀처럼 아래로 다 간 뒤 옆으로 간다.
  return columns.flatMap(([a, b]) =>
    rows.map(([c, d]) => ({
      columns: titleColumns && a >= titleColumns[1] ? [titleColumns, [a, b]] : [[a, b]],
      rows: titleRows && c >= titleRows[1] ? [titleRows, [c, d]] : [[c, d]],
    })),
  );
}

/** 페이지의 크기와, 묶음마다 놓을 자리 */
export function place({ rows, columns }: Part, { x, y }: Grid): { width: number; height: number; tiles: Tile[] } {
  const sum = (at: number[], spans: [number, number][]) => spans.reduce((total, [a, b]) => total + at[b] - at[a], 0);
  const [wide, tall] = [sum(x, columns), sum(y, rows)];
  const width = Math.max(SMALLEST.width, Math.ceil(wide) + MARGIN * 2);
  const height = Math.max(SMALLEST.height, Math.ceil(tall) + MARGIN * 2);
  const tiles: Tile[] = [];
  let down = MARGIN;
  for (const [top, bottom] of rows) {
    let across = Math.round((width - wide) / 2);
    for (const [left, right] of columns) {
      tiles.push({ range: { top, bottom: bottom - 1, left, right: right - 1 }, dx: across - x[left], dy: down - y[top] });
      across += x[right] - x[left];
    }
    down += y[bottom] - y[top];
  }
  return { width, height, tiles };
}
