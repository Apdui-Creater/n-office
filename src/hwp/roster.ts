import { lettersOf, readBook, type Cell } from '../excel/book.ts';
import { show } from '../excel/value.ts';
import type { Values } from './work.ts';

/** 엑셀에서 읽은 명단. 첫 줄이 칸의 이름이다. */
export interface Roster {
  sheet: string;
  names: string[];
  rows: Values[];
  /** 두 칸 이상이 함께 쓰는 이름과 그 칸들. 어느 값을 쓸지 알 수 없어 names 와 rows 에는 넣지 않는다. */
  shared: { name: string; columns: string[] }[];
}

/** 글이 있는 첫 시트를 읽는다. 값은 엑셀에 보이는 모양대로 옮긴다. */
export async function readRoster(data: ArrayBuffer): Promise<Roster | undefined> {
  const { sheets, looks, date1904 } = await readBook(data);
  for (const { name, cells } of sheets) {
    const text = ({ value, look }: Cell) => (typeof value === 'number' ? show(value, looks[look]?.format ?? 'General', date1904).text : value === undefined ? '' : String(value)).trim();
    const lines = new Map<number, Map<number, string>>();
    for (const cell of cells) {
      const written = text(cell);
      if (!written) continue;
      if (!lines.has(cell.row)) lines.set(cell.row, new Map());
      lines.get(cell.row)!.set(cell.column, written);
    }
    const [head, ...rest] = [...lines].sort(([a], [b]) => a - b).map(([, line]) => line);
    if (!head) continue;
    const titles = [...head].sort(([a], [b]) => a - b);
    const columnsOf = (name: string) => titles.filter(([, title]) => title === name).map(([column]) => column);
    const names = titles.filter(([, title]) => columnsOf(title).length === 1);
    const shared = [...new Set(titles.map(([, title]) => title))].map((name) => ({ name, columns: columnsOf(name).map(lettersOf) })).filter(({ columns }) => columns.length > 1);
    const rows = rest.map((line) => Object.fromEntries(names.map(([column, title]) => [title, line.get(column) ?? ''])));
    // 제목 칸 밖에만 글이 있는 줄은 명단이 아니다.
    return { sheet: name, names: names.map(([, title]) => title), rows: rows.filter((row) => Object.values(row).some(Boolean)), shared };
  }
  return undefined;
}

/** "1-3, 5, 8-" 처럼 적은 페이지를 0부터 세는 범위로 바꾼다. to 는 넣지 않는다. 잘못 적었으면 까닭을 준다. */
export function rangesIn(text: string, total: number): [from: number, to: number][] | string {
  const ranges: [number, number][] = [];
  for (const piece of text.split(/[,\n]/).map((each) => each.trim()).filter(Boolean)) {
    const found = piece.match(/^(\d+)\s*(?:([-~])\s*(\d+)?)?$/);
    if (!found) return `"${piece}"는 페이지로 읽을 수 없습니다. 1-3, 4-10처럼 적어 주세요`;
    const from = Number(found[1]);
    const to = found[3] ? Number(found[3]) : found[2] ? total : from;
    if (from > total) return `이 문서는 ${total}페이지까지 있습니다`;
    if (from < 1 || to < from) return `"${piece}"의 차례가 맞지 않습니다`;
    ranges.push([from - 1, Math.min(to, total)]);
  }
  return ranges.length ? ranges : '나눌 페이지를 적어 주세요';
}

/** 적은 범위 가운데 문서의 끝을 넘는 가장 큰 페이지. 없으면 0 */
export const pastEnd = (text: string, total: number): number => Math.max(0, ...(text.match(/\d+/g) ?? []).map(Number).filter((page) => page > total));
