import type { Block, Inline, Look, Level, Para, Table, Writing } from './model.ts';
import { texOf } from './tex.ts';

/** 제목 단계가 없는 문서에서 제목으로 볼 만한 길이 */
const TITLE = 50;
const LINK = /^(?:https?|mailto):/i;

export function writeMarkdown(writing: Writing): { text: string; notes: string[] } {
  return new Writer(writing).write();
}

class Writer {
  private writing: Writing;
  private counts = new Map<number, number[]>();
  /** 이어지는 번호 목록의 바깥쪽 단계들. 안쪽 단계는 바깥 번호의 폭만큼 들여 쓴다. */
  private nest: { level: number; width: number }[] = [];
  private footnotes: string[] = [];
  private pictures = 0;
  private merged = 0;
  /** 본문 글자 크기와, 큰 순서로 늘어놓은 제목 글자 크기 */
  private body: number;
  private titles: number[];
  /** 문서 이름으로 보이는, 가운데에 놓인 첫 문단 */
  private name: Para | undefined;

  constructor(writing: Writing) {
    this.writing = writing;
    const paras = writing.sections.flatMap(({ blocks }) => blocks.filter((block): block is Para => block.kind === 'para'));
    const sizes = new Map<number, number>();
    for (const para of paras) for (const { text, look } of runs(para.inside)) sizes.set(this.sizeOf(para, look), (sizes.get(this.sizeOf(para, look)) ?? 0) + text.length);
    this.body = [...sizes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10;
    const first = paras.find((para) => plain([para]));
    if (first?.para.align === 'center' && plain([first]).length <= TITLE) this.name = first;
    this.titles = [...new Set(paras.filter((para) => this.standsOut(para)).map((para) => this.tallest(para)))].sort((a, b) => b - a);
  }

  write(): { text: string; notes: string[] } {
    const { sections, notes } = this.writing;
    const parts = this.blocks(sections.flatMap(({ blocks }) => blocks));
    if (this.footnotes.length) parts.push(this.footnotes.join('\n\n'));
    const running = sections.some(({ header, footer }) => [header, footer].some(({ main, even, first }) => plain([...main, ...(even ?? []), ...(first ?? [])])));
    return {
      text: `${parts.join('\n\n')}\n`,
      notes: [
        ...notes,
        ...(this.pictures ? [`그림 ${this.pictures}개는 넣지 않고 자리만 표시함`] : []),
        ...(this.merged ? [`합친 칸이 있는 표 ${this.merged}개는 글을 첫 칸에만 적음`] : []),
        ...(running ? ['머리말과 꼬리말은 넣지 않음'] : []),
      ],
    };
  }

  /** 문단과 표마다 한 덩이. 이어지는 목록은 한 덩이로 묶는다. */
  private blocks(blocks: Block[]): string[] {
    const parts: string[] = [];
    let listed = false;
    for (const block of blocks) {
      if (block.kind === 'table') {
        this.nest = [];
        listed = false;
        parts.push(this.table(block));
        continue;
      }
      const { text, list, apart } = this.para(block);
      if (text) {
        if (list && listed) parts.push(`${parts.pop()}\n${text}`);
        else parts.push(text);
        listed = list;
      }
      if (apart.length) {
        parts.push(...apart);
        listed = false;
      }
    }
    return parts.filter(Boolean);
  }

  private para(para: Para): { text: string; list: boolean; apart: string[] } {
    const { inside, para: look } = para;
    const apart = boxesIn(inside).flatMap((blocks) => this.blocks(blocks));
    const words = plain([para]);
    const label = look.list && words ? this.number(look.list) : undefined;
    const rank = words ? this.rank(para, words) : 0;
    if (rank) {
      this.nest = [];
      const text = this.inline(inside, true).replace(/\s*\n\s*/g, ' ').trim();
      return { text: `${'#'.repeat(rank)} ${label && !label.bullet ? `${escape(label.text)} ` : ''}${text}`, list: false, apart };
    }
    const text = this.inline(inside).trim();
    if (!text) return { text: '', list: false, apart };
    const mark = label && (label.bullet ? '-' : /^\d{1,9}[.)]$/.test(label.text) ? label.text : '');
    if (!mark) {
      this.nest = [];
      return { text: `${label ? `${escape(label.text)} ` : ''}${label ? text : opening(text)}`.replace(/\n/g, '\\\n'), list: false, apart };
    }
    const { level } = look.list!;
    while (this.nest.length && this.nest.at(-1)!.level >= level) this.nest.pop();
    const indent = ' '.repeat(this.nest.reduce((sum, { width }) => sum + width, 0));
    this.nest.push({ level, width: mark.length + 1 });
    return { text: `${indent}${mark} ${text.replace(/\n/g, `\\\n${indent}${' '.repeat(mark.length + 1)}`)}`, list: true, apart };
  }

  private number({ id, level }: { id: number; level: number }): { text: string; bullet: boolean } | undefined {
    const levels = this.writing.lists[id];
    const own = levels?.[level];
    if (!own) return undefined;
    if (own.format === 'bullet') return { text: own.text, bullet: true };
    const counts = this.counts.get(id) ?? [];
    this.counts.set(id, counts);
    counts.length = Math.min(counts.length, level + 1);
    counts[level] = (counts[level] ?? own.start - 1) + 1;
    const text = own.text.replace(/%(\d)/g, (_, at) => numeral(levels[at - 1] ?? own, counts[at - 1] ?? levels[at - 1]?.start ?? 1));
    return { text: text.trim(), bullet: false };
  }

  /** 제목이면 그 단계(1~6), 아니면 0 */
  private rank(para: Para, words: string): number {
    if (para === this.name) return 1;
    const { outline } = para.para;
    // 한글에서는 '1.', '가.' 로 시작하는 본문에도 개요 단계를 쓴다. 긴 글과 문장은 제목이 아니다.
    if (outline !== undefined) return words.length <= TITLE && !/[.。!?]$|다$/.test(words) ? Math.min(6, outline + 1) : 0;
    if (/^제\s*\d+\s*[편장절관](?:\s|$)/.test(words) && words.length <= TITLE) return { 편: 1, 장: 2, 절: 3, 관: 4 }[/[편장절관]/.exec(words)![0]]!;
    if (/^[Ⅰ-Ⅻ]/.test(words) && words.length <= TITLE && !/[.。]$/.test(words)) return 2;
    return this.standsOut(para) ? Math.min(3, this.titles.indexOf(this.tallest(para)) + 1) : 0;
  }

  /** 본문보다 뚜렷하게 큰 글자로 쓴 짧은 한 줄 */
  private standsOut(para: Para): boolean {
    const words = plain([para]);
    return !!words && words.length <= TITLE && !/[.。]$/.test(words) && !para.inside.some((each) => each.kind === 'text' && each.text.trim().includes('\n')) && this.tallest(para) >= this.body * 1.25;
  }

  /** 글자 대부분이 쓰는 크기 */
  private tallest(para: Para): number {
    const own = runs(para.inside).filter(({ text }) => text.trim());
    const longest = own.sort((a, b) => b.text.length - a.text.length)[0];
    return longest ? this.sizeOf(para, longest.look) : 0;
  }

  private sizeOf(para: Para, look: Look): number {
    return Math.round(look.size ?? para.look.size ?? this.writing.styles[para.style]?.look.size ?? this.writing.styles[0]?.look.size ?? 10);
  }

  private inline(inside: Inline[], calm = false): string {
    const parts: string[] = [];
    const flat = joined(inside);
    for (const [i, each] of flat.entries()) {
      if (each.kind === 'text') {
        const text = escape(each.text.replace(/\t/g, ' '));
        const { link } = each.look;
        const styled = calm ? text : dressed(text, each.look, edge(flat[i - 1], -1), edge(flat[i + 1], 0));
        parts.push(link && LINK.test(link) && text.trim() ? `[${styled}](${address(link)})` : styled);
      } else if (each.kind === 'link') {
        const text = this.inline(each.inside, calm);
        parts.push(LINK.test(each.url) && text.trim() ? `[${text}](${address(each.url)})` : text);
      } else if (each.kind === 'math') {
        const math = texOf(each.xml);
        if (math) parts.push(`$${math}$`);
      } else if (each.kind === 'note') {
        const at = this.footnotes.length + 1;
        this.footnotes.push('');
        const nest = this.nest;
        this.footnotes[at - 1] = `[^${at}]: ${this.flat(each.blocks, ' ')}`;
        this.nest = nest;
        parts.push(`[^${at}]`);
      } else if (each.kind === 'drawing' && pictured(each.drawing)) {
        this.pictures++;
        parts.push(parts.at(-1)?.endsWith('(그림)') ? ' (그림)' : '(그림)');
      }
    }
    return parts.join('');
  }

  private table(table: Table): string {
    const cells = table.rows.flatMap((row) => row.cells);
    // 글을 두른 네모 하나는 표가 아니라 인용으로 적는다.
    if (cells.length === 1) {
      const parts = this.blocks(cells[0].blocks);
      this.nest = [];
      return parts.length ? parts.join('\n\n').replace(/^/gm, '> ').replace(/^> $/gm, '>') : '';
    }
    if (cells.some(({ span, merge }) => span > 1 || merge)) this.merged++;
    const rows = table.rows.map((row) => row.cells.flatMap(({ span, merge, blocks }) => [merge === 'more' ? '' : this.flat(blocks, '<br>').replace(/\|/g, '\\|'), ...Array<string>(Math.max(0, span - 1)).fill('')]));
    const wide = Math.max(...rows.map((row) => row.length));
    if (!rows.some((row) => row.some(Boolean))) return '';
    const line = (row: string[]) => `| ${Array.from({ length: wide }, (_, i) => row[i] ?? '').join(' | ')} |`;
    return [line(rows[0]), `|${' --- |'.repeat(wide)}`, ...rows.slice(1).map(line)].join('\n');
  }

  /** 한 줄에 들어가야 하는 자리의 글. 칸 안의 표는 칸을 빗금으로 나눠 적는다. */
  private flat(blocks: Block[], between: string): string {
    return blocks
      .flatMap((block): string[] => {
        if (block.kind === 'table') return block.rows.map(({ cells }) => cells.filter(({ merge }) => merge !== 'more').map((cell) => this.flat(cell.blocks, ' ')).filter(Boolean).join(' / '));
        const label = block.para.list && plain([block]) ? this.number(block.para.list) : undefined;
        const text = this.inline(block.inside).trim().replace(/\s*\n\s*/g, between);
        return [`${label && text ? `${escape(label.text)} ` : ''}${text}`, ...boxesIn(block.inside).map((inner) => this.flat(inner, between))];
      })
      .filter(Boolean)
      .join(between);
  }
}

type Text = Extract<Inline, { kind: 'text' }>;
const runs = (inside: Inline[]): Text[] => inside.flatMap((each) => (each.kind === 'text' ? [each] : each.kind === 'link' ? runs(each.inside) : []));
const plain = (blocks: Block[]): string =>
  blocks
    .map((block) => (block.kind === 'para' ? runs(block.inside).map(({ text }) => text).join('') : block.rows.map(({ cells }) => cells.map((cell) => plain(cell.blocks)).join(' ')).join(' ')))
    .join(' ')
    .trim();

/** 글상자 안의 글 */
function boxesIn(inside: Inline[]): Block[][] {
  type Drawing = Extract<Inline, { kind: 'drawing' }>['drawing'];
  const open = (drawing: Drawing): Block[][] => (drawing.kind === 'group' ? drawing.items.flatMap((item) => open(item.drawing)) : drawing.kind === 'shape' && drawing.blocks ? [drawing.blocks] : []);
  return inside.flatMap((each) => (each.kind === 'drawing' ? open(each.drawing) : each.kind === 'link' ? boxesIn(each.inside) : []));
}

/** 글머리표나 밑줄로 쓴 작은 그림은 세지 않는다. */
const pictured = (drawing: Extract<Inline, { kind: 'drawing' }>['drawing']): boolean =>
  drawing.kind === 'group' ? drawing.items.some((item) => pictured(item.drawing)) : drawing.kind === 'picture' && drawing.width >= 20 && drawing.height >= 20;

/** 글꼴이나 색만 다른 글은 하나로 잇는다. */
function joined(inside: Inline[]): Inline[] {
  const made: Inline[] = [];
  const key = ({ bold, italic, strike, raise, link }: Look) => [!!bold, !!italic, !!strike, raise, link].join();
  for (const each of inside) {
    const last = made.at(-1);
    if (each.kind === 'text' && last?.kind === 'text' && key(last.look) === key(each.look)) made[made.length - 1] = { ...last, text: last.text + each.text };
    else if (each.kind !== 'bookmark' && each.kind !== 'noteNumber') made.push(each);
  }
  return made;
}

const edge = (each: Inline | undefined, at: -1 | 0): string => (each?.kind === 'text' ? (each.text.at(at) ?? '') : '');
const isWord = (letter: string | undefined) => !!letter && /[\p{L}\p{N}]/u.test(letter);
const isMark = (letter: string | undefined) => !!letter && /[\p{P}\p{S}]/u.test(letter);

/** 굵은 글이 문장 부호로 끝나고 바로 글자가 이어지면 별표가 그대로 보인다. 그런 자리는 꾸미지 않는다. */
function dressed(text: string, { bold, italic, strike, raise }: Look, before: string, after: string): string {
  const [, open, middle, close] = /^(\s*)([^]*?)(\s*)$/.exec(text)!;
  if (!middle) return text;
  if (raise) return `${open}<${raise === 'superscript' ? 'sup' : 'sub'}>${middle}</${raise === 'superscript' ? 'sup' : 'sub'}>${close}`;
  const marks = `${strike ? '~~' : ''}${bold ? '**' : ''}${italic ? '*' : ''}`;
  if (!marks || middle.includes('\n') || (!open && isWord(before) && isMark(middle[0])) || (!close && isWord(after) && isMark(middle.at(-1)))) return text;
  return `${open}${marks}${middle}${[...marks].reverse().join('')}${close}`;
}

/** 글에 든 기호가 Markdown 표시로 읽히지 않게 한다. */
const escape = (text: string): string =>
  text
    .replace(/[\\`*~$]/g, '\\$&')
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')
    .replace(/<(?=[A-Za-z/!?])/g, '\\<')
    .replace(/&(?=#?\w+;)/g, '\\&')
    .replace(/\[(?=\^|[^\]]*\][(:])/g, '\\[');

/** 문단 맨 앞에 와야 뜻이 생기는 것. 글머리표로 쓴 점은 목록으로 바꾼다. */
const opening = (text: string): string =>
  text
    .replace(/^(\**)(?:[•●▪∙‣◦]\s*|-\s+)(?=\S)/, '- $1')
    .replace(/^(#{1,6})(?=\s|$)/, '\\$1')
    .replace(/^(?=>|\+\s|=+$|-{2,}$|\|)/, '\\')
    // 2026. 12. 23. 같은 날짜는 목록이 아니다.
    .replace(/^(\d{4,9})(?=[.)]\s)/, '$1\\')
    .replace(/^(\d{1,9})([.)])(?=\s*\d{1,2}[.)])/, '$1\\$2');

const address = (url: string): string => (/[\s()<>]/.test(url) ? `<${url.replace(/[<>\s]/g, (each) => encodeURIComponent(each))}>` : url);

/** 차례로 돌려 쓰는 글자 */
const LETTERS: Record<string, string[]> = {
  ganada: [...'가나다라마바사아자차카타파하'],
  chosung: [...'ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ'],
  lowerLetter: [...'abcdefghijklmnopqrstuvwxyz'],
  upperLetter: [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'],
};
const COUNTS: Record<string, [ten: string, digits: string[]]> = { koreanCounting: ['십', [...'일이삼사오육칠팔구']], chineseCounting: ['十', [...'一二三四五六七八九']] };
function numeral({ format }: Level, n: number): string {
  const letters = LETTERS[format];
  if (letters) return letters[(n - 1) % letters.length] ?? String(n);
  const count = COUNTS[format];
  if (count && n > 0 && n < 100) return `${n >= 20 ? count[1][Math.floor(n / 10) - 1] : ''}${n >= 10 ? count[0] : ''}${count[1][(n % 10) - 1] ?? ''}`;
  switch (format) {
    case 'decimalEnclosedCircle':
      return n >= 1 && n <= 20 ? String.fromCodePoint(0x245f + n) : String(n);
    case 'lowerRoman':
    case 'upperRoman': {
      let made = '';
      let left = n;
      for (const [value, text] of [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']] as const) {
        for (; left >= value; left -= value) made += text;
      }
      return format === 'upperRoman' ? made.toUpperCase() : made;
    }
    default:
      return String(n);
  }
}
