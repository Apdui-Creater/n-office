import JSZip from 'jszip';
import type { TextSegment } from 'ooxml-core/pptx';
import { DocumentError } from '../errors.ts';
import { isBullet } from './slide-fix.ts';

function parse(xml: string): Document {
  const parsed = new DOMParser().parseFromString(xml, 'application/xml');
  if (parsed.querySelector('parsererror')) throw new Error('XML 이 깨짐');
  return parsed;
}

/** 이름 공간은 보지 않는다. Word 의 "Strict" 형식은 같은 이름을 다른 공간에 적는다. */
const first = (parsed: Document, name: string): Element | undefined => parsed.getElementsByTagNameNS('*', name)[0];
const valueOf = (node: Element, name: string): string | undefined => [...node.attributes].find(({ localName }) => localName === name)?.value;

/** `w:val` 처럼 켜고 끄는 값 */
const on = (value: string) => !['0', 'false', 'off'].includes(value);

/**
 * 만든 사람이 막아 두었거나, 고치면 잃는 것이 있거나, 일부가 깨져 고쳐도 저장할 수 없는 문서는 고치지 않는다. 그 까닭을 던진다.
 * 관계가 가리키지만 처음부터 문서에 없던 것들을 돌려준다.
 */
export async function checkEditable(data: ArrayBuffer | Uint8Array): Promise<Set<string>> {
  const zip = await JSZip.loadAsync(data);
  const names = Object.keys(zip.files);
  if (names.some((name) => name.startsWith('_xmlsignatures/'))) {
    throw new DocumentError('디지털 서명이 있는 문서입니다', '고치면 서명이 효력을 잃습니다. 보기만 할 수 있습니다.');
  }
  if (names.some((name) => /vbaProject\.bin$/i.test(name))) {
    throw new DocumentError('매크로가 든 문서입니다', '매크로가 든 문서는 아직 고칠 수 없습니다. 보기만 할 수 있습니다.');
  }
  const book = await zip.file('xl/workbook.xml')?.async('string');
  if (book && first(parse(book), 'fileSharing')) {
    throw new DocumentError('읽기 전용으로 저장한 문서입니다', '만든 사람이 읽기 전용으로 열도록 해 두었습니다. 보기만 할 수 있습니다.');
  }
  const deck = await zip.file('ppt/presentation.xml')?.async('string');
  if (deck && first(parse(deck), 'modifyVerifier')) {
    throw new DocumentError('편집을 막아 둔 문서입니다', '만든 사람이 암호 없이는 고치지 못하게 해 두었습니다. 보기만 할 수 있습니다.');
  }
  const settings = await zip.file('word/settings.xml')?.async('string');
  const parsed = settings && parse(settings);
  const lock = parsed && first(parsed, 'documentProtection');
  const enforced = lock && valueOf(lock, 'enforcement');
  if (enforced !== undefined && on(enforced)) {
    throw new DocumentError('편집을 막아 둔 문서입니다', '만든 사람이 고치지 못하게 해 두었습니다. Word에서 편집 제한을 푼 뒤 고쳐 주세요.');
  }
  if (parsed && first(parsed, 'writeProtection')) {
    throw new DocumentError('읽기 전용으로 저장한 문서입니다', '만든 사람이 읽기 전용으로 열도록 해 두었습니다. 보기만 할 수 있습니다.');
  }
  try {
    return await missing(zip);
  } catch (error) {
    console.error(error);
    throw spoiled();
  }
}

const spoiled = () => new DocumentError('일부가 손상된 문서입니다', '고쳐도 온전하게 저장할 수 없어 보기만 할 수 있습니다. 원본을 다시 받아 고쳐 주세요.');

/** 편집 부품이 문서를 열지 못한 까닭. 그림처럼 XML 이 아닌 것이 깨졌으면 `checkEditable` 을 지나 여기서 드러난다. */
export async function whyNotOpened(data: ArrayBuffer | Uint8Array, error: unknown): Promise<unknown> {
  try {
    for (const entry of Object.values((await JSZip.loadAsync(data)).files)) if (!entry.dir) await entry.async('uint8array');
    return error;
  } catch {
    console.error(error);
    return spoiled();
  }
}

/** 문서에 든 것을 센 값. 저장한 파일을 다시 열어 화면의 것과 견준다. */
export interface Tally {
  text: string;
  tables: number;
  drawings: number;
}

const DRAWN = new Set(['image', 'images', 'drawing', 'drawings', 'chart', 'textBox', 'shape', 'picture', 'inlineDrawing', 'diagram', 'embeddedObject', 'equation']);

/** 편집 부품의 문서 모형을 센다. 모형의 모양을 다 알 필요가 없도록, 글과 표, 그림 자리만 본다. */
export function tally(model: unknown): Tally {
  const parts: string[] = [];
  let tables = 0;
  let drawings = 0;
  const visit = (value: unknown, key: string): void => {
    if (Array.isArray(value)) return value.forEach((each) => visit(each, key));
    if (!value || typeof value !== 'object' || ArrayBuffer.isView(value)) return;
    if (DRAWN.has(key)) drawings++;
    const found = value as Record<string, unknown>;
    if (found.type === 'table') tables++;
    for (const [name, inner] of Object.entries(found)) {
      if (name === 'text' && typeof inner === 'string') parts.push(inner);
      else visit(inner, name);
    }
  };
  // 본문, 머리말과 꼬리말(구역마다), 각주와 미주, 메모
  for (const name of ['blocks', 'sections', 'footnotes', 'endnotes', 'comments']) visit((model as Record<string, unknown>)[name], '');
  // 줄바꿈을 나누어 적는 자리는 저장하면서 달라질 수 있다.
  return { text: parts.join('').replace(/\s+/g, ''), tables, drawings };
}

interface Sheet extends Record<'merges' | 'hyperlinks' | 'comments' | 'conditionalFormats' | 'dataValidations' | 'tables' | 'drawings', unknown[]> {
  pivotTables?: unknown[];
  name: string;
  rows: Map<number, Map<number, { value: unknown; formula?: string; styleId?: number; spillAnchor?: unknown }>>;
}
interface Book {
  sheets: Sheet[];
}

const column = (index: number): string => (index < 26 ? '' : column(Math.floor(index / 26) - 1)) + String.fromCharCode(65 + (index % 26));
const errorOf = (value: unknown): string | undefined => (value && typeof value === 'object' && 'error' in value ? String(value.error) : undefined);

function* cellsOf({ rows }: Sheet) {
  for (const [row, cells] of [...rows].sort(([a], [b]) => a - b)) {
    for (const [col, cell] of [...cells].sort(([a], [b]) => a - b)) yield { at: `${column(col)}${row + 1}`, ...cell };
  }
}

/** 표의 제목 줄에 든 칸. 그 줄에 적은 숫자는 엑셀의 규칙대로 글자로 저장된다. */
function headers({ name, tables }: Sheet): Set<string> {
  const own = (tables as { headerRow?: boolean; range: { start: { row: number; col: number }; end: { col: number } } }[]).filter(({ headerRow }) => headerRow);
  return new Set(own.flatMap(({ range: { start, end } }) => Array.from({ length: end.col - start.col + 1 }, (_, i) => `${name}!${column(start.col + i)}${start.row + 1}`)));
}

/** 지워서 비어 있는 표의 제목. 표에는 제목이 있어야 하므로 저장하면 앞의 이름이 다시 적힌다. */
export function emptyHeaders({ sheets }: Book): Set<string> {
  return new Set(sheets.flatMap((sheet) => {
    const full = new Set([...cellsOf(sheet)].filter(({ value }) => value !== null && value !== undefined && value !== '').map(({ at }) => `${sheet.name}!${at}`));
    return [...headers(sheet)].filter((at) => !full.has(at));
  }));
}

/** 시트마다 든 것을 한 줄씩 적는다. 저장한 파일을 다시 열어 화면의 것과 견준다. */
export function tallySheets({ sheets }: Book, but: ReadonlySet<string> = new Set()): string[] {
  return sheets.flatMap((sheet) => {
    const titles = headers(sheet);
    return [
      `${sheet.name} 합친 칸 ${sheet.merges.length}, 링크 ${sheet.hyperlinks.length}, 메모 ${sheet.comments.length}, 조건부 서식 ${sheet.conditionalFormats.length}, 입력 제한 ${sheet.dataValidations.length}, 표 ${sheet.tables.length}, 그림과 차트 ${sheet.drawings.length}, 피벗 ${sheet.pivotTables?.length ?? 0}`,
      ...[...cellsOf(sheet)]
        .filter(({ at, value, formula }) => (value !== null || formula) && !but.has(`${sheet.name}!${at}`))
        .map(({ at, value, formula }) => `${sheet.name}!${at} ${JSON.stringify(errorOf(value) ?? (typeof value === 'number' && titles.has(`${sheet.name}!${at}`) ? String(value) : value))}${formula ? ` =${formula}` : ''}`),
    ];
  });
}

type Style = { protection?: { locked?: boolean } };

/** 잠근 시트에서 잠긴 칸에 적힌 것. 고쳤는지 견준다. 셈해서 나온 값은 다른 칸을 따라 바뀌므로 수식만 본다. 잠그지 않은 시트면 없다. */
export function lockedCells(sheet: Sheet & { protection?: { sheet: boolean } }, styleOf: (id: number | undefined) => Style): string | undefined {
  if (!sheet.protection?.sheet) return undefined;
  return [...cellsOf(sheet)]
    .filter(({ styleId, spillAnchor }) => !spillAnchor && styleOf(styleId).protection?.locked !== false)
    .flatMap(({ at, value, formula }) => (formula ? `${at}=${formula}` : value === null || value === undefined ? [] : `${at} ${JSON.stringify(value)}`))
    .join('\n');
}

/** 오류가 난 칸의 자리와 오류. 수식이 있는데 셈한 값이 없는 칸도 든다. */
export function errorsIn({ sheets }: Book): Set<string> {
  return new Set(sheets.flatMap((sheet) => [...cellsOf(sheet)].flatMap(({ at, value, formula }) => {
    const error = errorOf(value) ?? (formula && (value === null || value === undefined) ? '값 없음' : undefined);
    return error ? [`${sheet.name}!${at} ${error}`] : [];
  })));
}

/** 슬라이드마다 든 것과 글을 한 줄씩 적는다. 저장한 파일을 다시 열어 화면의 것과 견준다. */
export function tallySlides(slides: readonly { elements: readonly unknown[]; notes?: string | undefined; hidden?: boolean | undefined }[]): string[] {
  return slides.map(({ elements, notes, hidden }, index) => {
    const kinds: string[] = [];
    const words: string[] = [];
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) return value.forEach(visit);
      const found = value as { type?: string; text?: string; textSegments?: Pick<TextSegment, 'text' | 'bulletInfo'>[]; children?: unknown[]; tableData?: { rows?: { cells?: { text?: string }[] }[] } };
      // 글이 든 네모는 저장하고 열면 글 상자가 되기도 하고 도형이 되기도 한다. 새로 넣은 그림(image)은 picture 로 열린다. 줄 앞의 점과 번호는 글이 아니라 모양이다.
      kinds.push({ text: 'shape', image: 'picture' }[found.type ?? ''] ?? found.type ?? '');
      words.push(found.textSegments ? found.textSegments.map((each) => (isBullet(each) ? '' : each.text)).join('') : (found.text ?? ''));
      for (const { cells } of found.tableData?.rows ?? []) words.push(...(cells ?? []).map(({ text }) => text ?? ''));
      if (found.children) visit(found.children);
    };
    visit(elements);
    return `${index + 1}${hidden ? ' 숨김' : ''} ${kinds.join(',')} ${words.join('|').replace(/\s+/g, '')} 노트 ${(notes ?? '').replace(/\s+/g, '')}`;
  });
}

/** XML 은 UTF-16 으로도 적는다. 엑셀의 파워 쿼리가 그렇게 적는다. */
export function decode(bytes: Uint8Array): string {
  const [one, two] = bytes;
  const wide = (one === 0xff && two === 0xfe) || (one === 60 && two === 0) ? 'utf-16le' : (one === 0xfe && two === 0xff) || (one === 0 && two === 60) ? 'utf-16be' : 'utf-8';
  return new TextDecoder(wide).decode(bytes);
}

/** 꾸러미 안의 이름을 견줄 수 있게 고른다. 대소문자를 가리지 않고, `%20` 처럼 적은 것은 한 번만 푼다. 풀 수 없는 `%` 는 글자 그대로 둔다. */
export const partName = (name: string): string =>
  name
    .replace(/(?:%[0-9a-f]{2})+/gi, (coded) => {
      try {
        return decodeURIComponent(coded);
      } catch {
        return coded;
      }
    })
    .toLowerCase();

/** XML 을 모두 읽어 관계가 가리키지만 들어 있지 않은 것을 찾는다. 읽을 수 없는 XML 이 있으면 던진다. */
async function missing(zip: JSZip): Promise<Set<string>> {
  const found = new Set<string>();
  const names = new Set(Object.keys(zip.files).map(partName));
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir || !/\.(xml|rels)$/i.test(name)) continue;
    const parsed = parse(decode(await entry.async('uint8array')));
    if (!/\.rels$/i.test(name)) continue;
    const base = name.replace(/_rels\/[^/]*$/i, '');
    for (const relation of parsed.getElementsByTagName('Relationship')) {
      if (relation.getAttribute('TargetMode') === 'External') continue;
      const target = relation.getAttribute('Target')!.split('#')[0];
      if (!target || target === 'NULL') continue;
      const path = partName(new URL(target, `http://part/${base}`).pathname.slice(1));
      if (!names.has(path)) found.add(path);
    }
  }
  return found;
}

/** 저장할 파일이 온전한가. XML 이 깨지지 않았고, 처음부터 없던 것(`before`) 말고는 관계가 가리키는 것이 모두 들어 있는지 본다. */
export async function checkPackage(data: Uint8Array, main: string, before: Set<string>): Promise<void> {
  const zip = await JSZip.loadAsync(data);
  if (!zip.file(main)) throw new Error('본문이 없음');
  const lost = [...(await missing(zip))].filter((path) => !before.has(path));
  if (lost.length) throw new Error(`관계가 가리키는 ${lost.join(', ')} 이 없음`);
}
