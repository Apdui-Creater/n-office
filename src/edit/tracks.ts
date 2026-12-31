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

/** 같은 사람이 잇달아 지우고 넣은 것을 한 줄로 묶는다. 문단을 넘어가면 그 사이의 문단 나눔도 바뀐 것일 때만 묶는다. */
export function groupRanges(ranges: readonly RevisionRange[]): RevisionRange[][] {
  const groups: RevisionRange[][] = [];
  for (const range of ranges) {
    const last = groups.at(-1)?.at(-1);
    const marks = last && [last, range].some(({ kind }) => kind === 'paragraphMark');
    const joined = last && last.author === range.author && !last.move && !range.move && last.rowPos === undefined && range.rowPos === undefined && WRITTEN.has(last.kind) && WRITTEN.has(range.kind) && range.from - last.to <= (marks ? 2 : 0);
    if (joined) groups.at(-1)!.push(range);
    else groups.push([range]);
  }
  return groups;
}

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
    return tag.replace(/ (w:date|w16du:dateUtc)="([^"]*)"/g, (whole, name: string, value: string) => {
      if (!FINE.test(value)) return whole;
      const at = new Date(value);
      const text = name === 'w:date' ? whenOf({ dateUtc: value }).replace(' ', 'T') : at.toISOString().slice(0, 16);
      return ` ${name}="${text}:00Z"`;
    });
  });
}

/** 저장할 꾸러미에서 수정내역이 든 글을 모두 고른다. 바뀐 것이 없으면 받은 것을 그대로 돌려준다. */
export async function tidyTracks(data: Uint8Array, authors: ReadonlySet<string>): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(data);
  let changed = false;
  for (const file of zip.file(/^word\/(?:document|header\d*|footer\d*|footnotes|endnotes)\.xml$/)) {
    const before = await file.async('string');
    const after = evenStamps(before, authors);
    if (after === before) continue;
    zip.file(file.name, after);
    changed = true;
  }
  return changed ? zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }) : data;
}
