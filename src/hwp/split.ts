import { TAG, attribute, bare, setAttribute, type Package } from './package.ts';

/** 문단 하나의 자리. 구역과 그 안의 차례이고 둘 다 0부터 센다. */
export interface Place {
  section: number;
  paragraph: number;
}

/** 나눈 조각 하나. to 는 넣지 않는다. */
export interface Span {
  from: Place;
  to: Place;
  /** 첫 페이지에 매길 번호 */
  page: number;
}

export interface Body {
  head: string;
  paragraphs: string[];
  tail: string;
}

/** 구역을 맨 바깥 문단으로 가른다. 표 안에도 문단이 들어 있어 깊이를 센다. */
export function bodyOf(section: string): Body {
  const paragraphs: string[] = [];
  let [depth, start, first, last] = [0, 0, -1, 0];
  for (const { 0: tag, index } of section.matchAll(/<\/?hp:p(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>/g)) {
    if (tag.startsWith('</')) depth--;
    else {
      if (!depth) start = index;
      if (!tag.endsWith('/>')) depth++;
    }
    if (depth) continue;
    if (first < 0) first = start;
    last = index + tag.length;
    paragraphs.push(section.slice(start, last));
  }
  return first < 0 ? { head: section, paragraphs, tail: '' } : { head: section.slice(0, first), paragraphs, tail: section.slice(last) };
}

/** 머리말, 꼬리말, 페이지 번호, 단. 새로 정할 때까지 뒤로 이어진다. */
function controlsIn(text: string): Map<string, string> {
  const latest = new Map<string, string>();
  for (const [control, name] of text.matchAll(/<hp:ctrl><hp:(colPr|header|footer|pageNum)\s(?:(?!<hp:ctrl>)[\s\S])*?<\/hp:ctrl>/g)) {
    const kind = attribute(control.slice('<hp:ctrl>'.length).match(TAG)![0], 'applyPageType') ?? '';
    // 양쪽에 쓰는 머리말은 홀수와 짝수에 따로 둔 것을 덮는다.
    if (kind === 'BOTH') for (const each of ['ODD', 'EVEN']) latest.delete(name + each);
    latest.delete(name + kind);
    latest.set(name + kind, control);
  }
  return latest;
}

const KINDS = ['FOOTNOTE', 'ENDNOTE', 'TABLE', 'PICTURE', 'EQUATION'] as const;
type Kind = (typeof KINDS)[number];

/** 번호를 이어 세려고 앞에서 몇까지 매겼는지 본다. */
class Counter {
  readonly notes = new Map<Kind, number>();
  /** 번호 매기기마다 수준별로 매긴 번호 */
  readonly lists = new Map<string, number[]>();
  private heads = new Map<string, { list: string; level: number } | undefined>();
  private outline = '0';

  constructor(header: string) {
    for (const [piece] of header.matchAll(/<hh:paraPr\s[\s\S]*?<\/hh:paraPr>/g)) {
      const heading = piece.match(/<hh:heading\s[^>]*>/)?.[0] ?? '';
      const type = attribute(heading, 'type');
      const list = type === 'OUTLINE' ? '' : attribute(heading, 'idRef')!;
      if (type === 'OUTLINE' || type === 'NUMBER') this.heads.set(attribute(piece, 'id')!, { list, level: Number(attribute(heading, 'level') ?? 0) });
    }
  }

  pass(paragraph: string): void {
    const outline = paragraph.match(/\soutlineShapeIDRef="(\d+)"/)?.[1];
    if (outline) this.outline = outline;
    for (const [tag] of paragraph.matchAll(TAG)) {
      const name = bare(tag);
      if (name === 'p') this.head(attribute(tag, 'paraPrIDRef')!);
      else if (name === 'autoNum' || name === 'newNum') {
        const kind = attribute(tag, 'numType') as Kind;
        this.notes.set(kind, name === 'newNum' ? Number(attribute(tag, 'num')) - 1 : (this.notes.get(kind) ?? 0) + 1);
      }
    }
  }

  private head(shape: string): void {
    const found = this.heads.get(shape);
    if (!found) return;
    const list = found.list || this.outline;
    const counts = this.lists.get(list) ?? [];
    this.lists.set(list, [...Array.from({ length: found.level }, (_, i) => counts[i] ?? 1), (counts[found.level] ?? 0) + 1]);
  }
}

/** 조각의 첫 구역. 앞에서 잘려 나간 용지 모양과 머리말, 각주 번호를 첫 문단으로 옮긴다. */
function opening({ paragraphs }: Body, from: number, to: number, earlier: string, counter: Counter): string {
  const gone = paragraphs.slice(0, from).join('');
  const [first, ...rest] = paragraphs.slice(from, to);
  const controls = controlsIn(earlier);
  // 단은 구역마다 새로 정한다.
  controls.delete('colPr');
  for (const [kind, control] of controlsIn(gone)) controls.delete(kind), controls.set(kind, control);
  for (const kind of controlsIn(first).keys()) controls.delete(kind);
  for (const kind of ['FOOTNOTE', 'ENDNOTE'] as const) {
    const count = counter.notes.get(kind);
    if (count) controls.set(kind, `<hp:ctrl><hp:newNum num="${count + 1}" numType="${kind}"/></hp:ctrl>`);
  }
  const added = [...controls.values()].join('');
  if (!from) return first.replace('</hp:secPr>', (close) => close + added) + rest.join('');
  const shape = gone.match(/<hp:secPr\s[\s\S]*?<\/hp:secPr>/)?.[0] ?? '';
  const look = attribute(first.match(/<hp:run\s[^>]*>/)?.[0] ?? '', 'charPrIDRef') ?? '0';
  // 새 파일의 첫 문단이므로 앞에서 페이지를 나누지 않는다.
  const open = (tag: string) => `${setAttribute(setAttribute(tag, 'pageBreak', '0'), 'columnBreak', '0')}<hp:run charPrIDRef="${look}">${shape}${added}</hp:run>`;
  return first.replace(/^<hp:p\s[^>]*>/, open) + rest.join('');
}

/** 문서에서 한 조각만 남긴다. 조각에 없는 그림은 뺀다. */
export function cut({ header, sections, parts, zip }: Package, { from, to, page }: Span): Package {
  const counter = new Counter(header);
  const made: string[] = [];
  let earlier = '';
  for (const [i, section] of sections.entries()) {
    if (i > to.section || (i === to.section && !to.paragraph)) break;
    const body = bodyOf(section);
    const { head, paragraphs, tail } = body;
    const start = i < from.section ? paragraphs.length : i === from.section ? from.paragraph : 0;
    const end = i === to.section ? to.paragraph : paragraphs.length;
    if (!made.length) for (const paragraph of paragraphs.slice(0, start)) counter.pass(paragraph);
    if (start < end) made.push(head + (made.length ? paragraphs.slice(start, end).join('') : opening(body, start, end, earlier, counter)) + tail);
    else earlier += paragraphs.join('');
  }
  made[0] = made[0].replace(/<hp:startNum\s[^>]*>/, (tag) => {
    const numbers = { page, tbl: (counter.notes.get('TABLE') ?? 0) + 1, pic: (counter.notes.get('PICTURE') ?? 0) + 1, equation: (counter.notes.get('EQUATION') ?? 0) + 1 };
    return Object.entries(numbers).reduce((next, [key, value]) => setAttribute(next, key, String(value)), tag);
  });
  // 제목 번호는 앞 조각에서 이어지게 한다.
  const numbered = header.replace(/<hh:numbering\s[\s\S]*?<\/hh:numbering>/g, (list) => {
    const counts = counter.lists.get(attribute(list, 'id')!);
    return counts ? list.replace(/<hh:paraHead\s[^>]*>/g, (tag) => (counts[Number(attribute(tag, 'level')) - 1] ? setAttribute(tag, 'start', String(counts[Number(attribute(tag, 'level')) - 1] + 1)) : tag)) : list;
  });
  const used = made.join('') + numbered;
  return { header: numbered, sections: made, parts: parts.filter(({ id, href }) => used.includes(`"${id}"`) || !href.startsWith('BinData/')), zip };
}
