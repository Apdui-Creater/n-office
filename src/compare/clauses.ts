import { heading, LEADER } from '../outline.ts';

/** 글의 한 토막이 원본의 어디에 있는가 */
export interface Piece {
  /** 단위의 글에서 이 토막이 시작하는 자리 */
  at: number;
  length: number;
  page: number;
  /** 그 쪽의 글에서 시작하는 자리 */
  from: number;
}

/** 견주는 단위. 조문이 있는 문서는 조, 없는 문서는 문단이다. */
export interface Clause {
  /** 본문 밖이면 '부칙 <2024. 1. 1.>', '별표 1' 처럼 들어 있는 곳. 본문은 빈 글 */
  section: string;
  /** '제3조의2'. 번호가 없는 단위는 빈 글 */
  number: string;
  /** '목적'. 없으면 빈 글 */
  name: string;
  text: string;
  pieces: Piece[];
}

interface Line {
  text: string;
  page: number;
  from: number;
}

/** 쪽 번호만 있는 줄: 3, - 3 -, 3 / 20, 3쪽 */
const PAGE_NUMBER = /^[-–—\s]*\d+\s*(?:쪽|페이지)?\s*(?:\/\s*\d+\s*(?:쪽|페이지)?)?[-–—\s]*$/;
/** 머리말과 꼬리말을 찾을 때 쪽마다 위아래에서 볼 줄 수 */
const EDGE = 2;

/** 쪽마다 되풀이되는 머리말, 꼬리말, 쪽 번호를 뺀 줄 */
function linesOf(pages: readonly string[]): Line[] {
  const split = pages.map((source, page) => {
    const lines: Line[] = [];
    let from = 0;
    for (const raw of source.split('\n')) {
      const text = raw.trimEnd();
      if (text.trim()) lines.push({ text, page, from });
      from += raw.length + 1;
    }
    return lines;
  });
  const shape = (line: Line) => line.text.replace(/\s+/g, '').replace(/\d+/g, '#');
  const edges = (lines: Line[]) => new Set(lines.length > EDGE * 2 ? [...lines.slice(0, EDGE), ...lines.slice(-EDGE)] : lines);
  const seen = new Map<string, number>();
  for (const lines of split) for (const text of new Set([...edges(lines)].map(shape))) seen.set(text, (seen.get(text) ?? 0) + 1);
  const often = Math.max(3, pages.length * 0.4);
  return split.flatMap((lines) => {
    const edge = edges(lines);
    return lines.filter((line) => !edge.has(line) || (!PAGE_NUMBER.test(line.text) && seen.get(shape(line))! < often));
  });
}

interface Mark {
  /** 몇 번째 줄인가 */
  line: number;
  title: string;
  rank: string;
}

/** 차례에 적힌 제목은 바로 뒤에 내용이 없고 같은 제목이 뒤에 다시 나온다. */
function withoutContents(marks: Mark[], lines: Line[]): Mark[] {
  // 부칙은 번호가 없으므로 뒤에 붙은 숫자는 차례의 쪽 번호다.
  const name = ({ title }: Mark) => title.replace(/^(부\s*칙)\s*\d+$/, '$1');
  const last = new Map(marks.map((mark, i) => [name(mark), i]));
  return marks.filter((mark, i) => {
    if (last.get(name(mark)) === i) return true;
    const text = lines.slice(mark.line, marks[i + 1]?.line).map((line) => line.text.replace(/\s+/g, ' ').trim()).join('');
    return /[^\d\s.·…]/.test(text.slice(mark.title.length));
  });
}

const order = (title: string): number => {
  const [, number, branch] = /제\s*(\d+)\s*조(?:\s*의\s*(\d+))?/.exec(title)!;
  return Number(number) * 1000 + Number(branch ?? 0);
};

/** 줄바꿈 때문에 줄 앞에 온 인용("제5조(보고)")은 차례가 맞지 않는다. 번호가 커지는 가장 긴 줄기만 조로 본다. */
function ascending(marks: Mark[]): Mark[] {
  const best = marks.map(() => 1);
  const before = marks.map(() => -1);
  let end = -1;
  marks.forEach((mark, i) => {
    for (let j = 0; j < i; j++) {
      if (order(marks[j].title) < order(mark.title) && best[j] + 1 > best[i]) [best[i], before[i]] = [best[j] + 1, j];
    }
    if (end < 0 || best[i] > best[end]) end = i;
  });
  const kept: Mark[] = [];
  for (; end >= 0; end = before[end]) kept.unshift(marks[end]);
  return kept;
}

function join(lines: Line[]): { text: string; pieces: Piece[] } {
  const pieces: Piece[] = [];
  let text = '';
  for (const line of lines) {
    if (text) text += '\n';
    pieces.push({ at: text.length, length: line.text.length, page: line.page, from: line.from });
    text += line.text;
  }
  return { text, pieces };
}

/** 문서를 조문으로 나눈다. 조문이 없으면 undefined */
export function splitClauses(pages: readonly string[]): Clause[] | undefined {
  const lines = linesOf(pages);
  const all: Mark[] = [];
  lines.forEach(({ text }, line) => {
    if (LEADER.test(text)) return;
    // 긴 제목은 괄호가 닫히기 전에 줄이 바뀐다.
    const open = /^\s*제\s*\d+\s*조[^(（]*[(（][^)）]*$/.test(text);
    const found = heading(open ? text + (lines[line + 1]?.text ?? '') : text);
    if (found) all.push({ line, ...found });
  });
  const marks: Mark[] = [];
  let run: Mark[] = [];
  const close = () => {
    marks.push(...ascending(run));
    run = [];
  };
  // 편·장·절은 조의 번호를 다시 시작하게 하지 않는다.
  const chapters: Mark[] = [];
  for (const mark of withoutContents(all, lines)) {
    if (mark.rank === '조') run.push(mark);
    else if (mark.rank) chapters.push(mark);
    else {
      close();
      marks.push(mark);
    }
  }
  close();
  if (!marks.some((mark) => mark.rank === '조')) return undefined;
  marks.push(...chapters);
  marks.sort((a, b) => a.line - b.line);

  const clauses: Clause[] = [];
  const add = (section: string, number: string, name: string, from: number, to: number) => {
    const made = join(lines.slice(from, to).filter((line) => !LEADER.test(line.text)));
    if (made.text) clauses.push({ section, number, name, ...made });
  };
  add('', '', '', 0, marks[0].line);
  let section = '';
  marks.forEach((mark, i) => {
    const to = marks[i + 1]?.line ?? lines.length;
    if (!mark.rank) section = mark.title;
    const [, number, name] = mark.rank ? /^(제\s*\d+\s*(?:편|장|절|관|조)(?:\s*의\s*\d+)?)\s*(.*)$/.exec(mark.title)! : ['', '', ''];
    add(section, number.replace(/\s+/g, ''), name.replace(/^[(（【]|[)）】]$/g, '').trim(), mark.line, to);
  });
  return clauses;
}

/** 글머리 기호나 번호로 시작하는 줄은 새 문단이다. */
const BULLET = /^\s*(?:[-–•·∙◦○●□■▪▶※*]|\(?(?:\d{1,2}|[가-하]|[①-⑳])[.)]|[①-⑳]|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ])/;

/** 문서를 문단으로 나눈다. PDF 는 줄마다 나뉘어 있어, 줄 끝까지 찬 줄은 다음 줄과 잇는다. */
export function splitParagraphs(pages: readonly string[]): Clause[] {
  const lines = linesOf(pages);
  const lengths = lines.map(({ text }) => text.length).sort((a, b) => a - b);
  const full = (lengths[Math.floor(lengths.length * 0.9)] ?? 0) * 0.75;
  const groups: Line[][] = [];
  for (const line of lines) {
    const last = groups.at(-1);
    const before = last?.at(-1)!;
    if (last && before.text.length >= full && !/[.?!:;。]\s*$/.test(before.text) && !BULLET.test(line.text)) last.push(line);
    else groups.push([line]);
  }
  return groups.map((group) => ({ section: '', number: '', name: '', ...join(group) }));
}
