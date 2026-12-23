import { both, type Box, type Fill, type Image, type Leaf, type Rule, type Word } from './leaf.ts';
import type { Block, Borders, Cell, Inline, Line as Pen, Look, Para, Section, Table, Writing } from './model.ts';

/** 글과 선의 자리만 아는 PDF 에서 문단과 표를 찾아낸다. 어림한 것이라 틀릴 수 있다. */

interface Line {
  words: Word[];
  text: string;
  x1: number;
  x2: number;
  y: number;
  size: number;
}

/** 문단으로 묶은 줄들과 놓인 자리 */
interface Piece {
  top: number;
  bottom: number;
  blocks: Block[];
  /** 두 단 가운데 하나에 든 것이면 단 사이의 너비 */
  gap?: number;
  /** 글이 끝까지 갈 수 있는 오른쪽 */
  right: number;
  /** 다음 페이지로 넘어가지 않으려면 있어야 하는 높이 */
  room: number;
  /** 문단이면 이어질 수 있는지 볼 마지막 줄과 첫 줄 */
  lines?: Line[];
  /** 표면 세로줄의 자리 */
  columns?: number[];
}

/** 글이 들어갈 왼쪽과 오른쪽 끝 */
interface Span {
  left: number;
  right: number;
}

interface Setting {
  /** 이름을 모르는 글꼴 대신 쓸 것 */
  font: string;
  underlines: Rule[];
  known: Known;
}

/** 문서에 나온 낱말. 줄이 바뀌며 잘린 낱말인지 가리는 데 쓴다. */
type Known = Set<string>;

/** 새 문단을 여는 표시 */
const MARKER = /^(제\s?\d+\s?[조장절관편](의\s?\d+)?[\s(]|[①-⑳㉠-㉻ⓐ-ⓩ]|\(?(\d{1,3}|[가나다라마바사아자차카타파하]|[a-z]|[ivxIVX]{1,4})[.)]\s?(?!\d)|[ⅰ-ⅹⅠ-Ⅹ][.)\s]|[□■○●◦◎◇◆△▲▶▷►•∙·ㅇ◯❍※☞*–―-]\s?|\[(별표|별지|붙임|참고))/;
const HANGUL = /[가-힣]/;

const bottomOf = ({ y, size }: { y: number; size: number }) => y + size * 0.22;
const topOf = ({ y, size }: { y: number; size: number }) => y - size * 0.88;
const middle = (numbers: number[]) => [...numbers].sort((a, b) => a - b)[Math.floor(numbers.length / 2)];
const near = (a: number, b: number, by: number) => Math.abs(a - b) <= by;
/** 겹친 넓이 */
const shared = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

export async function layOut(count: number, read: (index: number) => Promise<Leaf>): Promise<Writing> {
  const leaves: Settled[] = [];
  const lost = new Map<string, number[]>();
  const lose = (what: string, page: number) => lost.set(what, [...(lost.get(what) ?? []), page]);
  for (let i = 0; i < count; i++) leaves.push(await settle(await read(i), (what) => lose(what, i)));
  embolden(leaves);
  const margins = findMargins(leaves);
  const sections: Section[] = [];
  let styles = 10;
  const sizes = leaves.flatMap(({ words }) => words.flatMap(({ size, text }) => Array.from({ length: Math.ceil(text.length / 8) }, () => size)));
  if (sizes.length) styles = round(middle(sizes));
  const fonts = new Map<string, number>();
  for (const { words } of leaves) for (const { font, text } of words) if (font) fonts.set(font, (fonts.get(font) ?? 0) + text.length);
  const main = [...fonts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '맑은 고딕';

  const known = vocabulary(leaves);

  for (let from = 0; from < count; ) {
    // 크기가 같은 페이지끼리 한 구역으로 묶는다.
    const { width, height } = leaves[from];
    let to = from;
    while (to < count && near(leaves[to].width, width, 2) && near(leaves[to].height, height, 2)) to++;
    const own = leaves.slice(from, to).map((leaf, i) => ({ ...leaf, words: leaf.words.filter((word) => !margins.words.has(word)), page: from + i }));
    const edges = own.flatMap(({ words, rules, images }) => [
      ...words.map(({ x, w, y, size }) => ({ x1: x, x2: x + w, y1: topOf({ y, size }), y2: bottomOf({ y, size }) })),
      ...rules,
      ...images.map(({ x, y, w, h }) => ({ x1: x, x2: x + w, y1: y, y2: y + h })),
    ]).filter(({ x1, x2 }) => x2 - x1 < width * 0.97);
    const edge = (values: number[], share: number, otherwise: number) => (values.length ? [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * share))] : otherwise);
    const left = clamp(edge(edges.map(({ x1 }) => x1), 0.004, 57), 14, width / 3);
    const right = clamp(edge(edges.map(({ x2 }) => x2), 0.996, width - 57), (width * 2) / 3, width - 14);
    const top = clamp(edge(edges.map(({ y1 }) => y1), 0.004, 57), 14, height / 3);
    const bottom = clamp(edge(edges.map(({ y2 }) => y2), 0.996, height - 57), height / 2, height - 14);
    const runs: { gap: number; blocks: Block[] }[] = [{ gap: 0, blocks: [] }];
    let before: Piece | undefined;
    let alone = false;
    for (const leaf of own) {
      const pieces = await piecesOf(leaf, { left, right }, { font: main, known }, (what) => lose(what, leaf.page));
      const first = pieces[0];
      const fresh = leaf.page > from && (alone || leaf.backs.length > 0);
      if (fresh) before = undefined;
      alone = leaf.backs.length > 0;
      if (alone) {
        if (runs.at(-1)!.gap) runs.push({ gap: 0, blocks: [] });
        runs.at(-1)!.blocks.push(behind(leaf.backs, fresh));
        // 위에서 잰 자리를 지켜 그림과 어긋나지 않게 한다.
        if (first?.blocks[0].kind === 'para') first.blocks[0].para = { ...first.blocks[0].para, before: Math.round(clamp(Math.min(first.top - top, bottom - top - (first.bottom - first.top) * 2 - 12), 0, height)) };
      } else if (fresh && first) first.blocks = broken(first.blocks);
      if (!first && !alone) {
        if (leaf.page > from) runs.at(-1)!.blocks.push(pageBreak());
        continue;
      }
      for (const piece of pieces) {
        const gap = Math.round(piece.gap ?? 0);
        const turned = piece === first;
        const [head] = piece.blocks;
        if (before && !turned && head?.kind === 'para' && gap !== runs.at(-1)!.gap && piece.top > before.bottom) head.para = { ...head.para, before: Math.round(clamp(piece.top - before.bottom, 0, 40)) };
        const early = turned && !!before && !gap && bottom - before.bottom > first.room + 24;
        const moved = !!before && !!gap && piece.top < before.top; // 옆 단으로
        if (before && (turned || moved) && near(before.gap ?? 0, piece.gap ?? 0, 4)) join(runs.at(-1)!.blocks, before, piece, early, known);
        else if (early) piece.blocks = broken(piece.blocks);
        if (!near(runs.at(-1)!.gap, gap, 4)) runs.push({ gap, blocks: [] });
        runs.at(-1)!.blocks.push(...piece.blocks);
        before = piece;
      }
    }
    const { header, footer, start } = margins.sections(from, main);
    // 글 사이에 낀 그림은 줄 간격을 조금 벌리므로 아래를 더 비워 둔다.
    const cut = own.some(({ scan }) => scan?.missed.length);
    for (const [i, { gap, blocks }] of runs.filter(({ blocks }, _, { length }) => blocks.length || length === 1).entries()) {
      sections.push({
        width,
        height,
        margin: { left, right: width - right, top: Math.max(top, header ? header.at + 14 : 0), bottom: Math.max(height - bottom, footer ? footer.at + 14 : 0) * (cut ? 0.88 : 0.98), header: header?.at ?? 0, footer: footer?.at ?? 0, gutter: 0 },
        columns: { count: gap ? 2 : 1, gap, line: false },
        joined: i > 0,
        startPage: i ? undefined : start,
        header: { main: header?.blocks ?? [] },
        footer: { main: footer?.blocks ?? [] },
        blocks,
      });
    }
    from = to;
  }
  return {
    styles: [{ name: '', para: {}, look: { hangul: main, latin: main, size: styles } }],
    lists: [],
    sections,
    notes: [...lost].map(([what, pages]) => `${what}: ${pageNumbers(pages)}`),
  };
}

interface Settled extends Leaf {
  /** 페이지 전체에 깔린 그림. 글 뒤의 제자리에 둔다. */
  backs: Image[];
}

/** 스캔에서 읽어 둔 글로 볼 만큼의 글자 수 */
const ENOUGH = 100;

/** 옮길 글과 그림을 고른다. 스캔에 읽어 둔 글이 넉넉하면 글을, 아니면 스캔한 그림을 옮긴다. */
async function settle(raw: Leaf, lose: (what: string) => void): Promise<Settled> {
  const leaf = dotted(raw);
  const { width, height } = leaf;
  const hidden = leaf.words.filter((word) => word.hidden);
  let words = leaf.words.filter((word) => !word.hidden);
  // 스캔 한 페이지를 가로로 긴 띠 여러 장으로 나눠 넣기도 한다.
  const wide = leaf.images.filter(({ w }) => w > width * 0.85);
  let backs = wide.reduce((sum, { h }) => sum + h, 0) > height * 0.85 ? wide : [];
  const scans = [...new Set([...backs, ...leaf.images.filter((image) => image.w * image.h > width * height * 0.3 && hidden.some((word) => inside(spot(word), image)))])];
  const heights = hidden.map(({ y }) => y);
  const enough = hidden.reduce((sum, { text }) => sum + text.trim().length, 0) >= ENOUGH && Math.max(...heights) - Math.min(...heights) > height / 3;
  // 계약서의 마지막 페이지처럼 글이 몇 줄뿐이어도, 나머지가 빈 종이면 그림이 없어도 된다.
  if (scans.length && (enough || leaf.scan?.bare)) {
    lose('스캔한 그림은 빼고 읽어 둔 글자만 옮김');
    return { ...leaf, ...dressed(leaf, leaf.words, lose), images: [...leaf.images.filter((image) => !scans.includes(image)), ...(leaf.scan?.missed ?? [])], backs: [] };
  }
  if (hidden.length) lose(leaf.scan ? '글이 적고 다른 그림이 있어, 읽은 글은 빼고 페이지를 그림으로 옮김' : '보이지 않게 넣은 글은 뺌');
  if (!words.length && !leaf.images.length && leaf.unread) {
    const box = { x: 0, y: 0, w: width, h: height };
    lose('글자를 읽을 수 없어 그림으로만 옮김');
    return { ...leaf, words, rules: [], fills: [], art: [], backs: [{ ...box, ...(await leaf.shoot(box)) }] };
  }
  if (leaf.unread) lose('읽을 수 없는 글자는 뺌');
  if (backs.length && !leaf.scan) lose(words.length ? '페이지 전체에 깔린 그림은 글 뒤에 둠' : '글자가 없어 그림으로만 옮김');
  return { ...leaf, ...dressed(leaf, words, lose), images: leaf.images.filter((image) => !backs.includes(image)), backs };
}

/** 가운뎃점을 글자가 아니라 작은 동그라미로 그린 문서가 많다. 글자 사이에 있으면 글로 되돌린다. */
function dotted(leaf: Leaf): Leaf {
  const words = [...leaf.words];
  const art = leaf.art.filter((dot) => {
    const { x, y } = center(dot);
    if (Math.max(dot.w, dot.h) > 4 || !near(dot.w, dot.h, 0.5)) return true;
    const row = leaf.words.filter((word) => !word.turned && y < word.y - word.size * 0.2 && y > word.y - word.size * 0.6 && dot.w < word.size * 0.35);
    // 글로도 적혀 있으면 겹쳐 그린 것이다.
    if (row.some((word) => /[·ㆍ‧・･•∙]/.test(word.text) && x > word.x - 3 && x < word.x + word.w + 3)) return false;
    const before = row.filter((word) => word.x + word.w <= x + 0.5).sort((a, b) => b.x + b.w - a.x - a.w)[0];
    const after = row.filter((word) => word.x >= x - 0.5).sort((a, b) => a.x - b.x)[0];
    if (!before || !after || dot.x - before.x - before.w > before.size * 0.6 || after.x - dot.x - dot.w > before.size * 0.6) return true;
    const left = before.x + before.w;
    words.push({ ...before, text: '·', x: left, w: Math.max(dot.w, after.x - left) });
    return false;
  });
  return { ...leaf, words, art };
}

/** 글에 링크를 달고, 어림한 바탕색은 그 위의 글이 보일 만한 것으로 고른다. */
function dressed({ links = [], fills }: Leaf, all: Word[], lose: (what: string) => void): { words: Word[]; fills: Fill[] } {
  if (links.some(({ url }) => !url)) lose('문서 안에서 옮겨 가는 링크는 글만 옮김');
  if (all.some(({ turned }) => turned)) lose('돌리거나 세로로 쓴 글은 가로로 바로 세움');
  if (fills.some(({ vague }) => vague)) lose('그러데이션과 무늬는 한 색으로 바꿈');
  const outside = links.filter(({ url }) => url);
  const words = all.map((word) => {
    const link = outside.find((each) => inside(spot(word), each))?.url;
    return link ? { ...word, link } : word;
  });
  if (outside.some((link) => !words.some((word) => word.link === link.url))) lose('그림에 건 링크는 뺌');
  const light = ({ color }: Word) => parseInt(color.slice(0, 2), 16) + parseInt(color.slice(2, 4), 16) + parseInt(color.slice(4), 16) > 560;
  return { words, fills: fills.map((fill) => (fill.vague && words.some((word) => light(word) && inside(spot(word), fill)) ? { ...fill, color: '595959' } : fill)) };
}

/** 글 뒤, 종이의 제자리에 놓은 그림. 자리를 차지하지 않는다. */
const behind = (images: Image[], newPage: boolean): Para => ({
  ...pageBreak(),
  para: { newPage: newPage || undefined, line: { exact: 1 } },
  inside: images.map(({ x, y, w, h, data, type }) => ({ kind: 'drawing', drawing: { kind: 'picture', width: w, height: h, data, type }, place: { x: { from: 'page', at: x }, y: { from: 'page', at: y }, wrap: 'behind' } })),
});

/** 이름이 없는 글꼴 가운데 눈에 띄게 진한 것은 굵은 글꼴이다. */
function embolden(leaves: Leaf[]): void {
  const inks = new Map<string, { letters: number; ink: number }>();
  const words = leaves.flatMap(({ words }) => words.filter(({ nameless }) => nameless?.ink));
  for (const { nameless, text } of words) {
    const sum = inks.get(nameless!.key) ?? { letters: 0, ink: 0 };
    inks.set(nameless!.key, { letters: sum.letters + text.length, ink: sum.ink + nameless!.ink * text.length });
  }
  const all = [...inks.values()].filter(({ letters }) => letters >= 20).map(({ letters, ink }) => ink / letters);
  const light = Math.min(...all);
  for (const word of words) {
    const { letters, ink } = inks.get(word.nameless!.key)!;
    if (ink / letters > light * 1.25) word.bold = true;
  }
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const round = (size: number) => Math.round(size * 2) / 2;
const pageNumbers = (pages: number[]) => {
  const own = [...new Set(pages)].map((page) => page + 1);
  return own.length > 5 ? `${own.slice(0, 5).join(', ')}페이지 등 ${own.length}페이지` : `${own.join(', ')}페이지`;
};
const pageBreak = (): Para => ({ kind: 'para', style: 0, para: { newPage: true, line: { exact: 1 } }, look: { size: 1 }, inside: [] });

/** 페이지가 바뀌는 자리. 문단이나 표가 이어지면 잇고, 앞쪽이 일찍 끝났으면 페이지를 나눈다. */
function join(blocks: Block[], before: Piece, next: Piece, early: boolean, known: Known): void {
  const last = blocks.at(-1);
  const [first] = next.blocks;
  if (last?.kind === 'table' && first?.kind === 'table' && before.columns && next.columns && before.columns.length === next.columns.length && before.columns.every((x, i) => near(x, next.columns![i], 3))) {
    const rows = [...first.rows];
    // 페이지마다 되풀이한 제목 줄은 하나만 남긴다.
    if (rows.length > 1 && plain(rows[0].cells.flatMap(({ blocks }) => blocks)) === plain(last.rows[0].cells.flatMap(({ blocks }) => blocks))) {
      rows.shift();
      last.rows[0].header = true;
    }
    last.rows.push(...rows);
    next.blocks = next.blocks.slice(1);
    return;
  }
  const [from, to] = [before.lines?.at(-1), next.lines?.[0]];
  if (last?.kind === 'para' && first?.kind === 'para' && from && to && !last.para.align?.match(/center|right/) && continues(from, to, before.right)) {
    last.inside = joined(last.inside, first.inside, known);
    next.blocks = next.blocks.slice(1);
    return;
  }
  if (early) next.blocks = broken(next.blocks);
}

/** 새 페이지에서 시작하게 */
function broken(blocks: Block[]): Block[] {
  const [first, ...rest] = blocks;
  return first?.kind === 'para' ? [{ ...first, para: { ...first.para, newPage: true } }, ...rest] : [pageBreak(), ...blocks];
}

const plain = (blocks: Block[]): string =>
  blocks.map((block) => (block.kind === 'para' ? block.inside.map((each) => (each.kind === 'text' ? each.text : '')).join('') : plain(block.rows.flatMap(({ cells }) => cells.flatMap(({ blocks }) => blocks))))).join('\n');

/** 이보다 작은 선 그림은 글머리표나 꾸밈이라 옮기지 않는다. */
const SMALL = 12;
const TRIMMED = '작은 선 그림과 꾸민 선은 뺌';

/** 한 페이지를 위에서부터 차례로 늘어놓는다. */
async function piecesOf(leaf: Leaf, body: Span, base: Omit<Setting, 'underlines'>, lose: (what: string) => void): Promise<Piece[]> {
  const { width, height } = leaf;
  const whole = (box: Box) => box.w > width * 0.85 && box.h > height * 0.85;
  let words = leaf.words;
  let images = leaf.images;
  const art = gather(leaf.art.filter((box) => !whole(box)));
  const grids = tablesOf(leaf.rules, leaf).filter((grid) => {
    const { x, y, w, h } = grid.box;
    // 제목 앞에 붙인 번호 상자는 옆의 글과 한 줄로 둔다.
    if (grid.cells.length === 1 && words.some((word) => !inside(spot(word), grid.box) && spot(word).y > y && spot(word).y < y + h)) return false;
    // 눈금이 있는 차트를 표로 보지 않는다.
    const drawn = art.filter((box) => inside(center(box), grid.box)).reduce((sum, { w, h }) => sum + w * h, 0);
    return drawn < w * h * 0.15 || words.filter((word) => inside(spot(word), { x, y, w, h })).length > grid.cells.length;
  });
  const figures: Box[] = [];
  // 그림이 자라며 함께 떠낼 바탕. 글이 여럿 든 큰 네모는 그림이 아니라 글의 바탕이다.
  const backdrops = leaf.fills.filter((fill) => fill.color !== 'FFFFFF' && !whole(fill));
  const crowded = new Set(backdrops.filter((fill) => words.filter((word) => inside(spot(word), fill)).length > 4));
  for (const box of art) {
    const grid = grids.find((grid) => inside(center(box), grid.box));
    if (grid) {
      // 칸에 찍은 도장이나 표시. 칸을 채운 빗금과 둥근 테두리는 옮길 수 없다.
      const cell = cellAt(grid, center(box));
      if (Math.min(box.w, box.h) >= SMALL && cell && box.w < cell.w * 0.9 && box.h < cell.h * 0.9) figures.push(box);
      else lose(TRIMMED);
      continue;
    }
    if (Math.min(box.w, box.h) < SMALL || (box.w < 40 && box.h < 24 && words.some((word) => inside(spot(word), box)))) {
      lose(TRIMMED);
      continue;
    }
    // 그림 둘레의 눈금과 막대도 함께 떠낸다.
    figures.push(grow(box, [...backdrops.filter((fill) => !crowded.has(fill) || fill.w * fill.h < box.w * box.h * 4), ...leaf.rules.filter((rule) => !grids.some((grid) => inside({ x: rule.x1, y: rule.y1 }, grid.box))).map(({ x1, x2, y1, y2 }) => ({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 }))]));
  }
  for (const figure of gather(figures, 1)) {
    const own = words.filter((word) => inside(spot(word), figure));
    // 글이 많으면 그림이 아니라 꾸민 글상자다. 글을 살린다.
    if (own.reduce((sum, { w, size }) => sum + w * size, 0) > figure.w * figure.h * 0.2) {
      lose(TRIMMED);
      continue;
    }
    const box = { x: Math.max(0, figure.x - 2), y: Math.max(0, figure.y - 2), w: Math.min(width - figure.x + 2, figure.w + 4), h: Math.min(height - figure.y + 2, figure.h + 4) };
    // 표 안에 겹쳐 찍은 도장은 그 밑의 글도 남긴다.
    if (!grids.some((grid) => inside(center(figure), grid.box))) words = words.filter((word) => !own.includes(word));
    images = images.filter((image) => !inside(center(image), figure));
    images.push({ ...box, ...(await leaf.shoot(box)) });
    lose('선으로 그린 그림은 사진으로 옮김');
  }
  if (leaf.fills.some((fill) => fill.color !== 'FFFFFF' && !whole(fill) && Math.min(fill.w, fill.h) > 8 && !leaf.words.some((word) => inside(spot(word), fill)) && ![...grids.map(({ box }) => box), ...figures].some((box) => inside(center(fill), box)))) lose(TRIMMED);
  // 칠한 바탕은 글자 바탕으로 옮긴다. 짙은 바탕의 흰 글자가 사라지지 않는다.
  const painted = leaf.fills.filter((fill) => !whole(fill));
  words = words.map((word) => {
    const back = painted.findLast((fill) => inside(spot(word), fill))?.color;
    return back && back !== 'FFFFFF' ? { ...word, back } : word;
  });
  const setting: Setting = { ...base, underlines: [] };
  setting.underlines = leaf.rules.filter(({ y1, y2, x1, x2 }) => y1 === y2 && !grids.some(({ box }) => inside({ x: (x1 + x2) / 2, y: y1 }, box)));
  const items: Item[] = [];
  for (const grid of grids) {
    const own = words.filter((word) => inside(spot(word), grid.box));
    const held = images.filter((image) => inside(center(image), grid.box));
    words = words.filter((word) => !own.includes(word));
    images = images.filter((image) => !held.includes(image));
    items.push({
      ...grid.box,
      make: (span) => ({ top: grid.box.y, bottom: grid.box.y + grid.box.h, right: span.right, blocks: [tableOf(grid, own, held, leaf.fills, span, setting)], columns: grid.xs, room: grid.ys[1] - grid.ys[0] }),
    });
  }
  for (const image of images) {
    // 나란히 놓인 그림은 한 줄에 둔다.
    const row = items.find((item) => item.row && image.y < item.y + item.h / 2 && item.y < image.y + image.h / 2);
    if (row) {
      row.row!.push(image);
      Object.assign(row, both(row, image));
      continue;
    }
    const own = [image];
    items.push({ x: image.x, y: image.y, w: image.w, h: image.h, row: own, make: (span) => pictures(own, span) });
  }
  return besides(words, items, body).flatMap(({ words, items, span, gap }) => flow(words, items, span, setting).map((piece) => (gap ? { ...piece, gap } : piece)));
}

/** 표나 그림. 놓일 단이 정해진 뒤에 만든다. */
type Item = Box & { row?: Image[]; make(span: Span): Piece };

function pictures(images: Image[], span: Span): Piece {
  const row = [...images].sort((a, b) => a.x - b.x);
  const [top, bottom] = [Math.min(...row.map(({ y }) => y)), Math.max(...row.map(({ y, h }) => y + h))];
  const align = alignOf(row[0].x, Math.max(...row.map(({ x, w }) => x + w)), span, 12);
  const room = Math.min(1, (span.right - span.left) / row.reduce((sum, { w }) => sum + w, 0));
  const inline = row.map(({ w, h, data, type }): Inline => ({ kind: 'drawing', drawing: { kind: 'picture', width: w * room, height: h * room, data, type } }));
  return { top, bottom, right: span.right, room: bottom - top, blocks: [{ kind: 'para', style: 0, para: { align }, look: { size: Math.min(10, Math.ceil((bottom - top) / 8)) }, inside: inline }] };
}

/** 한 단 안에서 표와 그림 사이사이에 글을 놓는다. */
function flow(words: Word[], items: Item[], span: Span, setting: Setting): Piece[] {
  const pieces = items.map((item) => item.make(span));
  const stops = pieces.map(({ top, bottom }) => (top + bottom) / 2).sort((a, b) => a - b);
  const groups = Array.from({ length: stops.length + 1 }, (): Word[] => []);
  for (const word of words) groups[stops.filter((stop) => stop < word.y - word.size / 3).length].push(word);
  for (const group of groups) pieces.push(...parasOf(linesOf(group), span, setting));
  return spaced(pieces.sort((a, b) => a.top - b.top));
}

interface Zone {
  words: Word[];
  items: Item[];
  span: Span;
  gap?: number;
}

/** 두 단 옆에 따로 둔 세 번째 단은 떼어 내어 그 뒤에 읽는다. */
function besides(words: Word[], items: Item[], body: Span): Zone[] {
  const wide = body.right - body.left;
  for (const part of Array.from({ length: 21 }, (_, i) => 0.6 + i * 0.01).flatMap((right) => [right, 1 - right])) {
    const x = body.left + wide * part;
    if (words.some((word) => word.x < x + 4 && word.x + word.w > x - 4) || items.some((item) => item.x < x - 4 && item.x + item.w > x + 4)) continue;
    const split = [true, false].map((left) => ({ words: words.filter((word) => word.x < x === left), items: items.filter((item) => item.x + item.w / 2 < x === left) }));
    const main = split[part > 0.5 ? 0 : 1];
    const side = split[part > 0.5 ? 1 : 0];
    if (linesOf(side.words).length < 6) continue;
    const reach = main.words.map((word) => [word.x, word.x + word.w]);
    const zones = inOrder(main.words, main.items, { left: Math.min(...reach.map(([from]) => from)), right: Math.max(...reach.map(([, to]) => to)) });
    if (!zones.some(({ gap }) => gap)) continue;
    const from = Math.min(...side.words.map((word) => word.x));
    return [...zones, { ...side, span: { left: from, right: Math.max(body.left + wide * (part > 0.5 ? 1 : 0), ...side.words.map((word) => word.x + word.w)) } }];
  }
  return inOrder(words, items, body);
}

/** 읽는 차례로 나눈다. 두 단으로 나뉜 글이면 왼쪽을 다 읽고 오른쪽으로 간다. */
function inOrder(words: Word[], items: Item[], body: Span): Zone[] {
  const one = [{ words, items, span: body }];
  const lines = linesOf(words);
  const wide = body.right - body.left;
  // 가운데를 넘어가는 줄. 단 사이는 낱말 사이보다 넓다.
  const crossing = (x: number) => lines.filter(({ words }) => words.some((word, i) => word.x < x && (word.x + word.w > x || (words[i + 1]?.x >= x && words[i + 1].x - word.x - word.w < 9))));
  let best: { x: number; crossed: Line[]; clear: number } | undefined;
  for (let part = 0.4; part <= 0.6; part += 0.01) {
    const x = body.left + wide * part;
    const crossed = crossing(x);
    if (crossed.length > lines.length / 3) continue;
    const free = words.filter((word) => !crossed.some((line) => line.words.includes(word)));
    const clear = Math.min(...free.map((word) => Math.abs(word.x + (word.x + word.w <= x ? word.w : 0) - x)));
    if (!best || crossed.length < best.crossed.length || (crossed.length === best.crossed.length && clear > best.clear)) best = { x, crossed, clear };
  }
  if (!best) return one;
  const { x, crossed } = best;
  const over = new Set(crossed.flatMap(({ words }) => words));
  const sides = [words.filter((word) => !over.has(word) && word.x < x), words.filter((word) => !over.has(word) && word.x >= x)];
  if (sides.some((side) => !side.length)) return one;
  const spans = [
    { left: body.left, right: Math.max(...sides[0].map(({ x, w }) => x + w)) },
    { left: Math.min(...sides[1].map(({ x }) => x)), right: body.right },
  ];
  // 글줄이 양쪽 모두 많고 길어야 단이다. 짧으면 표처럼 맞춘 글이다.
  for (const [i, side] of sides.entries()) {
    const own = linesOf(side);
    if (own.length < 6 || middle(own.map(({ x1, x2 }) => x2 - x1)) < (spans[i].right - spans[i].left) * 0.75) return one;
  }
  const gap = spans[1].left - spans[0].right;
  const wideItems = items.filter((item) => item.x < x - 4 && item.x + item.w > x + 4);
  const bars = [...crossed.map((line) => ({ top: topOf(line), bottom: bottomOf(line), line, item: undefined })), ...wideItems.map((item) => ({ top: item.y, bottom: item.y + item.h, line: undefined, item }))].sort((a, b) => a.top - b.top);
  const zones: Zone[] = [];
  let from = -Infinity;
  for (const bar of [...bars, undefined]) {
    const to = bar?.top ?? Infinity;
    for (const [i, side] of sides.entries()) {
      const own = side.filter((word) => word.y > from && word.y <= to + word.size * 0.5);
      const held = items.filter((item) => !wideItems.includes(item) && item.x + item.w / 2 < x === !i && center(item).y > from && center(item).y <= to);
      if (own.length || held.length) zones.push({ words: own, items: held, span: spans[i], gap });
    }
    if (!bar) break;
    from = bar.bottom;
    let zone = zones.at(-1);
    if (!zone || zone.gap) zones.push((zone = { words: [], items: [], span: body }));
    if (bar.line) zone.words.push(...bar.line.words);
    else zone.items.push(bar.item);
  }
  return zones;
}

/** 앞에 놓인 것과의 거리를 문단 앞 간격으로 적는다. */
function spaced(pieces: Piece[]): Piece[] {
  for (const [i, { top, blocks }] of pieces.entries()) {
    const [first] = blocks;
    const before = pieces[i - 1];
    if (!before) continue;
    const last = before.blocks.at(-1);
    if (first?.kind === 'table') {
      const gap = Math.round(clamp(top - before.bottom, 0, 60));
      if (last?.kind === 'para') last.para = { ...last.para, after: gap };
      else if (gap > 1) pieces[i - 1] = { ...before, blocks: [...before.blocks, { kind: 'para', style: 0, para: { line: { exact: Math.max(1, gap) } }, look: { size: 1 }, inside: [] }] };
    }
    if (first?.kind !== 'para') continue;
    const line = first.para.line && 'least' in first.para.line ? first.para.line.least - (first.inside.length ? sizeOf(first) * 1.1 : 0) : 0;
    first.para = { ...first.para, before: Math.round(clamp(top - before.bottom - Math.max(0, line), 0, 60)) };
  }
  return pieces;
}
const sizeOf = ({ inside, look }: Para) => Math.max(look.size ?? 10, ...inside.map((each) => (each.kind === 'text' ? (each.look.size ?? 0) : 0)));

const center = ({ x, y, w, h }: Box) => ({ x: x + w / 2, y: y + h / 2 });
const spot = ({ x, y, w, size }: Word) => ({ x: x + w / 2, y: y - size * 0.35 });
const inside = ({ x, y }: { x: number; y: number }, box: Box) => x >= box.x - 1 && x <= box.x + box.w + 1 && y >= box.y - 1 && y <= box.y + box.h + 1;
const touch = (a: Box, b: Box, by: number) => a.x <= b.x + b.w + by && b.x <= a.x + a.w + by && a.y <= b.y + b.h + by && b.y <= a.y + a.h + by;

/** 가까이 붙은 것끼리 묶는다. */
function gather(boxes: Box[], by = 8): Box[] {
  const made: Box[] = [];
  for (let box of boxes.slice(0, 5000)) {
    for (let at = made.findIndex((each) => touch(each, box, by)); at >= 0; at = made.findIndex((each) => touch(each, box, by))) box = both(box, made.splice(at, 1)[0]);
    made.push(box);
  }
  return made;
}

function grow(box: Box, others: Box[]): Box {
  let rest = others;
  for (let more = true; more; ) {
    more = false;
    const next: Box[] = [];
    for (const other of rest) {
      if (touch(box, other, 4)) {
        box = both(box, other);
        more = true;
      } else next.push(other);
    }
    rest = next;
  }
  return box;
}

/** 위아래로 겹치는 그림은 한 줄에 놓는다. */
function rowsOf(images: Image[]): Image[][] {
  const rows: Image[][] = [];
  for (const image of [...images].sort((a, b) => a.y - b.y)) {
    const row = rows.at(-1);
    if (row && image.y < row[0].y + row[0].h / 2) row.push(image);
    else rows.push([image]);
  }
  return rows.map((row) => row.sort((a, b) => a.x - b.x));
}

// ── 줄과 문단 ──────────────────────────────

function linesOf(words: Word[]): Line[] {
  const rows: Word[][] = [];
  // 큰 글자로 줄을 먼저 세우고 위 첨자처럼 작은 글자를 붙인다.
  for (const word of [...words].sort((a, b) => Math.round(b.size) - Math.round(a.size) || a.y - b.y || a.x - b.x)) {
    const row = rows.findLast((each) => {
      const [{ y, size }] = each;
      if (Math.abs(y - word.y) < size * 0.35) return true;
      return word.size < size * 0.8 && word.y < y && word.y > y - size * 0.75 && each.some(({ x, w }) => word.x < x + w + size && word.x + word.w > x - size);
    });
    if (row) row.push(word);
    else rows.push([word]);
  }
  rows.sort((a, b) => a[0].y - b[0].y);
  return rows.map((row) => {
    row.sort((a, b) => a.x - b.x);
    const size = row.reduce((most, word) => (word.text.length > most.text.length ? word : most)).size;
    return { words: row, text: row.map((word, i) => gapBefore(row, i) + word.text).join('').trim(), x1: row[0].x, x2: Math.max(...row.map(({ x, w }) => x + w)), y: row.reduce((most, word) => (word.text.length > most.text.length ? word : most)).y, size };
  });
}

/** 낱말 사이의 빈 곳을 빈칸이나 탭으로 */
function gapBefore(row: Word[], i: number): string {
  if (!i) return '';
  const [before, word] = [row[i - 1], row[i]];
  const gap = word.x - before.x - before.w;
  const size = Math.max(before.size, word.size);
  if (gap > size * 1.1 && spread(row, size)) return ' ';
  if (gap > size * 2.5) return '\t';
  // 여러 칸을 띄워 줄을 맞춘 곳
  if (gap > size * 1.1) return ' '.repeat(Math.round(gap / (size * 0.5)) - (/\s$/.test(before.text) ? 1 : 0));
  // Word 는 한글과 숫자 사이를 빈칸 없이 조금 벌린다.
  const [a, b] = [before.text.at(-1)!, word.text[0]];
  const shifted = (HANGUL.test(a) && /[\dA-Za-z]/.test(b)) || (/[\dA-Za-z]/.test(a) && HANGUL.test(b));
  return gap > size * (shifted ? 0.27 : 0.15) && !/\s$/.test(before.text) && !/^\s/.test(word.text) ? ' ' : '';
}

/** 양쪽 끝을 맞추느라 낱말 사이를 고르게 벌린 줄인지 */
function spread(row: Word[], size: number): boolean {
  const gaps = row.slice(1).map(({ x }, i) => x - row[i].x - row[i].w).filter((gap) => gap > size * 0.15);
  return gaps.length > 2 && Math.max(...gaps) - Math.min(...gaps) < size * 0.5;
}

/** 다음 줄이 번호나 글머리표로 시작하는지. 가득 찬 줄에 이어지는 날짜와 '…한|다.' 는 번호가 아니다. */
function opens(before: Line, next: Line): boolean {
  if (!MARKER.test(next.text)) return false;
  return !(/\d\.\s?$/.test(before.text) || (/^다\./.test(next.text) && HANGUL.test(before.text.at(-1)!)));
}

/** 줄 뒤에 다음 줄의 첫 낱말이 들어갈 자리가 있었으면 거기서 문단이 끝난 것이다. */
function continues(before: Line, next: Line, right: number): boolean {
  if (!near(before.size, next.size, before.size * 0.12) || opens(before, next) || next.text.includes('\t')) return false;
  const [first] = next.text.split(/\s/);
  const long = [...first].reduce((sum, c) => sum + (c > '\u00ff' ? 1 : 0.55), 0) * next.size;
  return right - before.x2 < long + next.size * 0.3;
}

function alignOf(x1: number, x2: number, { left, right }: Span, slack: number): 'center' | 'right' | undefined {
  const [before, after] = [x1 - left, right - x2];
  if (before > slack && after > slack && near(before, after, slack)) return 'center';
  return after < slack * 0.6 && before > (right - left) * 0.35 ? 'right' : undefined;
}

function parasOf(lines: Line[], span: Span, setting: Setting): Piece[] {
  const gaps = lines.slice(1).map((line, i) => line.y - lines[i].y).filter((gap) => gap > 2);
  const usual = gaps.length ? middle(gaps) : 0;
  const groups: Line[][] = [];
  for (const line of lines) {
    const group = groups.at(-1);
    const before = group?.at(-1);
    if (group && before) {
      const gap = line.y - before.y;
      const pitch = group.length > 1 ? before.y - group.at(-2)!.y : Math.min(usual || Infinity, before.size * 2.1);
      const steady = gap < pitch * 1.25 + 1;
      // 둘째 줄부터는 왼쪽 끝이 가지런하다.
      const even = group.length < 2 ? line.x1 < before.x1 + before.size * 3.5 : near(line.x1, before.x1, before.size * 0.7);
      const alone = alignOf(before.x1, before.x2, span, before.size) && alignOf(line.x1, line.x2, span, line.size);
      if (steady && even && !alone && continues(before, line, span.right)) {
        group.push(line);
        continue;
      }
    }
    groups.push([line]);
  }
  return groups.map((group): Piece => {
    const [first] = group;
    const rest = group.slice(1);
    const align = rest.length ? undefined : alignOf(first.x1, first.x2, span, first.size);
    const indent = rest.length ? Math.min(...rest.map(({ x1 }) => x1)) : first.x1;
    const pitch = rest.length ? (group.at(-1)!.y - first.y) / rest.length : first.size * 1.3;
    const look = lookOf(first.words[0], setting.font);
    let made: Inline[] = [];
    for (const line of group) made = made.length ? joined(made, inlinesOf(line, setting), setting.known) : inlinesOf(line, setting);
    const tabs = first.words.flatMap((word, i) => (gapBefore(first.words, i) === '\t' ? [{ at: Math.round(word.x - span.left), align: 'left' as const, leader: false }] : []));
    return {
      top: topOf(first),
      bottom: bottomOf(group.at(-1)!),
      right: span.right,
      room: pitch * Math.min(2, group.length),
      lines: group,
      blocks: [
        {
          kind: 'para',
          style: 0,
          para: {
            align: align ?? (rest.length ? 'both' : undefined),
            ...(align ? {} : { left: Math.max(0, Math.round(indent - span.left)), first: Math.round(first.x1 - indent) }),
            line: { least: Math.round(pitch * 10) / 10 },
            breakWords: rest.some((line, i) => HANGUL.test(group[i].text.at(-1)!) && HANGUL.test(line.text[0]) && !spaceAfter(group[i]) && cut(group[i].text, line.text, setting.known)),
            tabs: tabs.length ? tabs : undefined,
          },
          look,
          inside: made,
        },
      ],
    };
  });
}

const spaceAfter = ({ words }: Line) => /\s$/.test(words.at(-1)!.text);

function lookOf({ font, bold, italic, size, color, back, link }: Word, main: string): Look {
  return { hangul: font || main, latin: font || main, size: round(size), bold, italic, color: color === '000000' ? undefined : color, fill: back, link };
}

function inlinesOf(line: Line, { font, underlines }: Setting): Inline[] {
  const made: Inline[] = [];
  for (const [i, word] of line.words.entries()) {
    const gap = gapBefore(line.words, i);
    const under = underlines.some(({ x1, x2, y1 }) => y1 > word.y - 0.5 && y1 < word.y + word.size * 0.3 && x1 < word.x + word.w * 0.25 && x2 > word.x + word.w * 0.75);
    const look: Look = { ...lookOf(word, font), underline: under ? 'single' : undefined };
    if (word.size < line.size * 0.75 && word.y < line.y - line.size * 0.15) [look.raise, look.size] = ['superscript', round(line.size)];
    const last = made.at(-1);
    if (last?.kind === 'text' && JSON.stringify(last.look) === JSON.stringify(look)) last.text += gap + word.text;
    else made.push({ kind: 'text', text: gap + word.text, look });
  }
  return made;
}

const letters = (word: string) => word.replace(/[^\p{L}\p{N}]/gu, '');

function vocabulary(leaves: Leaf[]): Known {
  const known: Known = new Set();
  // 줄의 처음과 끝에 있는 낱말은 잘린 것일 수 있다.
  for (const { words } of leaves) for (const { text } of linesOf(words)) for (const word of text.split(/\s+/).slice(1, -1)) known.add(letters(word));
  return known;
}

/** 줄이 바뀐 자리가 낱말 가운데인지. 이은 낱말은 문서에 있는데 앞 토막은 없으면 그렇다고 본다. */
function cut(before: string, next: string, known: Known): boolean {
  if (/[(“‘「『[<·]$/.test(before) || /^[)”’」』\]>·,]/.test(next)) return true;
  if (/제\d*$/.test(before) && /^(\d|[조항호편장절관])/.test(next)) return true;
  const [a, b] = [letters(before.split(/\s+/).at(-1)!), letters(next.split(/\s+/)[0])];
  return known.has(a + b) && !(known.has(a) && known.has(b));
}

/** 다음 줄을 잇는다. */
function joined(before: Inline[], next: Inline[], known: Known): Inline[] {
  const [last, first] = [before.at(-1), next[0]];
  if (last?.kind !== 'text' || first?.kind !== 'text') return [...before, ...next];
  const [a, b] = [last.text.at(-1) ?? '', first.text[0] ?? ''];
  let text = last.text;
  if (/[A-Za-z]-$/.test(text) && /[a-z]/.test(b)) text = text.slice(0, -1);
  else if (!/\s/.test(a) && !/\s/.test(b) && !cut(text, first.text, known)) text += ' ';
  if (JSON.stringify(last.look) === JSON.stringify(first.look)) return [...before.slice(0, -1), { ...last, text: text + first.text }, ...next.slice(1)];
  return [...before.slice(0, -1), { ...last, text }, ...next];
}

// ── 표 ──────────────────────────────

interface Grid {
  box: Box;
  xs: number[];
  ys: number[];
  cells: { row: number; column: number; down: number; across: number }[];
  upright: Rule[];
  level: Rule[];
}

/** 이어지거나 겹친 선을 하나로 */
function merged(rules: Rule[], along: 'x' | 'y'): Rule[] {
  const across = along === 'x' ? 'y' : 'x';
  const made: Rule[] = [];
  for (const rule of [...rules].sort((a, b) => a[`${across}1`] - b[`${across}1`] || a[`${along}1`] - b[`${along}1`])) {
    const same = made.findLast((each) => near(each[`${across}1`], rule[`${across}1`], 1.2) && rule[`${along}1`] <= each[`${along}2`] + (rule[`${along}2`] - rule[`${along}1`] < 15 ? 5 : 2) && rule[`${along}2`] >= each[`${along}1`] - 2);
    if (same) {
      same[`${along}1`] = Math.min(same[`${along}1`], rule[`${along}1`]);
      same[`${along}2`] = Math.max(same[`${along}2`], rule[`${along}2`]);
      same.width = Math.max(same.width, rule.width);
    } else made.push({ ...rule });
  }
  return made;
}

function tablesOf(rules: Rule[], page: { width: number; height: number }): Grid[] {
  const upright = merged(rules.filter(({ x1, x2 }) => x1 === x2), 'y').filter(({ y1, y2 }) => y2 - y1 > 5);
  const level = merged(rules.filter(({ x1, x2 }) => x1 !== x2), 'x').filter(({ x1, x2 }) => x2 - x1 > 5);
  const seen = new Set<Rule>();
  const grids: Grid[] = [];
  const cross = (v: Rule, h: Rule) => h.x1 - 2 <= v.x1 && v.x1 <= h.x2 + 2 && v.y1 - 2 <= h.y1 && h.y1 <= v.y2 + 2;
  for (const start of upright) {
    if (seen.has(start)) continue;
    seen.add(start);
    const own = { upright: [] as Rule[], level: [] as Rule[] };
    const queue = [start];
    for (let rule = queue.pop(); rule; rule = queue.pop()) {
      const standing = rule.x1 === rule.x2;
      own[standing ? 'upright' : 'level'].push(rule);
      for (const other of standing ? level : upright) {
        if (seen.has(other) || !(standing ? cross(rule, other) : cross(other, rule))) continue;
        seen.add(other);
        queue.push(other);
      }
    }
    const grid = gridOf(own.upright, own.level);
    if (!grid || grid.cells.length > 5000) continue;
    const { w, h } = grid.box;
    // 페이지 전체를 두른 테두리는 표가 아니다.
    if (grid.cells.length === 1 && w > page.width * 0.8 && h > page.height * 0.7) continue;
    grids.push(grid);
  }
  // 칸 안에 든 표는 바깥 표의 칸으로 본다.
  return grids.filter((grid) => !grids.some((other) => other !== grid && other.box.w * other.box.h > grid.box.w * grid.box.h && inside(center(grid.box), other.box)));
}

function places(values: number[], low: number, high: number): number[] {
  const made: number[] = [];
  for (const value of [...values].sort((a, b) => a - b)) if (!made.length || value - made.at(-1)! > 3) made.push(value);
  // 바깥 세로줄을 긋지 않는 표도 많다.
  if (!made.length || made[0] - low > 4) made.unshift(low);
  if (high - made.at(-1)! > 4) made.push(high);
  return made;
}

function gridOf(upright: Rule[], level: Rule[]): Grid | undefined {
  if (level.length < 2) return undefined;
  const xs = places(upright.map(({ x1 }) => x1), Math.min(...level.map(({ x1 }) => x1)), Math.max(...level.map(({ x2 }) => x2)));
  const ys = places(level.map(({ y1 }) => y1), Math.min(...upright.map(({ y1 }) => y1)), Math.max(...upright.map(({ y2 }) => y2)));
  if (xs.length < 2 || ys.length < 2) return undefined;
  const [rows, columns] = [ys.length - 1, xs.length - 1];
  if (rows * columns > 5000) return undefined;
  const walled = (x: number, row: number) => upright.some((rule) => near(rule.x1, x, 3) && rule.y1 <= ys[row] + (ys[row + 1] - ys[row]) * 0.3 && rule.y2 >= ys[row + 1] - (ys[row + 1] - ys[row]) * 0.3);
  const floored = (y: number, column: number) => level.some((rule) => near(rule.y1, y, 3) && rule.x1 <= xs[column] + (xs[column + 1] - xs[column]) * 0.3 && rule.x2 >= xs[column + 1] - (xs[column + 1] - xs[column]) * 0.3);
  const taken = Array.from({ length: rows }, () => new Array<boolean>(columns).fill(false));
  const cells: Grid['cells'] = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      if (taken[row][column]) continue;
      let across = 1;
      while (column + across < columns && !taken[row][column + across] && !walled(xs[column + across], row)) across++;
      let down = 1;
      const open = (next: number) => Array.from({ length: across }, (_, i) => column + i).every((at) => !taken[next][at] && !floored(ys[next], at) && (at === column || !walled(xs[at], next)));
      while (row + down < rows && open(row + down)) down++;
      for (let r = row; r < row + down; r++) taken[r].fill(true, column, column + across);
      cells.push({ row, column, down, across });
    }
  }
  return { box: { x: xs[0], y: ys[0], w: xs.at(-1)! - xs[0], h: ys.at(-1)! - ys[0] }, xs, ys, cells, upright, level };
}

function cellAt({ xs, ys, cells }: Grid, { x, y }: { x: number; y: number }): Box | undefined {
  return cells
    .map(({ row, column, down, across }) => ({ x: xs[column], y: ys[row], w: xs[column + across] - xs[column], h: ys[row + down] - ys[row] }))
    .find((box) => x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h);
}

const pen = (rule: Rule | undefined): Pen | undefined => rule && { style: 'single', width: clamp(rule.width, 0.25, 6), color: rule.color };

function tableOf(grid: Grid, words: Word[], images: Image[], fills: Fill[], body: Span, setting: Setting): Table {
  const { xs, ys, upright, level } = grid;
  const pad = 3;
  const made = grid.cells.map(({ row, column, down, across }) => {
    const box = { x: xs[column], y: ys[row], w: xs[column + across] - xs[column], h: ys[row + down] - ys[row] };
    const at = center(box);
    const wall = (x: number) => upright.find((rule) => near(rule.x1, x, 3) && rule.y1 < at.y && rule.y2 > at.y);
    const floor = (y: number) => level.find((rule) => near(rule.y1, y, 3) && rule.x1 < at.x && rule.x2 > at.x);
    const borders: Borders = {};
    for (const [side, line] of [['top', floor(box.y)], ['bottom', floor(box.y + box.h)], ['left', wall(box.x)], ['right', wall(box.x + box.w)]] as const) if (line) borders[side] = pen(line);
    // 한 칸으로 읽은 자리를 같은 색 여러 조각이 이어 칠했을 수도 있다.
    const colored = (color: string) => fills.reduce((sum, fill) => sum + (fill.color === color ? shared(fill, box) : 0), 0);
    const paint = fills.findLast((fill) => inside(at, fill) && colored(fill.color) > box.w * box.h * 0.7)?.color;
    const within = { x: box.x + 1, y: box.y + 1, w: box.w - 2, h: box.h - 2 };
    const own = words.filter((word) => inside(spot(word), within)).map((word) => (word.back === paint ? { ...word, back: undefined } : word));
    const span = { left: box.x + pad, right: box.x + box.w - pad };
    const pieces = spaced([
      ...parasOf(linesOf(own), span, setting),
      ...rowsOf(images.filter((image) => inside(center(image), box))).map((row): Piece => ({
        top: row[0].y,
        bottom: row[0].y + row[0].h,
        right: span.right,
        room: 0,
        blocks: [{ kind: 'para', style: 0, para: { align: 'center' }, look: { size: 10 }, inside: row.map(({ w, h, data, type }) => ({ kind: 'drawing', drawing: { kind: 'picture', width: Math.min(w, box.w - pad * 2), height: h, data, type } })) }],
      })),
    ].sort((a, b) => a.top - b.top));
    const blocks = pieces.flatMap(({ blocks }) => blocks);
    const [above, below] = pieces.length ? [pieces[0].top - box.y, box.y + box.h - pieces.at(-1)!.bottom] : [0, 0];
    const valign: Cell['valign'] = near(above, below, 4) ? 'center' : above < below ? 'top' : 'bottom';
    return { row, column, down, across, cell: { borders, fill: paint === 'FFFFFF' ? undefined : paint, valign, blocks } };
  });
  const rows = ys.slice(1).map((y, row) => ({
    height: Math.max(0, y - ys[row] - 0.5),
    cells: made
      .filter((each) => each.row <= row && row < each.row + each.down)
      .sort((a, b) => a.column - b.column)
      .map(({ row: first, down, across, cell }): Cell => ({ ...cell, span: across, merge: down > 1 ? (first === row ? 'start' : 'more') : undefined, blocks: first === row ? cell.blocks : [] })),
  }));
  const align = alignOf(grid.box.x, grid.box.x + grid.box.w, body, 10);
  return { kind: 'table', align, columns: xs.slice(1).map((x, i) => x - xs[i]), rows, margin: { top: 0, bottom: 0, left: pad, right: pad } };
}

// ── 머리말과 꼬리말 ──────────────────────────────

interface Margin {
  at: number;
  blocks: Block[];
}

/** 페이지마다 되풀이되는 위아래 글과 페이지 번호를 찾는다. */
function findMargins(leaves: Leaf[]): { words: Set<Word>; sections(from: number, font: string): { header?: Margin; footer?: Margin; start?: number } } {
  const words = new Set<Word>();
  const seen = new Map<string, { page: number; line: Line; top: boolean }[]>();
  for (const [page, leaf] of leaves.entries()) {
    const lines = linesOf(leaf.words).sort((a, b) => a.y - b.y);
    for (const top of [true, false]) {
      for (const line of top ? lines.slice(0, 2) : lines.slice(-2)) {
        if (top ? line.y > leaf.height * 0.12 : line.y < leaf.height * 0.88) continue;
        const key = `${top} ${line.text.replace(/\d+/g, '#').replace(/\s/g, '')} ${Math.round(line.y / 6)}`;
        seen.set(key, [...(seen.get(key) ?? []), { page, line, top }]);
      }
    }
  }
  const kept: { page: number; line: Line; top: boolean; counted: boolean }[] = [];
  for (const group of seen.values()) {
    if (group.length < 3 || group.length < leaves.length * 0.4) continue;
    const numbers = group.map(({ line }) => Number(line.text.match(/\d+/)?.[0]));
    const steps = numbers.slice(1).filter((n, i) => n - numbers[i] === group[i + 1].page - group[i].page).length;
    const counted = steps >= (group.length - 1) * 0.8;
    const same = new Set(group.map(({ line }) => line.text)).size === 1;
    if (!counted && !same) continue;
    for (const each of group) {
      kept.push({ ...each, counted });
      for (const word of each.line.words) words.add(word);
    }
  }
  const sections = (from: number, font: string) => {
    const make = (top: boolean): (Margin & { start?: number }) | undefined => {
      const at = kept.filter((each) => each.top === top && each.page >= from);
      const page = Math.min(...at.map(({ page }) => page));
      const own = at.filter((each) => each.page === page);
      if (!own.length) return undefined;
      const leaf = leaves[page];
      let start: number | undefined;
      const blocks = own.map(({ line, counted }): Block => {
        const look = lookOf(line.words[0], font);
        const parts = line.text.match(/^(\D*)(\d+)([\s\S]*)$/);
        const text = (text: string): Inline[] => (text ? [{ kind: 'text', text, look }] : []);
        if (counted && parts) start = Number(parts[2]) - (page - from);
        const xs = leaf.words.map(({ x }) => x);
        const span = { left: Math.min(...xs), right: Math.max(...leaf.words.map(({ x, w }) => x + w)) };
        const align = near(line.x1 + line.x2, leaf.width, 40) ? 'center' : alignOf(line.x1, line.x2, span, 12);
        return { kind: 'para', style: 0, para: { align }, look, inside: counted && parts ? [...text(parts[1]), { kind: 'page', of: 'number', look }, ...text(parts[3])] : text(line.text) };
      });
      return { at: Math.max(14, top ? topOf(own[0].line) : leaf.height - bottomOf(own.at(-1)!.line)), blocks, start };
    };
    const [header, footer] = [make(true), make(false)];
    const start = footer?.start ?? header?.start;
    return { header, footer, start: start !== undefined && start >= 0 && start !== from + 1 ? start : undefined };
  };
  return { words, sections };
}
