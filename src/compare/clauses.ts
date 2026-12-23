import { heading, LEADER } from '../outline.ts';

/** 글의 한 토막이 원본의 어디에 있는가 */
export interface Piece {
  /** 단위의 글에서 이 토막이 시작하는 자리 */
  at: number;
  length: number;
  page: number;
  /** 그 페이지의 글에서 시작하는 자리 */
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

/** 페이지 번호만 있는 줄: 3, - 3 -, 3 / 20, 3쪽, 3페이지 */
const PAGE_NUMBER = /^[-–—\s]*\d+\s*(?:쪽|페이지)?\s*(?:\/\s*\d+\s*(?:쪽|페이지)?)?[-–—\s]*$/;
/** 머리말과 꼬리말을 찾을 때 페이지마다 위아래에서 볼 줄 수 */
const EDGE = 2;

interface Lines {
  body: Line[];
  /** 페이지마다 되풀이되는 머리말과 꼬리말. 같은 것은 한 번만 담는다. */
  edges: Line[];
}

/** 페이지를 따라 하나씩 커지는 숫자는 페이지 번호다. 숫자를 페이지와의 차이로 바꿔 적으면 모든 페이지에서 같아진다. */
function shapesOf({ text, page }: Line): string[] {
  const tight = text.replace(/\s+/g, '');
  const offset = (number: string) => `{${Number(number) - page}}`;
  return [tight, tight.replace(/\d+/, offset), tight.replace(/\d+(?=\D*$)/, offset)];
}

/** 페이지 번호를 빼고, 되풀이되는 머리말과 꼬리말을 본문에서 떼어 낸다. 금액처럼 숫자만 있는 줄은 그대로 둔다. */
function linesOf(pages: readonly string[]): Lines {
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
  const edgesOf = (lines: Line[]) => new Set(lines.length > EDGE * 2 ? [...lines.slice(0, EDGE), ...lines.slice(-EDGE)] : lines);
  const seen = new Map<string, number>();
  for (const lines of split) for (const shape of new Set([...edgesOf(lines)].flatMap(shapesOf))) seen.set(shape, (seen.get(shape) ?? 0) + 1);
  const often = Math.max(3, pages.length * 0.4);
  const edges = new Map<string, Line>();
  const body = split.flatMap((lines) => {
    const edge = edgesOf(lines);
    return lines.filter((line) => {
      if (!edge.has(line)) return true;
      const number = PAGE_NUMBER.test(line.text);
      const shapes = shapesOf(line);
      // 숫자만 있는 줄은 페이지를 따라 커질 때만 페이지 번호로 본다.
      const [, ...moving] = shapes;
      const repeated = (number ? moving : shapes).find((shape) => seen.get(shape)! >= (number && shape.includes('{1}') ? Math.min(2, often) : often));
      if (repeated === undefined) return true;
      if (!number && !edges.has(repeated)) edges.set(repeated, line);
      return false;
    });
  });
  return { body, edges: [...edges.values()] };
}

const edgeClause = (edges: Line[]): Clause[] => (edges.length ? [{ section: '', number: '', name: '머리말과 꼬리말', ...join(edges) }] : []);

interface Mark {
  /** 몇 번째 줄인가 */
  line: number;
  title: string;
  rank: string;
}

/** 차례에 적힌 제목은 바로 뒤에 내용이 없고 같은 제목이 뒤에 다시 나온다. */
function withoutContents(marks: Mark[], lines: Line[]): Mark[] {
  // 부칙은 번호가 없으므로 뒤에 붙은 숫자는 차례의 페이지 번호다.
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
  const { body: lines, edges } = linesOf(pages);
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

  const clauses = edgeClause(edges);
  const add = (section: string, number: string, name: string, from: number, to: number) => {
    const made = join(lines.slice(from, to));
    if (made.text) clauses.push({ section, number, name, ...made });
  };
  add('', '', '', 0, marks[0].line);
  let section = '';
  marks.forEach((mark, i) => {
    const to = marks[i + 1]?.line ?? lines.length;
    if (!mark.rank) section = mark.title;
    const [, number, name] = mark.rank ? /^(제\s*\d+\s*(?:편|장|절|관|조)(?:\s*의\s*\d+)?)\s*(.*)$/.exec(mark.title)! : ['', '', ''];
    // "제2조 삭제"의 "삭제"는 제목이 아니다.
    add(section, number.replace(/\s+/g, ''), /^삭\s*제/.test(name) ? '' : name.replace(/^[(（【]|[)）】]$/g, '').trim(), mark.line, to);
  });
  return clauses;
}

/** 글머리 기호나 번호로 시작하는 줄은 새 문단이다. */
const BULLET = /^\s*(?:[-–•·∙◦○●□■▪▶※*]|\(?(?:\d{1,2}|[가-하]|[①-⑳])[.)]|[①-⑳]|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ])/;

/** 문서를 문단으로 나눈다. PDF 는 줄마다 나뉘어 있어, 줄 끝까지 찬 줄은 다음 줄과 잇는다. */
export function splitParagraphs(pages: readonly string[]): Clause[] {
  const { body: lines, edges } = linesOf(pages);
  const lengths = lines.map(({ text }) => text.length).sort((a, b) => a - b);
  const full = Math.max(20, (lengths[Math.floor(lengths.length * 0.9)] ?? 0) * 0.75);
  const groups: Line[][] = [];
  for (const line of lines) {
    const last = groups.at(-1);
    const before = last?.at(-1)!;
    if (last && before.text.length >= full && !/[.?!:;。]\s*$/.test(before.text) && !BULLET.test(line.text)) last.push(line);
    else groups.push([line]);
  }
  return [...edgeClause(edges), ...groups.map((group) => ({ section: '', number: '', name: '', ...join(group) }))];
}
