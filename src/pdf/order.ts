/** 저장할 페이지 묶음 하나. 페이지는 화면에 놓인 순서로 센다. */
export interface Group {
  /** 0부터. 화면에 놓인 페이지의 자리 */
  at: number[];
  /** 파일 이름에 붙일 페이지 번호. 고른 페이지를 모았을 때처럼 이어지지 않으면 없다. */
  range?: [from: number, to: number];
}

/** 고른 것을 순서를 지킨 채 `to` 앞으로 옮긴다. `to` 는 옮기기 전의 자리다. */
export function moved<T>(items: readonly T[], chosen: ReadonlySet<T>, to: number): T[] {
  const stays = (item: T) => !chosen.has(item);
  return [...items.slice(0, to).filter(stays), ...items.filter((item) => chosen.has(item)), ...items.slice(to).filter(stays)];
}

const span = (from: number, to: number): Group => ({ at: Array.from({ length: to - from + 1 }, (_, i) => from - 1 + i), range: [from, to] });

/** `size` 페이지씩 나눈다. 마지막 묶음은 모자랄 수 있다. */
export function every(size: number, total: number): Group[] {
  const groups: Group[] = [];
  for (let from = 1; from <= total; from += size) groups.push(span(from, Math.min(total, from + size - 1)));
  return groups;
}

/** "1-3, 5, 8-" 처럼 적은 범위를 읽는다. 읽을 수 없으면 까닭을 돌려준다. */
export function ranges(text: string, total: number): Group[] | string {
  const parts = text.split(/[,\n;]/).map((part) => part.trim()).filter(Boolean);
  if (!parts.length) return '나눌 범위를 적어 주세요. 예: 1-3, 4-10';
  const groups: Group[] = [];
  for (const part of parts) {
    const found = /^(\d+)\s*(?:([-~–])\s*(\d*))?$/.exec(part);
    if (!found) return `"${part}"는 읽을 수 없습니다. 1-3처럼 적어 주세요.`;
    const from = Number(found[1]);
    const to = found[3] ? Number(found[3]) : found[2] ? total : from;
    if (from < 1 || to > total) return `페이지는 1부터 ${total}까지 있습니다.`;
    if (from > to) return `"${part}"는 앞 숫자가 더 큽니다.`;
    groups.push(span(from, to));
  }
  return groups;
}
