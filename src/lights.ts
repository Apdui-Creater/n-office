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
  color: string;
  memo: string;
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

/** 더블클릭한 자리의 낱말 */
export function wordAt(text: string, at: number): [from: number, to: number] {
  const letter = (i: number) => i >= 0 && i < text.length && /[\p{L}\p{N}]/u.test(text[i]);
  let from = letter(at) ? at : at - 1;
  if (!letter(from)) return [at, Math.min(text.length, at + 1)];
  let to = from + 1;
  while (letter(from - 1)) from--;
  while (letter(to)) to++;
  return [from, to];
}

/** 칠할 때와 글이 같은 자리. 글이 조금 바뀌었으면 가장 가까운 같은 글을 찾는다. */
export function placeIn(text: string, { from, to, quote }: Pick<Light, 'from' | 'to' | 'quote'>): [from: number, to: number] | undefined {
  if (!quote) return to <= text.length ? [from, to] : undefined;
  if (text.slice(from, to) === quote) return [from, to];
  let best = -1;
  for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + 1)) if (best < 0 || Math.abs(at - from) < Math.abs(best - from)) best = at;
  return best < 0 ? undefined : [best, best + quote.length];
}

/** 바뀐 문서에서 자리를 다시 찾는다. 원래 페이지에 없으면, 문서에 하나뿐인 같은 글로 옮긴다. */
export function replace(lights: readonly Light[], texts: readonly string[]): Light[] {
  return lights.map((light) => {
    if (!light.quote) return { ...light, page: null };
    const here = light.page !== null && texts[light.page] !== undefined ? placeIn(texts[light.page], light) : undefined;
    if (here) return { ...light, from: here[0], to: here[1] };
    const found = texts.flatMap((text, page) => {
      const spots: { page: number; from: number }[] = [];
      for (let at = text.indexOf(light.quote); at >= 0; at = text.indexOf(light.quote, at + 1)) spots.push({ page, from: at });
      return spots;
    });
    return found.length === 1 ? { ...light, page: found[0].page, from: found[0].from, to: found[0].from + light.quote.length } : { ...light, page: null };
  });
}

/** 새로 칠한 자리. 색만 바꿔 다시 칠한 곳은 새 색이 이기고, 메모가 있는 것은 지우지 않는다. */
export function painted(lights: readonly Light[], added: Light): Light[] {
  const covered = (light: Light) => light.page === added.page && !light.memo && light.from >= added.from && light.to <= added.to;
  return [...lights.filter((light) => !covered(light)), added];
}

export const byPlace = (a: Light, b: Light): number => (a.page ?? Infinity) - (b.page ?? Infinity) || a.from - b.from;
