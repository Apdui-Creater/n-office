import { cut } from './letters.ts';
import { fold } from './search.ts';

/** 한 페이지의 노트 */
export interface Note {
  text: string;
  /** 연결된 페이지(0부터). 아직 연결하지 못했으면 null */
  page: number | null;
  /** 노트를 쓴 페이지의 글을 줄여 나타낸 값. 문서가 바뀌었을 때 같은 페이지를 찾는다. 글이 없는 페이지는 빈 값. */
  key: string;
  /** 노트를 쓴 페이지의 글 앞부분 */
  excerpt: string;
  /** 문서가 바뀌어 다시 연결했거나 해야 할 때, 바뀌기 전의 페이지 */
  from?: number;
  /** 연결할 만한 페이지. 사용자가 고른다. */
  candidates?: number[];
}

/** 노트와 견주어 볼 페이지 */
export interface PageMark {
  key: string;
  excerpt: string;
}

const EXCERPT = 200;
const SIMILAR = 0.5;
const MAX_CANDIDATES = 5;

export function markOf(text: string): PageMark {
  const { text: folded } = fold(text);
  return { key: folded && `${folded.length}-${hash(folded)}`, excerpt: cut(text.replace(/\s+/g, ' ').trim(), 0, EXCERPT) };
}

/** 같은 글인지만 가리면 되므로 짧은 값이면 충분하다(cyrb53). */
function hash(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** 글자 두 개씩 묶어 겹치는 비율. 0이면 전혀 다르고 1이면 같다. */
function similarity(a: string, b: string): number {
  const pairs = (text: string) => {
    const { text: folded } = fold(text);
    return new Set(Array.from({ length: Math.max(0, folded.length - 1) }, (_, i) => folded.slice(i, i + 2)));
  };
  const [left, right] = [pairs(a), pairs(b)];
  if (!left.size || !right.size) return 0;
  return (2 * [...left].filter((pair) => right.has(pair)).length) / (left.size + right.size);
}

/** 바뀐 문서에 노트를 다시 연결한다. 글이 같은 페이지가 하나뿐일 때만 스스로 연결하고, 나머지는 후보만 고른다. */
export function relink(notes: readonly Note[], pages: readonly PageMark[]): Note[] {
  const linked = notes.map((note): Note => {
    const { text, key, excerpt } = note;
    const from = note.page ?? note.from;
    const same = key ? pages.flatMap((page, i) => (page.key === key ? [i] : [])) : [];
    if (same.length === 1) return { text, key, excerpt, page: same[0], from: same[0] === from ? undefined : from };
    const candidates = same.length
      ? same
      : pages
          .map((page, i) => ({ i, score: similarity(excerpt, page.excerpt) }))
          .filter(({ score }) => score >= SIMILAR)
          .sort((a, b) => b.score - a.score)
          .slice(0, MAX_CANDIDATES)
          .map(({ i }) => i);
    return { text, key, excerpt, page: null, from, candidates };
  });
  // 글이 같던 두 페이지가 하나로 줄었으면 어느 노트가 맞는지 알 수 없다.
  return linked.map((note) =>
    note.page !== null && linked.some((other) => other !== note && other.page === note.page)
      ? { ...note, page: null, from: note.from ?? note.page, candidates: [note.page] }
      : note,
  );
}

/** 들어온 노트를 합친다. 같은 페이지에 다른 노트가 있으면 뒤에 붙인다. */
export function merge(notes: readonly Note[], added: readonly Note[]): Note[] {
  const merged = notes.map((note) => ({ ...note }));
  for (const note of added) {
    const here = note.page === null ? undefined : merged.find(({ page }) => page === note.page);
    if (!here) merged.push({ ...note });
    else if (!here.text.includes(note.text)) here.text = `${here.text}\n\n${note.text}`;
  }
  return merged;
}

export interface NoteFile {
  document: { name: string; hash: string };
  notes: Note[];
}

const FORMAT = 'n-office-notes';

export const toFile = ({ document, notes }: NoteFile): string =>
  JSON.stringify({ format: FORMAT, version: 1, document, notes }, null, 2);

/** 내보낸 노트 파일을 읽는다. 우리가 만든 파일이 아니면 undefined. */
export function fromFile(text: string): NoteFile | undefined {
  try {
    const { format, version, document, notes } = JSON.parse(text);
    if (format !== FORMAT || version !== 1) return undefined;
    return {
      document: { name: String(document.name), hash: String(document.hash) },
      notes: notes.map((note: Note) => ({
        text: String(note.text),
        page: isPage(note.page) ? note.page : null,
        key: String(note.key),
        excerpt: String(note.excerpt),
        from: isPage(note.from) ? note.from : undefined,
      })),
    };
  } catch {
    return undefined;
  }
}

const isPage = (page: unknown): page is number => Number.isInteger(page) && (page as number) >= 0;

const byPage = (a: Note, b: Note) => (a.page ?? Infinity) - (b.page ?? Infinity);

export const toText = (notes: readonly Note[]): string =>
  [...notes]
    .sort(byPage)
    .map(({ page, text }) => `[${page === null ? '연결 안 됨' : `${page + 1}페이지`}]\n${text}`)
    .join('\n\n')
    .replace(/\n/g, '\r\n');
