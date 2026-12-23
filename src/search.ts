/** 띄어쓰기, 줄바꿈, 대소문자, 전각·반각 차이를 없앤 글 */
export interface Folded {
  text: string;
  /** 접은 글자마다 원래 글에서 시작하고 끝나는 자리 */
  starts: number[];
  ends: number[];
}

export interface Match {
  page: number;
  /** 페이지 글에서의 범위 */
  from: number;
  to: number;
  /** 찾는 조문의 제목인가 */
  heading: boolean;
}

/** 자모로 풀어 쓴 한글(맥에서 만든 PDF 등)은 한 글자로 모아서 본다. */
const CHARACTER = /[\u1100-\u1112][\u1161-\u1175][\u11a8-\u11c2]?|[^\s\u200b\ufeff]/gu;

export function fold(text: string): Folded {
  let folded = '';
  const starts: number[] = [];
  const ends: number[] = [];
  for (const { 0: character, index } of text.matchAll(CHARACTER)) {
    const plain = character.normalize('NFKC').toLowerCase().replace(/\s/g, '');
    for (let i = 0; i < plain.length; i++) {
      starts.push(index);
      ends.push(index + character.length);
    }
    folded += plain;
  }
  return { text: folded, starts, ends };
}

const ARTICLE = /^제?(\d+)조(?:의(\d+))?$/;

/** 색인에서 페이지를 추릴 때 쓰는 글. 조문이면 제목에 나오는 꼴도 함께 준다. */
export function indexTerms(query: string): { wanted: string; first: string } {
  const wanted = fold(query).text;
  const article = ARTICLE.exec(wanted);
  if (!article) return { wanted, first: '' };
  const name = `${article[1]}조${article[2] ? `의${article[2]}` : ''}`;
  return { wanted: name, first: `제${name}(` };
}

export function find(pages: readonly (Folded & { source: string })[], query: string): Match[] {
  const wanted = fold(query).text;
  if (!wanted) return [];
  const article = ARTICLE.exec(wanted);
  // "15조" 로 115조나 제15조의2 까지 찾지 않는다.
  const pattern = article
    ? new RegExp(`(?<!\\d)제?${article[1]}조${article[2] ? `의${article[2]}(?!\\d)` : '(?!의\\d)'}`, 'g')
    : new RegExp(wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');

  const matches = pages.flatMap(({ text, starts, ends, source }, page) =>
    Array.from(text.matchAll(pattern), ({ 0: found, index }): Match => {
      const from = starts[index];
      const to = ends[index + found.length - 1];
      return { page, from, to, heading: !!article && isArticleTitle(source, from, to) };
    }),
  );
  return article ? [...matches.filter((m) => m.heading), ...matches.filter((m) => !m.heading)] : matches;
}

/** 문단 첫머리에 있고 바로 뒤에 괄호로 묶은 제목이 오거나 문단이 끝나면 조문 제목으로 본다. */
function isArticleTitle(source: string, from: number, to: number): boolean {
  const line = source.lastIndexOf('\n', from - 1) + 1;
  return !source.slice(line, from).trim() && /^\s*(?:[(（【\[]|\n|$)/.test(source.slice(to));
}

/** 찾은 곳의 앞뒤 글 */
export function snippet(source: string, { from, to }: Match): [string, string, string] {
  const clean = (text: string) => text.replace(/\s+/g, ' ');
  const start = Math.max(0, from - 24);
  const end = Math.min(source.length, to + 48);
  return [
    (start ? '…' : '') + clean(source.slice(start, from)).trimStart(),
    clean(source.slice(from, to)),
    clean(source.slice(to, end)).trimEnd() + (end < source.length ? '…' : ''),
  ];
}
