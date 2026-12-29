import type { Content } from '../content.ts';
import type { Engine } from '../engines/types.ts';
import type { Spot } from './editor.ts';

/** 빈칸을 뺀 글자 수 */
export const solid = (text: string): number => text.replace(/\s+/g, '').length;
const solids = (engine: Engine, words: Content): Promise<number[]> => Promise.all(engine.pages.map(async (_, page) => solid((await words.textOf(page)).text)));
const sum = (sizes: number[]): number => sizes.reduce((all, size) => all + size, 0);

/** 보던 페이지를 고치는 화면에서 찾을 수 있게 적는다. */
export async function spotOf(page: number, format: string, engine: Engine, words: Content): Promise<Spot> {
  if (format === 'xlsx') return { page, sheet: (await engine.outline()).findLast((sheet) => sheet.page <= page)?.title };
  if (format !== 'docx' || !page) return { page };
  const sizes = await solids(engine, words);
  // 두 화면이 세는 글자가 조금 달라도 앞 페이지로 가지 않게 몇 글자 안쪽으로 잡는다.
  return { page, before: (sum(sizes.slice(0, page)) + Math.min(20, sizes[page] / 2)) / (sum(sizes) || 1) };
}

/** 고치던 자리가 든 페이지 */
export async function pageOf({ page, before, sheet }: Spot, engine: Engine, words: Content): Promise<number> {
  if (sheet !== undefined) {
    const sheets = await engine.outline();
    // 같은 시트에 그대로 있었으면 보던 페이지로 간다.
    return sheets.findLast((each) => each.page <= page)?.title === sheet ? page : (sheets.find(({ title }) => title === sheet)?.page ?? 0);
  }
  if (before === undefined) return page;
  const sizes = await solids(engine, words);
  let left = before * sum(sizes);
  const found = sizes.findIndex((size) => (left -= size) < 0);
  return found < 0 ? sizes.length - 1 : found;
}
