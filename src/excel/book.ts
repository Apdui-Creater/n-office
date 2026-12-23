import JSZip from 'jszip';
import { all, find, number, nodes, parse, plain, textOf, type Node } from '../word/xml.ts';
import { OFFICE_THEME, Palette, THEME_ORDER, mixed } from './color.ts';
import { BUILT_IN, type Value } from './value.ts';

export interface Font {
  name?: string;
  /** pt */
  size?: number;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  /** 위 첨자나 아래 첨자 */
  raised?: 'super' | 'sub';
}
export interface Edge {
  style: string;
  color: string;
}
export interface Borders {
  left?: Edge;
  right?: Edge;
  top?: Edge;
  bottom?: Edge;
  /** 왼쪽 위에서 오른쪽 아래로, 왼쪽 아래에서 오른쪽 위로 */
  down?: Edge;
  up?: Edge;
}
export interface Look {
  font: Font;
  /** CSS 배경 */
  fill?: string;
  borders: Borders;
  format: string;
  horizontal: string;
  vertical: string;
  wrap: boolean;
  shrink: boolean;
  indent: number;
  /** 엑셀이 적는 각도. 0~90 은 위로, 91~180 은 아래로, 255 는 세로쓰기 */
  turn: number;
}
export interface Run {
  text: string;
  font?: Font;
}
export interface Cell {
  row: number;
  column: number;
  look: number;
  value?: Value;
  /** 글자마다 모양이 다른 글 */
  runs?: Run[];
  /** #N/A 같은 오류 */
  error?: boolean;
}
export interface Range {
  top: number;
  left: number;
  bottom: number;
  right: number;
}
export interface Row {
  /** pt. 정하지 않았으면 내용에 맞춘다. */
  height?: number;
  hidden: boolean;
  look?: number;
}
export interface Column {
  from: number;
  to: number;
  width?: number;
  hidden: boolean;
  look?: number;
}
export interface ExcelTable {
  range: Range;
  style: string;
  header: boolean;
  totals: boolean;
  rowBands: boolean;
  columnBands: boolean;
  first: boolean;
  last: boolean;
}
export interface Sheet {
  name: string;
  /** 차트만 있는 시트 */
  chart: boolean;
  cells: Cell[];
  rows: Map<number, Row>;
  columns: Column[];
  merges: Range[];
  /** 글자 수로 적은 너비 */
  defaultWidth?: number;
  baseWidth: number;
  /** pt */
  defaultHeight?: number;
  hideRows: boolean;
  hideZeros: boolean;
  gridLines: boolean;
  /** 화면에 고정했거나 인쇄할 때 되풀이하는 줄과 칸. 0부터 세는 [처음, 끝] */
  titleRows?: [number, number];
  titleColumns?: [number, number];
  areas: Range[];
  /** 이 줄과 칸의 바로 앞에서 나눈다. */
  rowBreaks: number[];
  columnBreaks: number[];
  /** 인쇄할 때 한 장에 맞추라고 정한 너비와 높이. 0 은 정하지 않음 */
  fit?: { wide: number; tall: number };
  conditions: Condition[];
  tables: ExcelTable[];
  drawing?: string;
  /** 보여 줄 수 없는 것 */
  missing: Set<Missing>;
}
export type Missing = 'values' | 'rows' | 'sparklines' | 'comments' | 'rules' | 'charts' | 'outside';
export interface Condition {
  ranges: Range[];
  priority: number;
  stop: boolean;
  type: string;
  rule: Node;
  change?: Change;
}
/** 조건에 맞을 때 덮는 모양 */
export interface Change {
  font: Font;
  fill?: string;
  borders: Borders;
  format?: string;
}
export interface Book {
  zip: JSZip;
  sheets: Sheet[];
  looks: Look[];
  palette: Palette;
  date1904: boolean;
  hiddenSheets: number;
}

/** 이보다 긴 시트는 앞부분만 보여 준다. 발표하고 보는 데에는 넉넉하다. */
export const MAX_ROWS = 20_000;
/** 엑셀이 쓸 수 있는 칸의 수 */
export const MAX_COLUMNS = 16_384;

const on = (node: Node | undefined): boolean => !!node && !['0', 'false', 'none'].includes(node.attrs.val ?? '1');
const flag = (node: Node | undefined, name: string, otherwise = false): boolean => (node?.attrs[name] === undefined ? otherwise : ['1', 'true'].includes(node.attrs[name]));

/** "BC" → 54 (0부터) */
export function columnOf(letters: string): number {
  let value = 0;
  for (const letter of letters) value = value * 26 + letter.charCodeAt(0) - 64;
  return value - 1;
}

/** 54 → "BC" */
export function lettersOf(column: number): string {
  let made = '';
  for (let left = column + 1; left > 0; left = Math.floor((left - 1) / 26)) made = String.fromCharCode(65 + ((left - 1) % 26)) + made;
  return made;
}

/** "$A$1:C3", "A:C", "1:3" 을 읽는다. 줄이나 칸만 적은 것은 끝없는 범위가 된다. */
export function rangeOf(text: string): Range | undefined {
  const [from, to = from] = text.replaceAll('$', '').trim().split(':');
  const [, column1, row1] = /^([A-Z]*)(\d*)$/i.exec(from) ?? [];
  const [, column2, row2] = /^([A-Z]*)(\d*)$/i.exec(to) ?? [];
  if (!(column1 || row1) || !(column2 || row2)) return undefined;
  return {
    top: row1 ? Number(row1) - 1 : 0,
    left: column1 ? columnOf(column1.toUpperCase()) : 0,
    bottom: row2 ? Number(row2) - 1 : Infinity,
    right: column2 ? columnOf(column2.toUpperCase()) : Infinity,
  };
}
const rangesOf = (text = ''): Range[] => text.split(/\s+/).flatMap((each) => rangeOf(each) ?? []);

/** _x000D_ 처럼 적은 제어 글자를 되돌린다. */
const unescaped = (text: string) => text.replace(/_x([\da-f]{4})_/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16))).replace(/\r\n?/g, '\n');

/** 관계 파일에 적힌 이름과 그 파일의 자리 */
export async function relations(zip: JSZip, path: string): Promise<Map<string, { type: string; path: string }>> {
  const at = path.lastIndexOf('/') + 1;
  const xml = await zip.file(`${path.slice(0, at)}_rels/${path.slice(at)}.rels`)?.async('string');
  const found = new Map<string, { type: string; path: string }>();
  for (const { attrs } of xml ? all(parse(xml), 'Relationship') : []) {
    if (attrs.TargetMode === 'External') continue;
    const target = decodeURIComponent(new URL(attrs.Target, `http://x/${path}`).pathname.slice(1));
    found.set(attrs.Id, { type: attrs.Type.split('/').pop()!, path: target });
  }
  return found;
}

function fontOf(node: Node | undefined, palette: Palette): Font {
  const font: Font = {};
  const name = find(node, 'name') ?? find(node, 'rFont');
  if (name?.attrs.val) font.name = name.attrs.val;
  const size = number(find(node, 'sz'), 'val');
  if (size) font.size = size;
  const color = palette.of(find(node, 'color'));
  if (color) font.color = color;
  // 조건부 서식은 굵게를 끄기도 하므로, 적혀 있으면 꺼진 것도 남긴다.
  for (const [key, tag] of [['bold', 'b'], ['italic', 'i'], ['underline', 'u'], ['strike', 'strike']] as const) {
    const mark = find(node, tag);
    if (mark) font[key] = on(mark);
  }
  const raised = find(node, 'vertAlign')?.attrs.val;
  if (raised === 'superscript') font.raised = 'super';
  if (raised === 'subscript') font.raised = 'sub';
  return font;
}

/** 무늬는 두 색을 섞은 색으로 나타낸다. 숫자는 무늬가 차지하는 몫이다. */
const PATTERNS: Record<string, number> = { darkGray: 0.75, mediumGray: 0.5, lightGray: 0.25, gray125: 0.125, gray0625: 0.0625 };

function fillOf(node: Node | undefined, palette: Palette, change = false): string | undefined {
  const gradient = find(node, 'gradientFill');
  if (gradient) {
    const stops = all(gradient, 'stop').map((stop) => `#${palette.of(find(stop, 'color')) ?? 'ffffff'} ${number(stop, 'position') * 100}%`);
    if (stops.length < 2) return undefined;
    return gradient.attrs.type === 'path' ? `radial-gradient(${stops.join(', ')})` : `linear-gradient(${number(gradient, 'degree') + 90}deg, ${stops.join(', ')})`;
  }
  const pattern = find(node, 'patternFill');
  const type = pattern?.attrs.patternType ?? (change ? 'solid' : 'none');
  if (!pattern || type === 'none') return undefined;
  const [front, back] = [palette.of(find(pattern, 'fgColor')), palette.of(find(pattern, 'bgColor'))];
  // 조건부 서식은 채우는 색을 배경색 자리에 적는다.
  if (type === 'solid') return hexed(change ? (back ?? front) : front);
  return hexed(mixed(back ?? 'ffffff', front ?? '000000', PATTERNS[type] ?? 0.3));
}
const hexed = (color: string | undefined) => (color ? `#${color}` : undefined);

function bordersOf(node: Node | undefined, palette: Palette): Borders {
  const borders: Borders = {};
  const edge = (name: string): Edge | undefined => {
    const side = find(node, name);
    const style = side?.attrs.style;
    return style && style !== 'none' ? { style, color: `#${palette.of(find(side, 'color')) ?? '000000'}` } : undefined;
  };
  for (const side of ['left', 'right', 'top', 'bottom'] as const) {
    const found = edge(side) ?? edge({ left: 'start', right: 'end', top: 'top', bottom: 'bottom' }[side]);
    if (found) borders[side] = found;
  }
  const slant = edge('diagonal');
  if (slant && flag(node, 'diagonalDown')) borders.down = slant;
  if (slant && flag(node, 'diagonalUp')) borders.up = slant;
  return borders;
}

function readStyles(root: Node | undefined, palette: Palette): { looks: Look[]; changes: Change[] } {
  const formats = new Map(all(find(root, 'numFmts'), 'numFmt').map((node) => [number(node, 'numFmtId'), node.attrs.formatCode]));
  const formatOf = (id: number) => formats.get(id) ?? BUILT_IN[id] ?? 'General';
  const fonts = all(find(root, 'fonts'), 'font').map((node) => fontOf(node, palette));
  const fills = all(find(root, 'fills'), 'fill').map((node) => fillOf(node, palette));
  const borders = all(find(root, 'borders'), 'border').map((node) => bordersOf(node, palette));
  const looks = all(find(root, 'cellXfs'), 'xf').map((node): Look => {
    const alignment = find(node, 'alignment');
    return {
      font: fonts[number(node, 'fontId')] ?? {},
      fill: fills[number(node, 'fillId')],
      borders: borders[number(node, 'borderId')] ?? {},
      format: formatOf(number(node, 'numFmtId')),
      horizontal: alignment?.attrs.horizontal ?? 'general',
      vertical: alignment?.attrs.vertical ?? 'bottom',
      wrap: flag(alignment, 'wrapText'),
      shrink: flag(alignment, 'shrinkToFit'),
      indent: number(alignment, 'indent'),
      turn: number(alignment, 'textRotation'),
    };
  });
  if (!looks.length) looks.push({ font: fonts[0] ?? {}, borders: {}, format: 'General', horizontal: 'general', vertical: 'bottom', wrap: false, shrink: false, indent: 0, turn: 0 });
  const changes = all(find(root, 'dxfs'), 'dxf').map(
    (node): Change => ({
      font: fontOf(find(node, 'font'), palette),
      fill: fillOf(find(node, 'fill'), palette, true),
      borders: bordersOf(find(node, 'border'), palette),
      format: find(node, 'numFmt')?.attrs.formatCode,
    }),
  );
  return { looks, changes };
}

/** 글자마다 모양이 다르면 조각으로, 아니면 글만 준다. 한자의 읽는 소리(rPh)는 뺀다. */
function stringOf(node: Node, palette: Palette): { value: string; runs?: Run[] } {
  const pieces = nodes(node).filter(({ name }) => name === 'r' || name === 't');
  const runs = pieces.map((piece): Run => {
    if (piece.name === 't') return { text: unescaped(textOf(piece)) };
    const look = find(piece, 'rPr');
    return { text: unescaped(textOf(find(piece, 't'))), ...(look && { font: fontOf(look, palette) }) };
  });
  const value = runs.map(({ text }) => text).join('');
  return runs.some(({ font }) => font) ? { value, runs } : { value };
}

const ROW = /<(?:\w+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g;
const CELL = /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;
const VALUE = /<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/;
const FORMULA = /<(?:\w+:)?f\b/;
const INLINE = /<(?:\w+:)?is\b[\s\S]*<\/(?:\w+:)?is>/;
const attribute = (attrs: string, name: string) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs)?.[1];

/** 셀이 수십만 개일 수 있어, 이 부분만은 마디로 만들지 않고 바로 읽는다. */
function readCells(xml: string, sheet: Sheet, strings: { value: string; runs?: Run[] }[], palette: Palette, date1904: boolean): void {
  let row = -1;
  for (const [, attrs, inside = ''] of xml.matchAll(ROW)) {
    row = Number(attribute(attrs, 'r') ?? row + 2) - 1;
    if (row >= MAX_ROWS) {
      sheet.missing.add('rows');
      break;
    }
    const height = Number(attribute(attrs, 'ht'));
    const hidden = attribute(attrs, 'hidden');
    const styled = attribute(attrs, 'customFormat');
    const info: Row = { hidden: hidden === '1' || hidden === 'true' };
    if (height) info.height = height;
    if (styled === '1' || styled === 'true') info.look = Number(attribute(attrs, 's') ?? 0);
    sheet.rows.set(row, info);
    let column = -1;
    for (const [, own, content = ''] of inside.matchAll(CELL)) {
      const name = attribute(own, 'r');
      column = name ? columnOf(name.replace(/\d+$/, '')) : column + 1;
      const cell: Cell = { row, column, look: Number(attribute(own, 's') ?? 0) };
      sheet.cells.push(cell);
      if (!content) continue;
      const type = attribute(own, 't') ?? 'n';
      if (type === 'inlineStr') {
        const text = INLINE.exec(content);
        if (text) Object.assign(cell, stringOf(parse(text[0]), palette));
        continue;
      }
      const raw = VALUE.exec(content)?.[1];
      if (raw === undefined || (raw === '' && type !== 'str')) {
        if (FORMULA.test(content)) sheet.missing.add('values');
        continue;
      }
      if (type === 's') Object.assign(cell, strings[Number(raw)]);
      else if (type === 'str') cell.value = unescaped(plain(raw));
      else if (type === 'b') cell.value = raw === '1' || raw === 'true';
      else if (type === 'e') Object.assign(cell, { value: plain(raw), error: true });
      else if (type === 'd') cell.value = (Date.parse(raw.endsWith('Z') ? raw : `${raw.includes('T') ? raw : `${raw}T00:00:00`}Z`) - Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 30)) / 86_400_000;
      else cell.value = Number(raw);
    }
  }
}

const emptySheet = (name: string, chart: boolean): Sheet => ({
  name, chart, cells: [], rows: new Map(), columns: [], merges: [], baseWidth: 8, hideRows: false, hideZeros: false, gridLines: false,
  areas: [], rowBreaks: [], columnBreaks: [], conditions: [], tables: [], missing: new Set(),
});

/** 이름 뒤의 자리만 떼어 낸다. "'1월 매출'!$A$1:$C$9,'1월 매출'!$E$1:$F$9" */
const addresses = (text: string): string[] => [...text.matchAll(/(?:'(?:[^']|'')*'|[^,'!]+)!([^,]+)/g)].map(([, address]) => address);

const breaks = (node: Node | undefined): number[] => all(node, 'brk').map((each) => number(each, 'id')).filter((at) => at > 0).sort((a, b) => a - b);

async function readTable(zip: JSZip, path: string): Promise<ExcelTable | undefined> {
  const root = parse(await zip.file(path)!.async('string'));
  const range = rangeOf(root.attrs.ref ?? '');
  const style = find(root, 'tableStyleInfo');
  if (!range || !style?.attrs.name) return undefined;
  return {
    range,
    style: style.attrs.name,
    header: number(root, 'headerRowCount', 1) > 0,
    totals: number(root, 'totalsRowCount') > 0,
    rowBands: flag(style, 'showRowStripes'),
    columnBands: flag(style, 'showColumnStripes'),
    first: flag(style, 'showFirstColumn'),
    last: flag(style, 'showLastColumn'),
  };
}

export async function readBook(data: ArrayBuffer | Uint8Array): Promise<Book> {
  const zip = await JSZip.loadAsync(data);
  const read = async (path: string | undefined) => {
    const file = path && zip.file(path);
    return file ? file.async('string') : undefined;
  };
  const tree = async (path: string | undefined) => {
    const xml = await read(path);
    return xml ? parse(xml) : undefined;
  };
  const main = [...(await relations(zip, '')).values()].find(({ type }) => type === 'officeDocument')?.path ?? 'xl/workbook.xml';
  const book = (await tree(main))!;
  const links = await relations(zip, main);
  const partOf = (type: string) => [...links.values()].find((link) => link.type === type)?.path;

  const colors = find(await tree(partOf('theme')), 'themeElements', 'clrScheme');
  const theme = THEME_ORDER.map((name, i) => {
    const color = nodes(find(colors, name))[0];
    return (color?.attrs.lastClr ?? color?.attrs.val ?? OFFICE_THEME[i]).toLowerCase();
  });
  const styles = await tree(partOf('styles'));
  const palette = new Palette(theme, all(find(styles, 'colors', 'indexedColors'), 'rgbColor').map(({ attrs }) => attrs.rgb.slice(-6).toLowerCase()));
  const { looks, changes } = readStyles(styles, palette);
  const strings = all(await tree(partOf('sharedStrings')), 'si').map((node) => stringOf(node, palette));
  const date1904 = flag(find(book, 'workbookPr'), 'date1904');
  const names = all(find(book, 'definedNames'), 'definedName');
  const listed = all(find(book, 'sheets'), 'sheet');
  const sheets: Sheet[] = [];

  for (const [index, { attrs }] of listed.entries()) {
    const link = links.get(attrs.id);
    if (!link || (attrs.state ?? 'visible') !== 'visible') continue;
    const xml = await read(link.path);
    if (!xml || !['worksheet', 'chartsheet'].includes(link.type)) continue;
    const sheet = emptySheet(attrs.name, link.type === 'chartsheet');
    sheets.push(sheet);

    const from = xml.search(/<(?:\w+:)?sheetData\b/);
    const end = /<\/(?:\w+:)?sheetData>/.exec(xml);
    if (from >= 0 && end) readCells(xml.slice(from, end.index), sheet, strings, palette, date1904);
    const root = parse(from >= 0 && end ? xml.slice(0, from) + xml.slice(end.index + end[0].length) : xml);

    const sizes = find(root, 'sheetFormatPr');
    sheet.defaultWidth = number(sizes, 'defaultColWidth') || undefined;
    sheet.baseWidth = number(sizes, 'baseColWidth', 8);
    sheet.defaultHeight = number(sizes, 'defaultRowHeight') || undefined;
    sheet.hideRows = flag(sizes, 'zeroHeight');
    sheet.columns = all(find(root, 'cols'), 'col').map((node) => ({
      from: number(node, 'min', 1) - 1,
      to: number(node, 'max', 1) - 1,
      width: node.attrs.width === undefined ? undefined : number(node, 'width'),
      hidden: flag(node, 'hidden'),
      look: node.attrs.style === undefined ? undefined : number(node, 'style'),
    }));
    sheet.merges = all(find(root, 'mergeCells'), 'mergeCell').flatMap((node) => rangeOf(node.attrs.ref ?? '') ?? []);
    const view = find(root, 'sheetViews', 'sheetView');
    sheet.hideZeros = !flag(view, 'showZeros', true);
    sheet.gridLines = flag(find(root, 'printOptions'), 'gridLines');
    const pane = find(view, 'pane');
    if (pane?.attrs.state?.startsWith('frozen')) {
      const start = rangeOf(view?.attrs.topLeftCell ?? 'A1')!;
      const [rows, columns] = [number(pane, 'ySplit'), number(pane, 'xSplit')];
      if (rows) sheet.titleRows = [start.top, start.top + rows - 1];
      if (columns) sheet.titleColumns = [start.left, start.left + columns - 1];
    }
    for (const node of names.filter((node) => Number(node.attrs.localSheetId ?? NaN) === index)) {
      const ranges = addresses(textOf(node)).flatMap((address) => rangeOf(address) ?? []);
      if (node.attrs.name === '_xlnm.Print_Area') sheet.areas = ranges;
      if (node.attrs.name !== '_xlnm.Print_Titles') continue;
      for (const { top, bottom, left, right } of ranges) {
        if (Number.isFinite(bottom)) sheet.titleRows = [top, bottom];
        else if (Number.isFinite(right)) sheet.titleColumns = [left, right];
      }
    }
    sheet.rowBreaks = breaks(find(root, 'rowBreaks'));
    sheet.columnBreaks = breaks(find(root, 'colBreaks'));
    if (flag(find(root, 'sheetPr', 'pageSetUpPr'), 'fitToPage')) {
      const setup = find(root, 'pageSetup');
      sheet.fit = { wide: number(setup, 'fitToWidth', 1), tall: number(setup, 'fitToHeight', 1) };
    }
    sheet.conditions = all(root, 'conditionalFormatting')
      .flatMap((node) =>
        all(node, 'cfRule').map(
          (rule): Condition => ({
            ranges: rangesOf(node.attrs.sqref),
            priority: number(rule, 'priority'),
            stop: flag(rule, 'stopIfTrue'),
            type: rule.attrs.type ?? '',
            rule,
            change: rule.attrs.dxfId === undefined ? undefined : changes[number(rule, 'dxfId')],
          }),
        ),
      )
      .sort((a, b) => a.priority - b.priority);
    if (/<(?:\w+:)?sparklineGroup\b/.test(xml)) sheet.missing.add('sparklines');

    const parts = await relations(zip, link.path);
    sheet.drawing = parts.get(find(root, 'drawing')?.attrs.id ?? '')?.path;
    for (const { type, path } of parts.values()) {
      if (type === 'comments' || type === 'threadedComment') sheet.missing.add('comments');
      const table = type === 'table' && zip.file(path) ? await readTable(zip, path) : undefined;
      if (table) sheet.tables.push(table);
    }
  }
  const hiddenSheets = listed.filter(({ attrs }) => (attrs.state ?? 'visible') !== 'visible').length;
  return { zip, sheets, looks, palette, date1904, hiddenSheets };
}
