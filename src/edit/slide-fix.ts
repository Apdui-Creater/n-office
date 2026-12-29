import JSZip from 'jszip';
import type { PptxElement, TextSegment } from 'ooxml-core/pptx';
import { isKorean } from './korean.ts';

const SLIDE = /^ppt\/(?:slides|notesSlides)\/[^/]+\.xml$/;
const TYPES = '[Content_Types].xml';
const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006/main';

/** 줄 앞의 점이나 번호만 든 조각인가. 고친 뒤에는 글이 든 조각에도 그 모양이 함께 적힌다. */
export const isBullet = ({ text, bulletInfo }: Pick<TextSegment, 'text' | 'bulletInfo'>): boolean =>
  !!bulletInfo && (text.trim() === (bulletInfo.char ?? '') || (!!bulletInfo.autoNumType && /^\(?[^\s.)]{1,6}[.)]?$/.test(text.trim())));

/**
 * 새 슬라이드의 내용 자리에 글을 쓰면, 저장한 파일에서는 문서의 모양대로 줄 앞에 점이 붙는데 화면에는 보이지 않는다.
 * 화면에도 같은 점이 보이도록 바꿀 것을 돌려준다. 파일에는 따로 적지 않고 문서의 모양을 따른다.
 */
export function withBullets(element: PptxElement): Partial<PptxElement> | undefined {
  if (!('promptText' in element) || !element.promptText || !element.text || !element.textSegments || element.textSegments.some(({ bulletInfo }) => bulletInfo)) return undefined;
  const { paragraphMarginLeft: marginLeft = 0, paragraphIndent: indent = 0 } = element.textStyle ?? {};
  if (indent >= 0) return undefined;
  const lines: TextSegment[][] = [[]];
  for (const segment of element.textSegments) {
    segment.text.split('\n').forEach((text, i) => {
      if (i) lines.push([]);
      if (text) lines.at(-1)!.push({ ...segment, text });
    });
  }
  const { style } = element.textSegments[0];
  const textSegments = lines.flatMap((line, i): TextSegment[] => [
    ...(i ? [{ text: '\n', style }] : []),
    ...(line.length ? [{ text: '• ', style: line[0].style, bulletInfo: { char: '•', fontFamily: 'Arial', ownedByParagraph: false } }, ...line] : []),
  ]);
  return { textSegments, text: textSegments.map(({ text }) => text).join(''), paragraphIndents: lines.map(() => ({ marginLeft, indent })) };
}

/** 빈 자리의 안내 글. 부품은 단계마다의 글("둘째 수준" 등)까지 한 줄로 붙인다. */
export function promptOf(text: string): string {
  if (/^Click to edit Master subtitle style|부제목 스타일/.test(text)) return '부제목을 입력하세요';
  if (/^Click to edit Master title style|마스터 제목 스타일/.test(text)) return '제목을 입력하세요';
  if (/^(?:Click to e|E)dit Master text styles|마스터 텍스트 스타일/.test(text)) return '내용을 입력하세요';
  return text.replace(/\s*(?:Second level|둘째 수준|두 번째 수준).*$/s, '');
}

/** 서식에서 온 모양이라고 적는다. 연 파일의 자리에는 부품이 이미 적어 두었다. */
export function followLayout(element: PptxElement): void {
  if ('promptText' in element && element.promptText) element.promptText = promptOf(element.promptText);
  if (!('textStyle' in element) || !element.textStyle || element.textStyle.inheritedRunStyle || element.text) return;
  const { bodyInsetLeft, bodyInsetTop, bodyInsetRight, bodyInsetBottom, vAlign, autoFit, ...run } = element.textStyle;
  const body = { bodyInsetLeft, bodyInsetTop, bodyInsetRight, bodyInsetBottom, vAlign, autoFit, ...(autoFit && { autoFitMode: 'normal' as const }) };
  element.textStyle = { ...run, ...body, resolvedBodyProperties: body, resolvedParagraphGeometry: { ...run }, inheritedRunStyle: run, authoredRunStyle: {} };
}

/** 부품은 빈 글 상자를 13.5pt 로 한가운데에 넣는다. 18pt 로, 가운데의 안내 글과 겹치지 않게 아래쪽에 넣는다. */
export function easeText(before: readonly PptxElement[], after: readonly PptxElement[], height: number): PptxElement[] | undefined {
  const old = new Set(before.map(({ id }) => id));
  const fresh = (element: PptxElement) => element.type === 'text' && element.id.startsWith('txt_') && !old.has(element.id) && !element.text;
  if (after.length !== before.length + 1 || !after.some(fresh)) return undefined;
  return after.map((element) => (fresh(element) && 'textStyle' in element ? { ...element, y: Math.round(height * 0.78), height: 48, textStyle: { ...element.textStyle, fontSize: 24 } } : element) as PptxElement);
}

/** 첫 줄이 제목인 빈 표. 색은 문서의 색을 따르는 표 모양에 맡긴다. */
export function blankTable(columns: number, rows: number, width: number, height: number): PptxElement {
  const [w, line] = [Math.round(width * 0.7), 40];
  return {
    type: 'table',
    id: `table-${crypto.randomUUID()}`,
    name: '표',
    x: Math.round((width - w) / 2),
    y: Math.round((height - line * rows) / 2),
    width: w,
    height: line * rows,
    tableData: {
      rows: Array.from({ length: rows }, () => ({ height: line, cells: Array.from({ length: columns }, () => ({ text: '' })) })),
      columnWidths: Array.from({ length: columns }, () => 1 / columns),
      firstRowHeader: true,
      bandedRows: true,
      tableStyleId: '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}',
    },
  };
}

/**
 * 부품이 적은 슬라이드를 다듬는다.
 * - 고른 한글 글꼴을 영문 자리에만 적으므로 한글 자리에도 적는다. 그러지 않으면 PowerPoint 에서 한글의 모양이 바뀌지 않는다.
 *   처음부터 그렇게 적혀 있던 짝(known)은 만든 사람이 정한 것이므로 둔다.
 * - 새로 쓴 한글에 영어라고 적으므로 한국어로 고친다. 그러지 않으면 맞춤법 밑줄이 그어진다.
 * - 비어 있는 자리에 빈 글을 적으므로 지운다. 문단만 있어야 안내 글이 보이는 빈 자리로 다룬다.
 * - 왼쪽에서 쓴다는 표시(a:rtl)는 본래 그러하므로 지운다. 오래된 PowerPoint 는 모르는 표시다.
 */
export function tidySlide(xml: string, known: ReadonlySet<string> = new Set()): string {
  const parsed = new DOMParser().parseFromString(xml, 'application/xml');
  let changed = false;
  for (const latin of parsed.getElementsByTagNameNS(DRAWING, 'latin')) {
    const font = latin.getAttribute('typeface') ?? '';
    const own = latin.parentElement!;
    if (!isKorean(font) || !/^(?:rPr|endParaRPr)$/.test(own.localName) || known.has(pairOf(latin))) continue;
    const old = eaOf(latin);
    if (old?.getAttribute('typeface') === font) continue;
    const made = old ?? parsed.createElementNS(DRAWING, 'a:ea');
    made.setAttribute('typeface', font);
    if (!old) latin.after(made);
    changed = true;
  }
  for (const run of parsed.getElementsByTagNameNS(DRAWING, 'r')) {
    const look = [...run.children].find(({ localName }) => localName === 'rPr');
    if (look?.getAttribute('lang') !== 'en-US' || look.hasAttribute('altLang') || !/[가-힣]/.test(run.textContent!) || known.has(wordsOf(run))) continue;
    look.setAttribute('lang', 'ko-KR');
    changed = true;
  }
  for (const side of [...parsed.getElementsByTagNameNS(DRAWING, 'rtl')]) {
    if (side.getAttribute('val') !== '0') continue;
    side.remove();
    changed = true;
  }
  for (const run of [...parsed.getElementsByTagNameNS(DRAWING, 'r')]) {
    const line = run.parentElement!;
    if (run.textContent || line.localName !== 'p' || [...line.children].some((each) => each !== run && each.localName !== 'pPr')) continue;
    const look = [...run.children].find(({ localName }) => localName === 'rPr');
    const end = parsed.createElementNS(DRAWING, 'a:endParaRPr');
    for (const { name, value } of look?.attributes ?? []) end.setAttribute(name, value);
    end.append(...(look?.children ?? []));
    run.replaceWith(end);
    changed = true;
  }
  return changed ? new XMLSerializer().serializeToString(parsed) : xml;
}

const eaOf = (latin: Element): Element | undefined => [...latin.parentElement!.children].find(({ localName }) => localName === 'ea');
const pairOf = (latin: Element): string => `${latin.getAttribute('typeface')}\n${eaOf(latin)?.getAttribute('typeface') ?? ''}`;

const wordsOf = (run: Element): string => `\n\n${run.textContent}`;

/** 문서에 처음부터 있던 영문과 한글 글꼴의 짝, 그리고 한글로 쓴 글 */
export async function fontPairs(data: ArrayBuffer | Uint8Array): Promise<Set<string>> {
  const zip = await JSZip.loadAsync(data);
  const pairs = new Set<string>();
  for (const name of Object.keys(zip.files).filter((each) => SLIDE.test(each))) {
    const xml = await zip.file(name)!.async('string');
    if (!/latin|en-US/.test(xml)) continue;
    const parsed = new DOMParser().parseFromString(xml, 'application/xml');
    for (const latin of parsed.getElementsByTagNameNS(DRAWING, 'latin')) pairs.add(pairOf(latin));
    for (const run of parsed.getElementsByTagNameNS(DRAWING, 'r')) if (/[가-힣]/.test(run.textContent!)) pairs.add(wordsOf(run));
  }
  return pairs;
}

export async function tidyDeck(data: Uint8Array, known: ReadonlySet<string>): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(data);
  let changed = false;
  for (const name of Object.keys(zip.files)) {
    if (!SLIDE.test(name)) continue;
    const xml = await zip.file(name)!.async('string');
    const next = tidySlide(xml, known);
    if (next === xml) continue;
    zip.file(name, next, { createFolders: false });
    changed = true;
  }
  // 넣은 슬라이드를 되돌리면 부품이 목록에 없는 파일의 이름을 남기는 일이 있다.
  const types = await zip.file(TYPES)!.async('string');
  const kept = types.replace(/<Override\b[^>]*?PartName="\/([^"]+)"[^>]*?(?:\/>|>\s*<\/Override>)/g, (line, name) => (zip.file(name) || zip.file(decodeURI(name)) ? line : ''));
  if (kept !== types) {
    zip.file(TYPES, kept, { createFolders: false });
    changed = true;
  }
  return changed ? zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }) : data;
}
