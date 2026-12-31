import JSZip from 'jszip';
import type { RevisionRange } from 'ooxml-core/docx/ui';

const two = (value: number) => String(value).padStart(2, '0');

/** Word 는 보통 PC 의 시각을 그대로 적고, 새 Word 와 N-Vkit 는 세계 표준시를 따로 적는다. */
export function whenOf({ date, dateUtc }: { date?: unknown; dateUtc?: unknown }): string {
  const at = typeof dateUtc === 'string' ? new Date(dateUtc) : undefined;
  if (at && !Number.isNaN(at.getTime())) return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
  const written = typeof date === 'string' ? /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)/.exec(date) : null;
  return written ? `${written[1]} ${written[2]}` : '';
}

const WRITTEN = new Set<RevisionRange['kind']>(['insert', 'delete', 'paragraphMark']);

/** 새로 넣은 글의 모양까지 바꾸면 부품은 넣은 것과 모양을 따로 적는다. 같은 사람이 넣은 글 안의 것인지 본다. */
function insideOwn(ranges: readonly RevisionRange[]): (range: RevisionRange) => boolean {
  const areas = new Map<string, { from: number; to: number }[]>();
  for (const { kind, author, from, to, move } of [...ranges].sort((a, b) => a.from - b.from)) {
    if (kind !== 'insert' || move) continue;
    const own = areas.get(author) ?? areas.set(author, []).get(author)!;
    const last = own.at(-1);
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else own.push({ from, to });
  }
  return ({ author, from, to }) => {
    const own = areas.get(author) ?? [];
    let [low, high] = [0, own.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (own[middle].to < to) low = middle + 1;
      else high = middle;
    }
    return low < own.length && own[low].from <= from;
  };
}

/** 같은 사람이 잇달아 지우고 넣은 것, 잇달아 모양을 바꾼 것을 한 줄로 묶는다. 문단을 넘어가면 그 사이의 문단 나눔도 바뀐 것일 때만 묶는다. */
export function groupRanges(ranges: readonly RevisionRange[]): RevisionRange[][] {
  const own = insideOwn(ranges);
  const sort = (range: RevisionRange) => (range.move || range.rowPos !== undefined ? '' : WRITTEN.has(range.kind) || (range.kind === 'formatChange' && own(range)) ? 'written' : range.kind === 'formatChange' ? 'look' : '');
  const groups: RevisionRange[][] = [];
  let last: { author: string; to: number; sort: string; mark: boolean } | undefined;
  for (const range of ranges) {
    const now = { author: range.author, to: range.to, sort: sort(range), mark: range.kind === 'paragraphMark' };
    const joined = last && now.sort && last.sort === now.sort && last.author === now.author && range.from - last.to <= (last.mark || now.mark ? 2 : 0);
    if (joined) groups.at(-1)!.push(range);
    else groups.push([range]);
    last = joined ? { ...now, to: Math.max(last!.to, now.to) } : now;
  }
  return groups;
}

/** 자리가 밀리지 않는 차례. 모양은 자리를 바꾸지 않으므로 먼저, 나머지는 뒤에서부터 한다. */
export const inOrder = (ranges: readonly RevisionRange[]): RevisionRange[] => {
  const look = ranges.filter(({ kind }) => kind === 'formatChange');
  return [...look, ...ranges.filter(({ kind }) => kind !== 'formatChange').sort((a, b) => b.from - a.from)];
};

/** 머리말, 꼬리말, 각주에 든 수정내역의 수 */
export function countOutside(model: unknown): number {
  const { sections, footnotes, endnotes } = (model ?? {}) as { sections?: { headers?: unknown; footers?: unknown }[]; footnotes?: unknown; endnotes?: unknown };
  const found = new Set<string>();
  const visit = (value: unknown, depth: number): void => {
    if (!value || typeof value !== 'object' || depth > 40) return;
    const { id, author, kind } = value as { id?: unknown; author?: unknown; kind?: unknown };
    if (id !== undefined && typeof author === 'string' && typeof kind === 'string') found.add(String(id));
    else for (const each of Object.values(value)) visit(each, depth + 1);
  };
  visit([sections?.map(({ headers, footers }) => [headers, footers]), footnotes, endnotes], 0);
  return found.size;
}

const TRACKED = /<w:(?:ins|del|moveFrom|moveTo|rPrChange|pPrChange|sectPrChange|tblPrChange|trPrChange|tcPrChange|tblGridChange|numberingChange|cellIns|cellDel|cellMerge)\b[^<>]*>/g;
const FINE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z$/;

/**
 * 부품은 글자를 칠 때마다 천분의 일 초까지 적어, Word 에서 한 글자씩 다른 수정으로 보인다. Word 처럼 분까지만 적는다.
 * `w:date` 는 Word 가 PC 의 시각으로 읽으므로 그렇게 적는다. 이 프로그램이 적은 것(`authors`)만 고친다.
 */
export function evenStamps(xml: string, authors: ReadonlySet<string>): string {
  const plain = (text: string) => text.replace(/&(lt|gt|quot|apos|amp);/g, (_, name: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[name]!);
  return xml.replace(TRACKED, (tag) => {
    if (!authors.has(plain(/ w:author="([^"]*)"/.exec(tag)?.[1] ?? ''))) return tag;
    const date = / w:date="([^"]*)"/.exec(tag)?.[1] ?? '';
    if (!FINE.test(date)) return tag;
    // 세계 표준시는 새 Word 만 아는 이름이라, 옛 Word 가 파일이 깨졌다고 볼 수 있다. 꼭 필요하지 않으므로 뺀다.
    return tag.replace(/ (?:w16du:dateUtc|xmlns:w16du)="[^"]*"/g, '').replace(` w:date="${date}"`, ` w:date="${whenOf({ dateUtc: date }).replace(' ', 'T')}:00Z"`);
  });
}

/**
 * 다른 프로그램이 만든 문서에는 수정내역의 번호가 모두 같은 것도 있다. 부품은 번호로 짝을 찾아, 하나만 적용해도 다른 것까지 함께 처리한다.
 * 겹치는 것에 새 번호를 준다. 겹치지 않으면 받은 것을 그대로 돌려준다.
 */
export function separateIds(xml: string): string {
  const known = new Set<string>();
  let next = 0;
  for (const [, id] of xml.matchAll(/ w:id="(\d+)"/g)) next = Math.max(next, Number(id));
  return xml.replace(TRACKED, (tag) => {
    const id = / w:id="([^"]*)"/.exec(tag)?.[1];
    if (id === undefined || tag.startsWith('</')) return tag;
    if (!known.has(id)) return known.add(id), tag;
    return tag.replace(` w:id="${id}"`, ` w:id="${++next}"`);
  });
}

/** 열 때 본문의 겹친 번호를 나눈다. */
export async function openTracks(data: Uint8Array): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(data);
  const file = zip.file('word/document.xml');
  const before = await file?.async('string');
  const after = before && separateIds(before);
  if (!after || after === before) return data;
  zip.file('word/document.xml', after, { createFolders: false });
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

/** 저장할 꾸러미에서 수정내역이 든 글을 모두 고른다. 바뀐 것이 없으면 받은 것을 그대로 돌려준다. */
export async function tidyTracks(data: Uint8Array, authors: ReadonlySet<string>): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(data);
  let changed = false;
  for (const file of zip.file(/^word\/(?:document|header\d*|footer\d*|footnotes|endnotes)\.xml$/)) {
    const before = await file.async('string');
    const after = evenStamps(before, authors);
    if (after === before) continue;
    zip.file(file.name, after, { createFolders: false });
    changed = true;
  }
  return changed ? zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }) : data;
}
