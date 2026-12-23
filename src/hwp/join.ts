import { TAG, attribute, bare, setAttribute, type Package } from './package.ts';

/** 머리에 있는 목록. 앞의 것을 뒤의 것이 가리키므로 이 차례로 옮긴다. */
const LISTS = [
  ['borderFills', 'borderFill'],
  ['charProperties', 'charPr'],
  ['tabProperties', 'tabPr'],
  ['numberings', 'numbering'],
  ['bullets', 'bullet'],
  ['paraProperties', 'paraPr'],
  ['styles', 'style'],
  ['memoProperties', 'memoPr'],
] as const;
type List = (typeof LISTS)[number][0];

/** 번호를 적은 속성이 가리키는 목록 */
const REFERS: Record<string, List> = {
  borderFillIDRef: 'borderFills',
  charPrIDRef: 'charProperties',
  tabPrIDRef: 'tabProperties',
  paraPrIDRef: 'paraProperties',
  styleIDRef: 'styles',
  nextStyleIDRef: 'styles',
  outlineShapeIDRef: 'numberings',
  memoShapeIDRef: 'memoProperties',
};

/** 옮긴 뒤의 번호와 이름 */
interface Moved {
  ids: Map<List, Map<string, string>>;
  fonts: Map<string, Map<string, string>>;
  parts: Map<string, string>;
  /** 누름틀처럼 시작과 끝이 번호로 짝을 이루는 것에 더할 수 */
  shift: number;
}

/** 표시마다 적힌 번호를 옮긴 번호로 고친다. 적힌 글은 건드리지 않는다. */
function redirect(xml: string, moved: Moved): string {
  return xml.replace(TAG, (tag) => {
    const name = bare(tag);
    if (name === 'fontRef') return tag.replace(/(\s)(\w+)="(\d+)"/g, (_, gap, language: string, id) => `${gap}${language}="${moved.fonts.get(language.toUpperCase())?.get(id) ?? id}"`);
    if (name === 'fieldBegin') return tag.replace(/(\sid=")(\d+)"/, (_, head, id) => `${head}${shifted(id, moved)}"`);
    if (name === 'heading') {
      const list = { NUMBER: 'numberings', BULLET: 'bullets' }[attribute(tag, 'type') ?? ''] as List | undefined;
      const id = list && moved.ids.get(list)?.get(attribute(tag, 'idRef')!);
      return id ? setAttribute(tag, 'idRef', id) : tag;
    }
    if (name === 'masterPage') return setAttribute(tag, 'idRef', moved.parts.get(attribute(tag, 'idRef') ?? '') ?? '');
    return tag.replace(/(\s)(\w+IDRef)="([^"]*)"/g, (all, gap, key: string, value: string) => {
      if (key === 'beginIDRef') return `${gap}${key}="${shifted(value, moved)}"`;
      const to = key in REFERS ? moved.ids.get(REFERS[key])?.get(value) : moved.parts.get(value);
      return to === undefined ? all : `${gap}${key}="${to}"`;
    });
  });
}

const shifted = (id: string, { shift }: Moved): string => String((Number(id) + shift) % 0x7fffffff);

/** 이름이 같은 표시로 감싼 덩이를 모두 찾는다. 안에 같은 이름이 또 들어가지 않는 것에만 쓴다. */
const pieces = (xml: string, name: string): string[] => xml.match(new RegExp(`<(\\w+:)?${name}(?=[\\s/>])(?:[^>"']|"[^"]*"|'[^']*')*(?:/>|>[\\s\\S]*?</\\1?${name}>)`, 'g')) ?? [];
const listOf = (xml: string, name: string): string | undefined => pieces(xml, name)[0];

/** 목록 끝에 더하고 개수를 고친다. 없던 목록이면 새로 만든다. */
function extend(header: string, list: string, added: string[], before: string): string {
  if (!added.length) return header;
  const found = listOf(header, list);
  if (!found) return header.replace(before, () => `<hh:${list} itemCnt="${added.length}">${added.join('')}</hh:${list}>${before}`);
  const count = Number(found.match(/\sitemCnt="(\d+)"/)?.[1] ?? 0) + added.length;
  const body = found.endsWith('/>') && !found.includes('</') ? `${found.slice(0, -2)}></hh:${list}>` : found;
  const next = body.replace(/\sitemCnt="\d+"/, ` itemCnt="${count}"`).replace(/<\/[^<>]*>$/, (close) => added.join('') + close);
  return header.replace(found, () => next);
}

export interface JoinOptions {
  /** 문서마다 페이지 번호를 처음부터 다시 센다. */
  restart: boolean;
}

/** 뒤의 문서를 앞 문서 끝에 새 구역으로 붙인다. 모양을 적은 목록은 겹치지 않는 것만 더한다. */
export function join(packages: Package[], { restart }: JoinOptions): Package {
  const [first, ...rest] = packages;
  let { header } = first;
  const sections = first.sections.slice();
  const parts = first.parts.slice();
  if (restart) sections[0] = restarted(sections[0], header);
  for (const [i, other] of rest.entries()) {
    const moved: Moved = { ids: new Map(), fonts: new Map(), parts: new Map(), shift: (i + 1) * 1_000_003 };
    for (const part of other.parts) {
      // 이름이 겹치지 않게 문서 차례를 붙인다.
      const [, folder, name, extension] = part.href.match(/^(.*\/)([^/]*?)(\.[^./]*)?$/)!;
      const id = `${part.id}d${i + 2}`;
      moved.parts.set(part.id, id);
      parts.push({ ...part, id, href: `${folder}${name}d${i + 2}${extension ?? ''}` });
    }
    const from = has(sections, '<hp:pageNum ') ? withoutPageStyle(other.header, header) : other.header;
    header = joinFonts(header, from, moved);
    for (const [list, name] of LISTS) header = joinList(header, from, list, name, moved);
    for (const part of parts.slice(-other.parts.length || parts.length)) {
      if (part.href.endsWith('.xml')) part.data = new TextEncoder().encode(redirect(new TextDecoder().decode(part.data), moved));
    }
    const own = other.sections.slice();
    if (restart) own[0] = restarted(own[0], other.header);
    own[0] = separate(sections, own);
    sections.push(...own.map((xml) => redirect(xml, moved)));
  }
  return { header, sections, parts, zip: first.zip };
}

/** 페이지 번호는 이 이름의 스타일로 그린다. 앞 문서에 없으면 이름을 바꿔, 앞 문서의 페이지 번호까지 모양이 바뀌지 않게 한다. */
function withoutPageStyle(from: string, header: string): string {
  const named = (piece: string) => attribute(piece, 'type') === 'CHAR' && attribute(piece, 'name') === '쪽 번호';
  if (pieces(listOf(header, 'styles') ?? '', 'style').some(named)) return from;
  return pieces(listOf(from, 'styles') ?? '', 'style')
    .filter(named)
    .reduce((made, style) => made.replace(style, () => setAttribute(setAttribute(style, 'name', '쪽 번호 2'), 'engName', 'Page Number 2')), from);
}

function joinFonts(header: string, from: string, moved: Moved): string {
  for (const face of pieces(from, 'fontface')) {
    const language = attribute(face, 'lang')!;
    const own = pieces(header, 'fontface').find((each) => attribute(each, 'lang') === language);
    if (!own) continue;
    const fonts = pieces(own, 'font');
    const known = new Map(fonts.map((font) => [withoutId(font), attribute(font, 'id')!]));
    const ids = new Map<string, string>();
    const added: string[] = [];
    for (const font of pieces(face, 'font')) {
      const next = redirect(font, moved);
      const key = withoutId(next);
      let id = known.get(key);
      if (id === undefined) {
        known.set(key, (id = String(fonts.length + added.length)));
        added.push(setAttribute(next, 'id', id));
      }
      ids.set(attribute(font, 'id')!, id);
    }
    moved.fonts.set(language, ids);
    const next = own.replace(/\sfontCnt="\d+"/, ` fontCnt="${fonts.length + added.length}"`).replace(/<\/[^<>]*>$/, (close) => added.join('') + close);
    header = header.replace(own, () => next);
  }
  return header;
}

const withoutId = (piece: string): string => piece.replace(/\sid="\d+"/, '');

function joinList(header: string, from: string, list: List, name: string, moved: Moved): string {
  const own = pieces(listOf(header, list) ?? '', name);
  const items = pieces(listOf(from, list) ?? '', name);
  const start = Number(attribute(items[0] ?? '', 'id') ?? 0);
  const styles = list === 'styles';
  // 이름이 같은 스타일은 앞 문서의 것을 쓴다. 문단은 제 모양을 따로 가리키므로 보이는 모습은 그대로다.
  const keyOf = (piece: string) => (styles ? `${attribute(piece, 'type')} ${attribute(piece, 'name')}` : withoutId(piece));
  const known = new Map(own.map((piece, at) => [keyOf(piece), attribute(piece, 'id') ?? String(start + at)]));
  const ids = new Map<string, string>();
  moved.ids.set(list, ids);
  const added: string[] = [];
  const fresh: string[] = [];
  for (const piece of items) {
    const next = styles ? piece : redirect(piece, moved);
    // 번호 매기기를 함께 쓰면 앞 문서의 번호에 이어지므로 늘 따로 둔다.
    let id = list === 'numberings' ? undefined : known.get(keyOf(next));
    if (id === undefined) {
      id = String(start + own.length + fresh.length);
      known.set(keyOf(next), id);
      fresh.push(piece);
    }
    ids.set(attribute(piece, 'id')!, id);
  }
  // 스타일은 서로를 가리키므로 번호를 다 정한 뒤에 고친다.
  for (const [at, piece] of fresh.entries()) added.push(setAttribute(redirect(piece, moved), 'id', String(start + own.length + at)));
  return extend(header, list, added, '</hh:refList>');
}

/** 첫 구역의 번호를 문서에 적힌 처음 값에서 다시 센다. */
function restarted(section: string, header: string): string {
  const begin = header.match(/<hh:beginNum\s[^>]*>/)?.[0] ?? '';
  const page = Number(attribute(begin, 'page') ?? 1) || 1;
  return section.replace(/<hp:startNum\s[^>]*>/, (tag) => (attribute(tag, 'page') === '0' ? setAttribute(tag, 'page', String(page)) : tag));
}

const has = (sections: string[], what: string) => sections.some((xml) => xml.includes(what));
const LAST = 'place="END_OF_DOCUMENT"';

/** 앞 문서의 번호와 머리말이 이어지지 않게 한다. before 는 앞에 놓인 구역, own 은 이 문서의 구역이다. */
function separate(before: string[], own: string[]): string {
  const [first] = own;
  const added: string[] = [];
  if (has(own, '<hp:footNote ')) added.push('<hp:newNum num="1" numType="FOOTNOTE"/>');
  // 문서 끝에 모으는 미주는 앞 문서의 것과 한자리에 놓이므로 번호도 이어 간다.
  if (has(own, '<hp:endNote ') && !has(own, LAST)) added.push('<hp:newNum num="1" numType="ENDNOTE"/>');
  // 머리말과 페이지 번호는 새로 정할 때까지 뒤로 이어지므로, 없는 문서에는 빈 것을 넣는다.
  for (const kind of ['header', 'footer']) {
    if (has(before, `<hp:${kind} `) && !first.match(new RegExp(`<hp:${kind}\\s[^>]*applyPageType="BOTH"`))) added.push(blank(kind));
  }
  if (has(before, '<hp:pageNum ') && !first.includes('<hp:pageNum ')) added.push('<hp:pageNum pos="NONE" formatType="DIGIT" sideChar=""/>');
  const controls = added.map((control) => `<hp:ctrl>${control}</hp:ctrl>`).join('');
  return first
    .replace(/<hp:startNum\s[^>]*>/, (tag) => ['pic', 'tbl', 'equation'].reduce((made, key) => (attribute(made, key) === '0' ? setAttribute(made, key, '1') : made), tag))
    .replace('</hp:secPr>', () => `</hp:secPr>${controls}`);
}

const blank = (kind: string): string =>
  `<hp:${kind} id="0" applyPageType="BOTH"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0"><hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"/></hp:p></hp:subList></hp:${kind}>`;
