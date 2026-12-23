import {
  concatTransformationMatrix, decodePDFRawStream, drawObject, PDFArray, PDFDocument, PDFName, PDFPage, PDFRawStream, popGraphicsState, pushGraphicsState, setGraphicsState, StandardFonts,
  beginText, endText, rgb, setFillingColor, setFontAndSize, setTextMatrix, showText,
  type PDFOperator,
} from '@cantoo/pdf-lib';
import { markSpots, type Rect, type Size } from '../images/edit.ts';
import { fillForm, type Answers } from './answers.ts';
import type { Layer } from '../ocr/scan.ts';
import { drawHidden } from './hidden.ts';
import { lettersFor } from './letters.ts';
import { drawMarks, type Placed } from './marks.ts';
import { shrink, type Encode, type Level } from './shrink.ts';

/** 워터마크. 글도 그림으로 만들어 넣으므로 어느 글꼴이든 쓸 수 있다. */
export interface Stamp {
  png: ArrayBuffer;
  /** 페이지의 짧은 변에 대한 크기 */
  width: number;
  height: number;
  /** 0~1 */
  opacity: number;
  /** 3×3 칸에서의 자리. tile 이면 전체에 되풀이한다. */
  place: number | 'tile';
}

export interface Numbers {
  /** 페이지마다 적을 글. 빈 글이면 적지 않는다. */
  texts: string[];
  /** 3×3 칸에서의 자리 */
  place: number;
  /** pt */
  size: number;
}

/** 모은 페이지에 마지막으로 할 일. 압축, 여백 자르기, 워터마크, 페이지 번호, 표시, 양식, 암호 차례로 한다. */
export interface Finish {
  /** 페이지마다 남길 자리. 보이는 방향에서의 비율이다. */
  trims?: (Rect | undefined)[];
  stamp?: Stamp;
  numbers?: Numbers;
  compress?: Level;
  /** 페이지마다 얹을 표시 */
  marks?: Placed[][];
  /** 양식에 적은 값 */
  answers?: Answers;
  /** 스캔한 페이지마다 읽어 낸 글 */
  read?: (Layer | undefined)[];
  /** 새 파일을 여는 데 쓸 암호 */
  secret?: string;
}

/** 바깥에서 가져오는 것. 시험에서는 다른 것으로 바꾼다. */
export interface Aids {
  encode?: Encode;
  font?: () => Promise<Uint8Array>;
}

export type Matrix = [number, number, number, number, number, number];

const MM = 72 / 25.4;
/** 페이지 번호와 용지 끝 사이 */
const EDGE = 9 * MM;

/** 보이는 페이지의 크기와, 보이는 페이지의 왼쪽 아래를 0으로 한 자리를 페이지 안의 자리로 옮기는 셈. away 는 그만큼 덜 돌린 방향에서 본다. */
export function view(page: PDFPage, away = 0): Size & { matrix: Matrix } {
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  // 용지 밖으로 나간 자르기 상자는 뷰어가 용지 안으로 줄여 본다.
  const x = Math.max(media.x, crop.x);
  const y = Math.max(media.y, crop.y);
  const w = Math.min(media.x + media.width, crop.x + crop.width) - x;
  const h = Math.min(media.y + media.height, crop.y + crop.height) - y;
  switch ((((page.getRotation().angle - away * 90) % 360) + 360) % 360) {
    case 90:
      return { width: h, height: w, matrix: [0, 1, -1, 0, x + w, y] };
    case 180:
      return { width: w, height: h, matrix: [-1, 0, 0, -1, x + w, y + h] };
    case 270:
      return { width: h, height: w, matrix: [0, -1, 1, 0, x, y + h] };
    default:
      return { width: w, height: h, matrix: [1, 0, 0, 1, x, y] };
  }
}

/** 보이는 페이지에서 글 한 줄의 왼쪽 위 자리. 화면의 작은 그림도 같은 셈을 쓴다. */
export function numberSpot(place: number, page: Size, text: Size): { x: number; y: number } {
  const edge = Math.min(EDGE, page.width / 8, page.height / 8);
  const along = (step: number, room: number, own: number) => [edge, (room - own) / 2, room - own - edge][step];
  return { x: along(place % 3, page.width, text.width), y: along(Math.floor(place / 3), page.height, text.height) };
}

/** 보이는 페이지에서 워터마크가 놓일 자리 */
export function stampSpots({ width, height, place }: Pick<Stamp, 'width' | 'height' | 'place'>, page: Size): Rect[] {
  const short = Math.min(page.width, page.height);
  const [w, h] = [width * short, height * short];
  return markSpots(place, page, { width: w, height: h }).map(({ x, y }) => ({ x, y, w, h }));
}

export async function finish(doc: PDFDocument, { trims, stamp, numbers, compress, marks, answers, read, secret }: Finish, { encode, font }: Aids = {}): Promise<void> {
  // 새로 얹는 것까지 줄이지 않도록 먼저 한다.
  if (compress && encode) await shrink(doc.context, compress, encode);
  const pages = doc.getPages();
  for (const [i, page] of pages.entries()) if (trims?.[i]) trim(page, trims[i]);
  if (stamp || numbers || marks || read) for (const page of pages) balance(page);
  if (stamp) await drawStamp(doc, pages, stamp);
  if (numbers) await drawNumbers(doc, pages, numbers);
  const letters = lettersFor(doc, font ?? (() => Promise.reject(new Error('글꼴이 없음'))));
  if (marks) for (const [i, page] of pages.entries()) await drawMarks(doc, page, marks[i], letters);
  for (const [i, page] of pages.entries()) if (read?.[i]?.readings.length) drawHidden(page, read[i], await letters());
  if (answers) await fillForm(doc, answers, letters);
  if (secret) lock(doc, secret);
}

/** 여는 암호만 건다. 인쇄와 복사는 막지 않는다. */
function lock(doc: PDFDocument, secret: string): void {
  doc.encrypt({
    userPassword: secret,
    ownerPassword: secret,
    permissions: { printing: 'highResolution', modifying: true, copying: true, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: true },
  });
}

function trim(page: PDFPage, { x, y, w, h }: Rect): void {
  const { width, height, matrix: [a, b, c, d, e, f] } = view(page);
  const place = (u: number, v: number) => [a * u + c * v + e, b * u + d * v + f];
  const [x1, y1] = place(x * width, (1 - y - h) * height);
  const [x2, y2] = place((x + w) * width, (1 - y) * height);
  page.setCropBox(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
}

/** 내용에서 상태를 담아 둔 수(q)와 되돌린 수(Q)의 차이. least 는 담아 둔 것보다 더 되돌린 만큼, last 는 끝까지 되돌리지 않은 만큼이다. */
export function depthOf(content: string): { least: number; last: number } {
  let [least, depth] = [0, 0];
  // 글, 주석, 그림 자료 속의 글자는 명령이 아니므로 통째로 건너뛴다.
  const tokens = /%[^\r\n]*|<<|>>|<[^>]*>|\bID\s[^]*?\sEI(?=\s|$)|[^\s()<>[\]{}/%]+|\/[^\s()<>[\]{}/%]*|[^]/g;
  for (let found = tokens.exec(content); found; found = tokens.exec(content)) {
    const [token] = found;
    if (token[0] === '(') {
      // 괄호가 겹친 글은 짝이 맞을 때까지 한 글자씩 본다.
      let inside = 1;
      let at = found.index + 1;
      for (; at < content.length && inside; at++) {
        if (content[at] === '\\') at++;
        else if (content[at] === '(') inside++;
        else if (content[at] === ')') inside--;
      }
      tokens.lastIndex = at;
    } else if (token === 'q') depth++;
    else if (token === 'Q') least = Math.min(least, --depth);
  }
  return { least: Math.abs(least), last: depth - least };
}

const partsOf = (page: PDFPage) => {
  const contents = page.node.Contents();
  if (!contents) return [];
  return contents instanceof PDFArray ? contents.asArray() : [page.node.get(PDFName.of('Contents'))!];
};

/** 페이지를 그리는 명령. 읽지 못하면 던진다. */
export function contentOf(page: PDFPage): string {
  let text = '';
  for (const part of partsOf(page)) {
    const stream = page.doc.context.lookup(part);
    if (stream instanceof PDFRawStream) text += `${new TextDecoder('latin1').decode(decodePDFRawStream(stream).decode())}\n`;
  }
  return text;
}

/** 상태를 되돌리지 않고 끝난 페이지에서는 새로 얹는 것의 크기와 자리가 틀어진다. 모자란 만큼 채운다. */
function balance(page: PDFPage): void {
  const { context } = page.doc;
  let text;
  try {
    text = contentOf(page);
  } catch {
    return; // 읽지 못하는 내용은 화면에도 나오지 않는다
  }
  const { least, last } = depthOf(text);
  if (!least && !last) return;
  const more = (mark: string, count: number) => (count ? [context.register(context.stream(`\n${mark.repeat(count)}`))] : []);
  page.node.set(PDFName.of('Contents'), context.obj([...more('q ', least), ...partsOf(page), ...more('Q ', last)]));
}

/** 앞 내용이 바꿔 둔 상태에 흔들리지 않도록 그 내용은 pdf-lib 가 따로 감싼다. */
function draw(page: PDFPage, matrix: Matrix, operators: PDFOperator[]): void {
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...matrix), ...operators, popGraphicsState());
}

async function drawStamp(doc: PDFDocument, pages: PDFPage[], stamp: Stamp): Promise<void> {
  const image = await doc.embedPng(stamp.png);
  const state = doc.context.register(doc.context.obj({ Type: 'ExtGState', ca: stamp.opacity, CA: stamp.opacity }));
  for (const page of pages) {
    const { matrix, ...size } = view(page);
    const name = page.node.newXObject('Stamp', image.ref);
    draw(page, matrix, [
      setGraphicsState(page.node.newExtGState('Stamp', state)),
      ...stampSpots(stamp, size).flatMap(({ x, y, w, h }) => [
        pushGraphicsState(),
        concatTransformationMatrix(w, 0, 0, h, x, size.height - y - h),
        drawObject(name),
        popGraphicsState(),
      ]),
    ]);
  }
}

async function drawNumbers(doc: PDFDocument, pages: PDFPage[], { texts, place, size }: Numbers): Promise<void> {
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const [i, page] of pages.entries()) {
    const text = texts[i];
    if (!text) continue;
    const { matrix, ...room } = view(page);
    const { x, y } = numberSpot(place, room, { width: font.widthOfTextAtSize(text, size), height: size });
    draw(page, matrix, [
      beginText(),
      setFillingColor(rgb(0.2, 0.2, 0.2)),
      setFontAndSize(page.node.newFontDictionary('Number', font.ref), size),
      // 글자는 밑줄 자리에서 시작한다.
      setTextMatrix(1, 0, 0, 1, x, room.height - y - size * 0.8),
      showText(font.encodeText(text)),
      endText(),
    ]);
  }
}
