import { fold } from './search.ts';

/** 원문에서 그대로 고른 문장 */
export interface Sentence {
  text: string;
  /** 0부터 */
  page: number;
  /** 페이지 글에서의 범위 */
  from: number;
  to: number;
  /** 들어 있는 조문. "제15조(신규상장)" */
  article?: string;
  /** 같은 조문의 "다만" 예외 */
  exception?: string;
}

export interface Summary {
  /** 문서 차례대로 */
  sentences: Sentence[];
  keywords: string[];
  /** 페이지마다 대표 문장. 고를 문장이 없는 페이지는 undefined */
  pages: (Sentence | undefined)[];
}

/** 고를 문장 수 */
export const LENGTHS = { short: 3, normal: 6, long: 12 } as const;
export type Length = keyof typeof LENGTHS;

const MAX_KEYWORDS = 12;
const MIN_LENGTH = 15;
const MAX_LENGTH = 220;
const LEADER = /\.{3,}|…{2,}|·{3,}|\s\d{1,3}$/;
const ARTICLE = /^제\s*\d+\s*조(?:\s*의\s*\d+)?\s*(?:[(（【][^)）】]*[)）】])?/;
const CHAPTER = /^(?:제\s*\d+\s*[편장절관]|부\s*칙|\[?별[표지])/;
const ANNEX = /^(?:부\s*칙|\[?별[표지])/;
const EXCEPTION = /^(?:다만|단)[,\s]/;
/** 문장을 끝내는 말. 표의 낱말이나 제목과 가른다. */
const ENDING = /(?:[다요까음함됨임것])[.!?。]?["”'’)）]*$/;
const SENTENCE_END = /[.!?。]["”'’)）]*(?=\s|$)/g;
/** 약속이나 결론을 담은 문장에 자주 나오는 말 */
const CUES = /목적|결론|요약|따라서|그러므로|핵심|중요|하여야\s?한다|해야\s?한다|할 수 없다|예정이|전망|계획|결정/;

/** 낱말. "제1항제2호"처럼 숫자에 붙은 말은 뺀다. */
const WORD = /(?<![\d가-힣])[가-힣]{2,}|[A-Za-z][A-Za-z0-9&-]+/g;
const PARTICLE =
  /(?:으로부터|에서는|으로서|으로써|에게서|까지는|에서의|으로의|이라는|이라고|에서|에게|으로|부터|까지|보다|처럼|마다|이나|이며|이고|하고|에는|에도|와의|과의|로서|로써|라는|은|는|이|가|을|를|의|에|와|과|도|로|만|및)$/;
/** 규정과 보고서라면 어디에나 나오는 말 */
const COMMON = new Set(
  '규정 세칙 사항 내용 시행일 부칙 부칙내용 개정규정 필요 하나 사유 최근 이후 이전 이상일 기준 조항 본문 단서 관련 사실 정함 별표 별지 서식'.split(' '),
);
const VERB =
  /(?:하[는여고며지면]?|한다|하여야|하였다|합니다|했습니다|했다|된다|되는|되어|되고|되며|됩니다|있는|있다|있습니다|없는|없다|않는|않은|따른|따라|위한|위하여|대한|대하여|관한|관하여|통한|통해|인한|의한|의하여|같은|경우|다음|또는|그리고|그러나|다만|이하|이상|이내|각호|해당|해당하|기타|모든|어느|아니|아니한|말한다|한하|한다|하는|이를|그밖|밖에|각각|또한|으로|제출하|정하|바에|때에|때에는|내지|전항|동일|있음|없음|주요|관련|대해|위해|이번|지난|현재|통하|미만|초과|외의|경우에|따라서|본다|것으로|것은|니다|.할|.될|호의|함은|이라|같다|다른|밖의|부분|필요한|정한|이란|등을|등의|등이|계산한|청구할|나뉘어|되는지|이어져야|것이|것을)$/;

/** 낱말에서 조사를 떼고, 어느 문서에나 나오는 말은 뺀다. */
function wordsOf(text: string): string[] {
  return (text.match(WORD) ?? []).flatMap((raw) => {
    if (/^[A-Za-z]/.test(raw)) return raw.length > 2 ? [raw] : [];
    const word = raw.length > 2 ? raw.replace(PARTICLE, '') : raw;
    return word.length < 2 || COMMON.has(word) || VERB.test(raw) || VERB.test(word) ? [] : [word];
  });
}

interface Candidate extends Sentence {
  /** 부칙이나 별지 서식에 있다. */
  annex: boolean;
  words: Set<string>;
  score: number;
}

interface Line {
  text: string;
  from: number;
  to: number;
}

/** 여러 페이지에 되풀이되는 줄은 머리말이나 꼬리말이다. 페이지 번호가 달라도 같은 줄로 본다. */
function repeatedLines(pages: readonly string[]): Set<string> {
  const seen = new Map<string, number>();
  for (const page of pages) {
    for (const line of new Set(page.split('\n').map(shape))) seen.set(line, (seen.get(line) ?? 0) + 1);
  }
  const limit = Math.max(3, pages.length * 0.1);
  return new Set([...seen].filter(([, count]) => count >= limit).map(([line]) => line));
}

const shape = (line: string) => fold(line).text.replace(/\d+/g, '#');

/** 새 문단을 여는 기호나 번호 */
const STARTS = /^\s*(?:[①-⑳○●■□◦•▶※-]|제\s*\d+\s*[편장절관조]|\(?\d{1,2}[.)]|[가-하][.)])/;

/** 줄마다 끊긴 PDF 의 문단을 잇는다. 문장이 끝나지 않고 줄이 꽉 찼으면 다음 줄로 이어진다고 본다. */
function paragraphs(page: string, skip: ReadonlySet<string>): Line[] {
  const lines: Line[] = [];
  let at = 0;
  for (const text of page.split('\n')) {
    if (text.trim() && !skip.has(shape(text))) lines.push({ text, from: at, to: at + text.length });
    at += text.length + 1;
  }
  const full = Math.max(0, ...lines.map(({ text }) => text.length)) * 0.7;
  const joined: Line[] = [];
  for (const line of lines) {
    const last = joined.at(-1);
    const previous = last && page.slice(page.lastIndexOf('\n', last.to - 1) + 1, last.to);
    const goesOn = last && previous!.length >= full && !/[.!?。:]["”'’)）]*\s*$/.test(previous!) && !STARTS.test(line.text);
    if (goesOn) last.to = line.to;
    else joined.push({ ...line });
  }
  return joined.map(({ from, to }) => ({ from, to, text: page.slice(from, to) }));
}

/** 문단을 문장으로 나눈다. "1.5배"나 "2026. 12. 22."에서는 끊지 않는다. */
function sentencesIn({ text, from }: Line): Line[] {
  const cuts: number[] = [];
  for (const { index, 0: mark } of text.matchAll(SENTENCE_END)) {
    // 괄호나 따옴표 안에서 끊으면 앞뒤 문장이 모두 깨진다.
    if (openBrackets(text.slice(cuts.at(-1) ?? 0, index)) > 0) continue;
    if (/[\d.]$/.test(text.slice(0, index)) || /(?:^|\s)[가-하A-Za-z]$/.test(text.slice(0, index))) continue;
    cuts.push(index + mark.length);
  }
  cuts.push(text.length);
  let start = 0;
  return cuts.flatMap((end) => {
    const raw = text.slice(start, end);
    const lead = raw.length - raw.trimStart().length;
    const line = { text: raw.trim(), from: from + start + lead, to: from + end - (raw.length - raw.trimEnd().length) };
    start = end;
    return line.text ? [line] : [];
  });
}

const openBrackets = (text: string) => (text.match(/[(（“「『[]/g)?.length ?? 0) - (text.match(/[)）”」』\]]/g)?.length ?? 0);

const clean = (text: string) => text.replace(/\s+/g, ' ').trim();
const BULLET = /^(?:[①-⑳○●■□◦•▶※-]|\(?\d{1,2}[.)]|[가-하][.)])\s*/;

function candidatesOf(pages: readonly string[]): Candidate[] {
  const skip = repeatedLines(pages);
  const found: Candidate[] = [];
  let article: string | undefined;
  let annex = false;
  let cut = false;
  pages.forEach((source, page) => {
    const lines = paragraphs(source, skip);
    // 차례 페이지는 대부분의 줄이 점선이나 페이지 번호로 끝난다.
    if (lines.filter(({ text }) => LEADER.test(text)).length > lines.length / 2) return;
    // 앞 페이지에서 문장이 끝나지 않았으면 이 페이지의 첫 문장은 뒷부분뿐이다.
    let tail = cut && !STARTS.test(lines[0]?.text ?? '');
    if (lines.length) cut = !/[.!?。]["”'’)）]*\s*$/.test(lines.at(-1)!.text);
    for (const line of lines) {
      const heading = ARTICLE.exec(line.text.trimStart());
      if (heading) article = clean(heading[0]);
      else if (CHAPTER.test(line.text.trimStart())) {
        article = undefined;
        annex = ANNEX.test(line.text.trimStart());
      }
      for (const { text, from, to } of sentencesIn(line)) {
        if (tail) {
          tail = false;
          continue;
        }
        const title = ARTICLE.exec(text)?.[0].length ?? 0;
        const body = clean(text.slice(title)).replace(BULLET, '');
        if (EXCEPTION.test(body)) {
          const before = found.at(-1);
          if (article && before?.article === article) before.exception ??= body;
          continue;
        }
        if (body.length < MIN_LENGTH || body.length > MAX_LENGTH || !ENDING.test(body) || openBrackets(body)) continue;
        const begins = to - text.slice(title).trimStart().length;
        found.push({ text: body, page, from: title ? begins : from, to, article, annex, words: new Set(wordsOf(body)), score: 0 });
      }
    }
  });
  return found;
}

/** 문장이 없는 발표 자료에서는 낱말이 넉넉한 줄을 대신 쓴다. */
function linesOf(pages: readonly string[]): Candidate[] {
  const skip = repeatedLines(pages);
  return pages.flatMap((source, page) =>
    paragraphs(source, skip).flatMap(({ text, from, to }) => {
      const body = clean(text).replace(BULLET, '');
      const words = new Set(wordsOf(body));
      const usable = body.length >= 8 && body.length <= MAX_LENGTH && words.size >= 2 && !LEADER.test(body);
      return usable ? [{ text: body, page, from, to, annex: false, words, score: 0 }] : [];
    }),
  );
}

function overlap(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let same = 0;
  for (const word of a) if (b.has(word)) same++;
  return same / Math.min(a.size, b.size);
}

/** 문서 안의 문장과 낱말만 고른다. 새 문장은 만들지 않는다. */
export function summarize(pages: readonly string[], length: Length): Summary {
  const sentences = candidatesOf(pages);
  const candidates = sentences.length >= LENGTHS.short ? sentences : linesOf(pages);

  const counts = new Map<string, number>();
  const spread = new Map<string, Set<number>>();
  for (const { words, page } of candidates) {
    for (const word of words) {
      counts.set(word, (counts.get(word) ?? 0) + 1);
      spread.set(word, (spread.get(word) ?? new Set()).add(page));
    }
  }
  // 거의 모든 문장에 나오는 말은 그 문서에서 뜻을 가르지 못한다.
  const weight = (word: string) => {
    const count = counts.get(word) ?? 0;
    return count < 2 ? 0 : Math.log(1 + count) * Math.log(1 + candidates.length / count);
  };

  const titles = titleWords(pages);
  for (const candidate of candidates) {
    const { words, text, page, annex } = candidate;
    let sum = 0;
    for (const word of words) sum += weight(word) * (titles.has(word) ? 1.5 : 1);
    candidate.score = sum / (words.size + 4) ** 0.7;
    if (CUES.test(text)) candidate.score *= 1.15;
    // 긴 문장은 요점으로 읽기 어렵고, "다음 각 호"로 끝나면 정작 내용이 빠진다.
    if (text.length > 110) candidate.score *= 110 / text.length;
    if (/다음 각|다음과 같/.test(text)) candidate.score *= 0.5;
    if (/\(목적\)/.test(candidate.article ?? '') && !annex) candidate.score *= 2;
    if (annex || /개정규정|적용례|경과조치|종전의?\s/.test(text)) candidate.score *= 0.3;
    // 표지나 법령의 개정 이력처럼 문장이 드문 첫 페이지는 낮춘다.
    if (page === 0 && pages.length > 3 && candidates.filter((c) => c.page === 0).length < 3) candidate.score *= 0.5;
    if (words.size < 3) candidate.score *= 0.6;
    // 앞 문장을 가리키는 말로 시작하면 따로 떼어 읽을 수 없다.
    if (/^(?:이는|이에|이를|이와|그\s|이러한|이 경우|이 때|위의|제\d+항|전항|또한|그러나)/.test(text)) candidate.score *= 0.7;
  }

  const ranked = [...candidates].sort((a, b) => b.score - a.score);
  // 짧은 문서에서 문서 전체를 옮겨 적지 않는다.
  const wanted = Math.min(LENGTHS[length], Math.ceil(candidates.length / 3));
  const chosen: Candidate[] = [];
  for (const candidate of ranked) {
    if (chosen.length >= wanted) break;
    const repeats = chosen.some(
      (c) => overlap(c.words, candidate.words) > 0.6 || (c.article !== undefined && c.article === candidate.article),
    );
    if (!repeats && candidate.score > 0) chosen.push(candidate);
  }
  chosen.sort((a, b) => a.page - b.page || a.from - b.from);

  const best: (Sentence | undefined)[] = pages.map(() => undefined);
  for (const candidate of ranked) best[candidate.page] ??= plain(candidate);

  return { sentences: chosen.map(plain), keywords: keywordsOf(counts, spread, candidates.length, titles), pages: best };
}

const plain = ({ text, page, from, to, article, exception }: Candidate): Sentence => ({ text, page, from, to, article, exception });

/** 첫 페이지의 짧은 줄은 대개 문서 제목이다. */
function titleWords(pages: readonly string[]): Set<string> {
  const lines = (pages[0] ?? '').split('\n').filter((line) => line.trim() && line.length < 50);
  return new Set(lines.slice(0, 5).flatMap(wordsOf));
}

function keywordsOf(
  counts: ReadonlyMap<string, number>,
  spread: ReadonlyMap<string, Set<number>>,
  total: number,
  titles: ReadonlySet<string>,
): string[] {
  const ranked = [...counts]
    .filter(([, count]) => count >= 2)
    .map(([word, count]) => ({
      word,
      score:
        count * Math.log(1 + total / count) * Math.log(2 + spread.get(word)!.size) * (titles.has(word) ? 1.5 : 1) * Math.min(1.5, word.length / 2),
    }))
    .sort((a, b) => b.score - a.score);
  const words: string[] = [];
  for (const { word } of ranked) {
    if (words.length >= MAX_KEYWORDS) break;
    // "상장"과 "상장법인"처럼 겹치는 말은 앞선 것만 남긴다.
    if (!words.some((other) => other.includes(word) || word.includes(other))) words.push(word);
  }
  return words;
}

/** 다른 곳에 붙여 넣을 글 */
export function toText({ sentences, keywords }: Summary, name: string): string {
  const line = ({ text, page, article, exception }: Sentence) =>
    `- ${article ? `${article} ` : ''}${text} (${page + 1}페이지)${exception ? `\r\n  예외: ${exception}` : ''}`;
  return [name, '', ...sentences.map(line), '', ...(keywords.length ? [`핵심어: ${keywords.join(', ')}`] : [])].join('\r\n');
}
