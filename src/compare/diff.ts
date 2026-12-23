import type { Clause } from './clauses.ts';

/** 글에서 바뀐 자리. 끝은 들어가지 않는다. */
export type Range = [from: number, to: number];

export interface Row {
  kind: 'same' | 'changed' | 'added' | 'removed';
  before?: Clause;
  after?: Clause;
  /** 바뀐 글에만 있다. */
  removed: Range[];
  added: Range[];
  /** 바뀐 자리마다 앞 글과 뒤 글의 위치. 한쪽에만 있는 글도 다른 쪽의 어디쯤인지 안다. */
  spots: [before: number, after: number][];
}

type Changes = Pick<Row, 'removed' | 'added' | 'spots'>;

/** 이보다 다르면 다른 글로 본다. */
const ALIKE = 0.5;
/** 번호도 제목도 다른 조문은 더 닮아야 같은 조문으로 본다. */
const MOVED = 0.6;
/** 바뀐 문단의 짝을 찾을 때 살펴볼 문단 수 */
const NEARBY = 40;
/** 글자를 견줄 때 허락하는 차이. 넘으면 통째로 바뀐 것으로 적는다. */
const MOST_EDITS = 3000;

/** 띄어쓰기를 뺀 글. 줄이 바뀌는 자리는 형식마다 달라서 띄어쓰기는 견주지 않는다. */
export function squeeze(text: string): { text: string; at: number[] } {
  const at: number[] = [];
  let made = '';
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) continue;
    made += text[i];
    at.push(i);
  }
  return { text: made, at };
}

export type Pairs = Map<string, number>;

export function pairsOf(text: string): Pairs {
  const pairs: Pairs = new Map();
  const { text: tight } = squeeze(text);
  for (let i = 0; i + 1 < tight.length; i++) pairs.set(tight.slice(i, i + 2), (pairs.get(tight.slice(i, i + 2)) ?? 0) + 1);
  return pairs;
}

const count = (pairs: Pairs) => [...pairs.values()].reduce((sum, n) => sum + n, 0);

/** 두 글이 닮은 정도. 0~1 */
export function likeness(a: Pairs, b: Pairs): number {
  const total = count(a) + count(b);
  if (!total) return 1;
  let shared = 0;
  for (const [pair, n] of a) shared += Math.min(n, b.get(pair) ?? 0);
  return (2 * shared) / total;
}

/** 같은 글자의 토막 [앞 글의 자리, 뒤 글의 자리, 길이]. 차이가 너무 크면 undefined (Myers) */
export function matches(a: string, b: string): [number, number, number][] | undefined {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const n = a.length - head - tail;
  const m = b.length - head - tail;
  const found: [number, number, number][] = [];
  if (n && m) {
    const most = Math.min(n + m, MOST_EDITS);
    const reach = new Int32Array(2 * most + 3);
    const trace: Int32Array[] = [];
    let done = false;
    for (let d = 0; d <= most && !done; d++) {
      trace.push(reach.slice(most - d, most + d + 3));
      for (let k = -d; k <= d; k += 2) {
        const i = most + 1 + k;
        let x = k === -d || (k !== d && reach[i - 1] < reach[i + 1]) ? reach[i + 1] : reach[i - 1] + 1;
        let y = x - k;
        while (x < n && y < m && a[head + x] === b[head + y]) (x++, y++);
        reach[i] = x;
        if (x >= n && y >= m) {
          done = true;
          break;
        }
      }
    }
    if (!done) return undefined;
    let x = n;
    let y = m;
    for (let d = trace.length - 1; d >= 0; d--) {
      const kept = trace[d];
      const at = (k: number) => kept[k + d + 1];
      const k = x - y;
      const from = d === 0 ? 0 : k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
      const px = d === 0 ? 0 : at(from);
      const py = d === 0 ? 0 : px - from;
      const start = d === 0 ? 0 : from === k + 1 ? px : px + 1;
      if (x > start) found.unshift([head + start, head + start - k, x - start]);
      [x, y] = [px, py];
    }
  }
  if (head) found.unshift([0, 0, head]);
  if (tail) found.push([a.length - tail, b.length - tail, tail]);
  return found;
}

type Tight = ReturnType<typeof squeeze>;

/** 띄어쓰기를 뺀 두 글에서 서로 다른 토막 [앞 글의 처음과 끝, 뒤 글의 처음과 끝]. 차이가 너무 크면 undefined */
function hunksOf(a: Tight, b: Tight): [number, number, number, number][] | undefined {
  if (a.text === b.text) return [];
  const same = matches(a.text, b.text);
  if (!same) return undefined;
  const hunks: [number, number, number, number][] = [];
  const starts = (at: number[], i: number) => i === 0 || i >= at.length || at[i] > at[i - 1] + 1;
  let x = 0;
  let y = 0;
  for (const [i, j, length] of [...same, [a.text.length, b.text.length, 0]]) {
    if (i > x || j > y) {
      // 낱말의 가운데에서 끊지 않는다. 두 글을 함께 넓혀야 남은 글이 서로 같다.
      let [from, to, start, end] = [x, i, y, j];
      let floor = hunks.at(-1);
      // 앞 토막이 낱말 끝까지 넓어지면서 이 토막을 덮었으면 하나로 합친다. 두 글을 같은 만큼 넘겨야 남은 글이 서로 같다.
      if (floor && (from < floor[1] || start < floor[3])) {
        const past = Math.max(0, floor[1] - to, floor[3] - end);
        [from, to, start, end] = [floor[0], to + past, floor[2], end + past];
        hunks.pop();
        floor = hunks.at(-1);
      }
      // "…한다."와 "…한다. …이다."처럼 끝이 같으면 "한다. …이"를 넣은 것으로 나온다. 낱말이 시작하는 자리까지 앞으로 민다.
      const [long, first, last] = from === to ? [b.text, start, end] : [a.text, from, to];
      const room = from === to || start === end ? Math.min(from - (floor?.[1] ?? 0), start - (floor?.[3] ?? 0)) : 0;
      for (let k = 0; k <= room; k++) {
        if (starts(a.at, from - k) && starts(b.at, start - k) && starts(a.at, to - k) && starts(b.at, end - k)) {
          [from, to, start, end] = [from - k, to - k, start - k, end - k];
          break;
        }
        if (long[first - 1 - k] !== long[last - 1 - k]) break;
      }
      while (from > (floor?.[1] ?? 0) && start > (floor?.[3] ?? 0) && !(starts(a.at, from) && starts(b.at, start))) (from--, start--);
      while (to < a.text.length && end < b.text.length && a.text[to] === b.text[end] && !(starts(a.at, to) && starts(b.at, end))) (to++, end++);
      if (floor && from === floor[1] && start === floor[3]) [floor[1], floor[3]] = [to, end];
      else hunks.push([from, to, start, end]);
    }
    [x, y] = [i + length, j + length];
  }
  return hunks;
}

/** 두 글에서 서로 다른 자리. 띄어쓰기와 줄바꿈만 다르면 없다. */
export function changes(before: string, after: string): Changes {
  const a = squeeze(before);
  const b = squeeze(after);
  const hunks = hunksOf(a, b);
  if (!hunks) return { removed: [[0, before.length]], added: [[0, after.length]], spots: [[0, 0]] };
  const range = (at: number[], from: number, to: number): Range[] => (from < to ? [[at[from], at[to - 1] + 1]] : []);
  return {
    removed: hunks.flatMap(([from, to]) => range(a.at, from, to)),
    added: hunks.flatMap(([, , from, to]) => range(b.at, from, to)),
    spots: hunks.map(([from, , start]) => [a.at[from] ?? before.length, b.at[start] ?? after.length]),
  };
}

/** 앞 글을 뒤 글로 고치는 차례. 한쪽만 있는 토막은 옆의 띄어쓰기까지 넣어, 빼거나 넣은 뒤에도 낱말 사이가 맞는다. */
export function edits(before: string, after: string): { removed: Range; added: Range }[] {
  const a = squeeze(before);
  const b = squeeze(after);
  const hunks = hunksOf(a, b);
  if (!hunks) return [{ removed: [0, before.length], added: [0, after.length] }];
  const tight = ({ at }: Tight, from: number, to: number): Range => [at[from], at[to - 1] + 1];
  const wide = ({ at }: Tight, from: number, to: number, length: number): Range => (to < at.length ? [at[from], at[to]] : [from ? at[from - 1] + 1 : 0, length]);
  const point = ({ at }: Tight, i: number, length: number): Range => {
    const place = i < at.length ? at[i] : i ? at[i - 1] + 1 : length;
    return [place, place];
  };
  return hunks.map(([from, to, start, end]) => {
    if (from < to && start < end) return { removed: tight(a, from, to), added: tight(b, start, end) };
    return from < to
      ? { removed: wide(a, from, to, before.length), added: point(b, start, after.length) }
      : { removed: point(a, from, before.length), added: wide(b, start, end, after.length) };
  });
}

const plain = (text: string) => text.replace(/\s+/g, '');

/** "제2조 삭제" 처럼 자리만 남은 조문 */
const isEmptied = ({ number, name, text }: Clause) => !!number && !name && /^삭제/.test(plain(text).slice(number.length));

/** 남은 조문 가운데 많이 닮은 짝을 닮은 차례로 돌려준다. 겹치는 글자 쌍이 있는 것만 셈한다. */
function similar(before: Clause[], after: Clause[], shapes: Map<Clause, Pairs>): [Clause, Clause][] {
  const holders = new Map<string, [index: number, times: number][]>();
  const sizes = after.map((b, i) => {
    for (const [pair, n] of shapes.get(b)!) {
      const list = holders.get(pair);
      if (list) list.push([i, n]);
      else holders.set(pair, [[i, n]]);
    }
    return count(shapes.get(b)!);
  });
  const found: { a: Clause; b: Clause; like: number }[] = [];
  const shared = new Float64Array(after.length);
  for (const a of before) {
    shared.fill(0);
    const pairs = shapes.get(a)!;
    for (const [pair, n] of pairs) for (const [i, m] of holders.get(pair) ?? []) shared[i] += Math.min(n, m);
    const size = count(pairs);
    shared.forEach((both, i) => {
      const like = (2 * both) / (size + sizes[i]);
      if (like >= MOVED) found.push({ a, b: after[i], like });
    });
  }
  return found.sort((x, y) => y.like - x.like).map(({ a, b }) => [a, b]);
}

/** 개정 전후의 조문을 짝짓는다. 번호가 밀린 조문은 제목과 내용으로 찾는다. */
function pairClauses(before: Clause[], after: Clause[]): Map<Clause, Clause> {
  const pairs = new Map<Clause, Clause>();
  const used = new Set<Clause>();
  const shapes = new Map([...before, ...after].map((clause) => [clause, pairsOf(clause.text)]));
  const alike = (a: Clause, b: Clause) => likeness(shapes.get(a)!, shapes.get(b)!) >= ALIKE;
  const link = (a: Clause, b: Clause) => {
    if (pairs.has(a) || used.has(b)) return;
    pairs.set(a, b);
    used.add(b);
  };

  const place = (clause: Clause) => plain(`${clause.section}|${clause.number}`);
  const passes: { key: (clause: Clause) => string | undefined; same: (a: Clause, b: Clause) => boolean }[] = [
    { key: (clause) => `${place(clause)}|${plain(clause.name)}`, same: (a, b) => !!a.name || alike(a, b) },
    { key: ({ section, name }) => (name ? plain(`${section}|${name}`) : undefined), same: () => true },
    { key: place, same: (a, b) => alike(a, b) || isEmptied(a) || isEmptied(b) },
  ];
  for (const { key, same } of passes) {
    const waiting = new Map<string | undefined, Clause[]>();
    for (const b of after) if (!used.has(b)) waiting.set(key(b), [...(waiting.get(key(b)) ?? []), b]);
    waiting.delete(undefined);
    for (const a of before) {
      if (pairs.has(a)) continue;
      const b = waiting.get(key(a))?.find((b) => !used.has(b) && same(a, b));
      if (b) link(a, b);
    }
  }
  // 남은 것은 가장 닮은 것끼리 짝짓는다.
  for (const [a, b] of similar(before.filter((a) => !pairs.has(a)), after.filter((b) => !used.has(b)), shapes)) link(a, b);
  // 첫머리는 많이 바뀌어도 같은 자리면 짝이다.
  const front = (clauses: Clause[]) => clauses.find((clause) => !clause.section && !clause.number && !clause.name);
  const [a, b] = [front(before), front(after)];
  if (a && b) link(a, b);
  return pairs;
}

/** 차례가 바뀌지 않는 문단의 짝. 같은 문단을 먼저 잇고, 그 사이에서 닮은 문단을 찾는다. */
function pairParagraphs(before: Clause[], after: Clause[]): Map<Clause, Clause> {
  const pairs = new Map<Clause, Clause>();
  const shapes = after.map(({ text }) => pairsOf(text));
  const codes = new Map<string, string>();
  const code = (clause: Clause) => {
    const text = plain(clause.text);
    if (!codes.has(text)) codes.set(text, String.fromCharCode(codes.size + 1));
    return codes.get(text)!;
  };
  const same = matches(before.map(code).join(''), after.map(code).join('')) ?? [];
  let x = 0;
  let y = 0;
  for (const [i, j, length] of [...same, [before.length, after.length, 0]]) {
    let next = y;
    for (const a of before.slice(x, i)) {
      const shape = pairsOf(a.text);
      const found = shapes.slice(next, Math.min(j, next + NEARBY)).findIndex((other) => likeness(shape, other) >= ALIKE);
      if (found < 0) continue;
      pairs.set(a, after[next + found]);
      next += found + 1;
    }
    for (let k = 0; k < length; k++) pairs.set(before[i + k], after[j + k]);
    [x, y] = [i + length, j + length];
  }
  return pairs;
}

/** 두 문서를 견준다. 뒤 문서의 차례로 늘어놓고, 없어진 것은 있던 자리에 끼운다. */
export function compare(before: Clause[], after: Clause[], byClause: boolean): Row[] {
  const pairs = byClause ? pairClauses(before, after) : pairParagraphs(before, after);
  const back = new Map([...pairs].map(([a, b]) => [b, a]));
  const gone = new Map<Clause | undefined, Clause[]>();
  let last: Clause | undefined;
  for (const a of before) {
    if (pairs.has(a)) last = pairs.get(a);
    else gone.set(last, [...(gone.get(last) ?? []), a]);
  }
  const removed = (at: Clause | undefined): Row[] =>
    (gone.get(at) ?? []).map((before) => ({ kind: 'removed', before, removed: [[0, before.text.length]], added: [], spots: [] }));
  return [
    ...removed(undefined),
    ...after.flatMap((b): Row[] => {
      const a = back.get(b);
      const found = a && changes(a.text, b.text);
      const row: Row = !a
        ? { kind: 'added', after: b, removed: [], added: [[0, b.text.length]], spots: [] }
        : { kind: found!.removed.length || found!.added.length ? 'changed' : 'same', before: a, after: b, ...found! };
      return [row, ...removed(b)];
    }),
  ];
}
