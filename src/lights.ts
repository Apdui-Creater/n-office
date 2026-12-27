import type { Box } from './engines/text.ts';
import { cut, letters } from './letters.ts';

/** 글에 칠한 형광펜 하나. 원본 파일에는 쓰지 않고 발표노트와 함께 저장한다. */
export interface Light {
  id: number;
  /** 칠한 페이지(0부터). 문서가 바뀌어 자리를 잃었으면 null */
  page: number | null;
  /** 그 페이지의 글에서 몇 번째 글자부터 몇 번째 앞까지인가 */
  from: number;
  to: number;
  /** 칠한 글. 문서가 바뀌었을 때 자리를 다시 찾는다. 암호가 걸린 문서의 글은 남기지 않으므로 빈 값이다. */
  quote: string;
  /** 칠한 글의 바로 앞과 뒤. 같은 글이 여러 곳에 있을 때 가려낸다. 암호가 걸린 문서에서는 빈 값이다. */
  before: string;
  after: string;
  /** 칠한 페이지의 글을 나타내는 값 */
  key: string;
  color: string;
  memo: string;
  /** 글이 없는 곳에 그은 자리. 돌리지 않은 페이지에 대한 비율이다. 있으면 from·to·quote 는 쓰지 않는다. */
  area?: Box;
}

/** 페이지 하나 안에서 고른 글 */
export interface Span {
  page: number;
  from: number;
  to: number;
}

export const LIGHTS: readonly (readonly [name: string, color: string])[] = [['노랑', '#ffe14d'], ['초록', '#a5ec8c'], ['분홍', '#ffb3d1'], ['파랑', '#a6dcff']];

/** 앞뒤의 빈칸과 줄바꿈은 고르지 않은 것으로 본다. 빈칸뿐이면 없다. */
export function trimmed({ page, from, to }: Span, text: string): Span | undefined {
  while (from < to && /\s/.test(text[from])) from++;
  while (to > from && /\s/.test(text[to - 1])) to--;
  return from < to ? { page, from, to } : undefined;
}

/** `at` 에서 시작하는 글자가 든 낱말. 빈칸이면 앞 낱말, 다른 부호면 그 글자 하나 */
export function wordAt(text: string, at: number): [from: number, to: number] {
  let before: [number, number] | undefined;
  for (const { index, 0: word } of text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)) {
    const end = index + word.length;
    if (index <= at && at < end) return [index, end];
    if (end === at && !/\S/.test(text[at] ?? '')) before = [index, end];
    if (index > at) break;
  }
  return before ?? letters(text).find(([, to]) => at < to) ?? [at, at];
}

/** 앞뒤로 남겨 두는 글자 수 */
const AROUND = 20;

export const around = (text: string, from: number, to: number) => ({ before: cut(text, from - AROUND, from), after: cut(text, to, to + AROUND) });

/** 칠한 자리. 그 자리의 글이 칠할 때와 다르면 없다. */
export function placeIn(text: string, { from, to, quote }: Pick<Light, 'from' | 'to' | 'quote'>): [from: number, to: number] | undefined {
  if (!quote) return to <= text.length ? [from, to] : undefined;
  return text.slice(from, to) === quote ? [from, to] : undefined;
}

/** 앞뒤 글이 칠할 때와 얼마나 같은가. 칠한 글에 붙은 쪽부터 센다. */
function likeness(text: string, at: number, { quote, before, after }: Light): number {
  const end = at + quote.length;
  let same = 0;
  for (let i = 1; i <= before.length && text[at - i] === before.at(-i); i++) same++;
  for (let i = 0; i < after.length && text[end + i] === after[i]; i++) same++;
  return same;
}

/** 바뀐 문서에서 자리를 다시 찾는다. 글이 그대로인 페이지로 옮기고, 없으면 앞뒤 글까지 맞는 한 곳으로 옮긴다. 확실하지 않으면 자리를 비운다. steady 는 페이지 수가 그대로라는 뜻이고, 그때는 글이 똑같은 페이지가 여럿이어도 원래 번호에 둔다. */
export function replace(lights: readonly Light[], pages: readonly { text: string; key: string }[], steady = false): Light[] {
  return lights.map((light) => {
    const { quote, key, before, after, area } = light;
    // 스캔한 페이지에는 견줄 글이 없다. 페이지 수가 그대로이고 여전히 글이 없으면 같은 페이지로 본다.
    if (area && !key) return steady && light.page !== null && pages[light.page]?.key === '' ? light : { ...light, page: null };
    const same = key ? pages.flatMap((page, i) => (page.key === key ? [i] : [])) : [];
    if (steady && light.page !== null && same.includes(light.page)) return light;
    if (same.length === 1 && placeIn(pages[same[0]].text, light)) return { ...light, page: same[0] };
    if (!quote || same.length > 1) return { ...light, page: null };
    const spots = pages.flatMap(({ text }, page) => {
      const found: { page: number; from: number; score: number }[] = [];
      for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + 1)) found.push({ page, from: at, score: likeness(text, at, light) });
      return found;
    });
    const most = Math.max(...spots.map(({ score }) => score));
    const best = spots.filter(({ score }) => score === most);
    // 짧은 글은 한 곳뿐이어도 다른 이야기일 수 있어 앞뒤 글이 반은 맞아야 한다.
    const sure = best.length === 1 && (most * 2 >= before.length + after.length || (quote.length >= AROUND && spots.length === 1));
    if (!sure) return { ...light, page: null };
    const [{ page, from }] = best;
    return { ...light, page, from, to: from + quote.length, key: pages[page].key, ...around(pages[page].text, from, from + quote.length) };
  });
}

/** 새로 칠한 자리. 색만 바꿔 다시 칠한 곳은 새 색이 이기고, 메모가 있는 것은 지우지 않는다. */
export function painted(lights: readonly Light[], added: Light): Light[] {
  const covered = (light: Light) => light.page === added.page && !light.memo && !light.area && light.from >= added.from && light.to <= added.to;
  return [...lights.filter((light) => !covered(light)), added];
}

export const byPlace = (a: Light, b: Light): number => (a.page ?? Infinity) - (b.page ?? Infinity) || a.from - b.from || (a.area?.y ?? 0) - (b.area?.y ?? 0);

/** 같은 줄에 그은 띠인가. 손으로 다시 그으면 높이가 조금 어긋난다. 돌린 문서에서 세로로 선 띠는 같은 줄이 아니다. */
const level = (a: Box, b: Box): boolean => Math.max(a.h, b.h) < 2 * Math.min(a.h, b.h) && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > Math.min(a.h, b.h) / 2;

/** 이어 그은 띠를 먼저 그은 띠의 높이에 맞춰 하나로 잇는다. */
export function joined(band: Box, others: readonly Box[]): Box {
  const touching = others.filter((other) => level(band, other) && other.x < band.x + band.w && other.x + other.w > band.x);
  if (!touching.length) return band;
  const x = Math.min(band.x, ...touching.map((each) => each.x));
  return { ...touching[0], x, w: Math.max(band.x + band.w, ...touching.map((each) => each.x + each.w)) - x };
}

/** 새로 그은 띠가 덮은 띠인가 */
export const hides = (band: Box, under: Box): boolean => level(band, under) && under.x >= band.x - 0.01 && under.x + under.w <= band.x + band.w + 0.01;
