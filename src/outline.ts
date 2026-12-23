export interface Heading {
  title: string;
  /** 0이 가장 위 */
  level: number;
  /** 0부터 */
  page: number;
}

const RANKS = ['편', '장', '절', '관', '조'];
const LAW = /^제\s*\d+\s*(편|장|절|관|조)(?:\s*의\s*\d+)?(?=[\s(（【]|$)/;
const ANNEX = /^(?:부\s*칙(?=[\s<(（]|$)|[[<【]?\s*(?:별표|별지|붙임)(?:\s*제?\s*\d+(?:\s*의\s*\d+)?(?:\s*호)?(?:\s*의?\s*서식)?)?\s*[\]>】]?)/;
/** "별표 5에 따른", "부칙 제2조에도" 처럼 본문에서 가리킨 것은 제목이 아니다. */
const CITED = /^(?:에|의|을|를|은|는|이|가|와|과|로|으로|및|부터|까지|[,·]|\s*제\s*\d+\s*조)/;
/** 제목이 아니라 글로 끝나는 줄 */
const SENTENCE = /다\.?(?:\s*<[^>]*>?)?\s*$/;
const NUMBERED = /^(?:([ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ])\s*\.?|([IVX]{1,4}|\d{1,2})\s*\.)\s*\S/;
/** 차례 페이지의 점선 */
export const LEADER = /\.{3,}|…|·{3,}/;
const MAX_TITLE = 60;
const ANNEX_LEVEL = -1;

/** 목차가 없는 문서에서 편·장·절·조를, 그것도 없으면 번호 제목을 찾는다. */
export function detectOutline(pages: readonly string[]): Heading[] {
  const laws: Heading[] = [];
  const numbered: Heading[] = [];
  pages.forEach((text, page) => {
    for (const raw of text.split('\n')) {
      const line = raw.replace(/\s+/g, ' ').trim();
      if (!line || LEADER.test(line)) continue;
      const law = heading(line);
      if (law) {
        laws.push({ title: law.title, level: law.rank ? RANKS.indexOf(law.rank) : ANNEX_LEVEL, page });
      } else if (!LAW.test(line)) {
        const number = NUMBERED.exec(line);
        if (number && line.length <= MAX_TITLE && !/[.,;다]$/.test(line)) {
          numbered.push({ title: line, level: number[1] || /^[IVX]/.test(line) ? 0 : 1, page });
        }
      }
    }
  });
  const ranks = laws.filter((h) => h.level !== ANNEX_LEVEL).map((h) => h.level);
  if (!ranks.length) return packLevels(numbered);
  // 부칙과 별표는 그 문서의 가장 큰 단위와 같은 단계에 두되, 조보다는 위에 둔다.
  const top = Math.min(RANKS.length - 2, ...ranks);
  return packLevels(laws.map((h) => ({ ...h, level: Math.max(h.level, top) })));
}

/** 편·장·절·관·조와 부칙·별표의 제목. 부칙과 별표는 rank 가 빈 글이다. */
export function heading(raw: string): { title: string; rank: string } | undefined {
  const line = raw.replace(/\s+/g, ' ').trim();
  const law = LAW.exec(line);
  if (law) {
    const title = lawTitle(line, law[1], law[0].length);
    return title ? { title, rank: law[1] } : undefined;
  }
  const annex = ANNEX.exec(line);
  if (!annex || line.length > MAX_TITLE || SENTENCE.test(line) || CITED.test(line.slice(annex[0].length))) return undefined;
  return { title: line, rank: '' };
}

/** "제15조(신규상장)에 따라…" 처럼 인용으로 시작하는 문단은 제목이 아니다. */
function lawTitle(line: string, rank: string, length: number): string | undefined {
  if (rank !== '조') return line.length <= MAX_TITLE && !SENTENCE.test(line) ? line : undefined;
  const rest = line.slice(length).trimStart();
  const name = /^[(（【][^)）】]*[)）】]/.exec(rest)?.[0];
  if (name) return /^(?:에|의|을|를|은|는|와|과|및|부터|까지|제)/.test(rest.slice(name.length)) ? undefined : line.slice(0, length) + name;
  return /^삭\s*제/.test(rest) || !rest ? line.slice(0, MAX_TITLE) : undefined;
}

/** 쓰지 않은 단계를 없애 들여쓰기가 건너뛰지 않게 한다. */
function packLevels(headings: Heading[]): Heading[] {
  const used = [...new Set(headings.map((h) => h.level))].sort((a, b) => a - b);
  return headings.map((h) => ({ ...h, level: used.indexOf(h.level) }));
}
