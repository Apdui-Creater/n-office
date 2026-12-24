import {
  beginText, concatTransformationMatrix, drawObject, endText, fill, PDFArray, PDFHexString, PDFName, PDFString, rectangle, rgb, setFillingColor, setFontAndSize,
  setGraphicsState, setTextMatrix, showText,
  type PDFDocument, type PDFOperator, type PDFPage, type PDFRef,
} from '@cantoo/pdf-lib';
import type { Rect } from '../images/edit.ts';
import { view, type Matrix } from './finish.ts';
import type { Letters } from './letters.ts';

/** 페이지에 얹는 것. cover 는 가리기에서만 쓴다. */
export type MarkKind = 'light' | 'text' | 'memo' | 'image' | 'cover';

export interface Mark {
  id: number;
  /** 어느 페이지인가. 화면이 정한 이름이다. */
  on: string;
  kind: MarkKind;
  /** 얹을 때 페이지가 보이던 방향. 그 뒤에 페이지를 돌리면 함께 돌아간다. */
  turns: number;
  /** 그 방향에서 본 자리. 페이지에 대한 비율이다. */
  rect: Rect;
  text: string;
  color: string;
  /** 글자 크기. pt */
  size: number;
  image?: Blob;
}

/** 새 PDF 의 페이지 하나에 얹을 것 */
export interface Placed extends Pick<Mark, 'kind' | 'rect' | 'text' | 'color' | 'size'> {
  /** 얹은 뒤에 페이지를 오른쪽으로 돌린 횟수 */
  away: number;
  png?: ArrayBuffer;
}

/** 글 상자의 줄 간격과, 줄 위쪽에서 글자 밑줄까지의 거리. 글자 크기에 대한 비율이며 화면과 같은 셈이다. */
export const LINE = 1.4;
/** 글꼴에 적힌 위아래 높이(1.16, 0.288)를 줄 가운데에 놓은 자리 */
export const BASE = (LINE - 1.16 - 0.288) / 2 + 1.16;
/** 메모 그림의 크기. pt */
export const MEMO = 20;

export const colorOf = (color: string) => {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16) / 255);
  return rgb(r, g, b);
};

/** 페이지를 오른쪽으로 돌린 뒤의 자리 */
export function turned({ x, y, w, h }: Rect, times: number): Rect {
  return times ? turned({ x: 1 - y - h, y: x, w: h, h: w }, times - 1) : { x, y, w, h };
}

const N = (name: string) => PDFName.of(name);

export async function drawMarks(doc: PDFDocument, page: PDFPage, marks: Placed[], letters: () => Promise<Letters>): Promise<void> {
  for (const mark of marks) {
    const { matrix, width, height } = view(page, mark.away);
    const [w, h] = [mark.rect.w * width, mark.rect.h * height];
    const [x, top] = [mark.rect.x * width, (1 - mark.rect.y) * height];
    const shape = (box: number[], operators: PDFOperator[], resources: Record<string, unknown> = {}) => shapeOf(page, matrix, box, operators, resources);
    // 글과 그림은 페이지의 내용이 된다. 보는 프로그램에서 찾을 수 있고, 실수로 지워지지 않는다.
    const lay = (made: PDFRef) => page.pushOperators(drawObject(page.node.newXObject('Mark', made)));
    switch (mark.kind) {
      case 'light': {
        const box = boxOf(matrix, x, top - h, w, h);
        const made = shape(box, [setGraphicsState('Look'), setFillingColor(colorOf(mark.color)), rectangle(x, top - h, w, h), fill()], { ExtGState: { Look: { Type: 'ExtGState', BM: 'Multiply' } } });
        annotate(page, 'Highlight', box, made, { QuadPoints: quad(matrix, x, top - h, w, h), C: rgbOf(mark.color), ...(mark.text && { Contents: PDFHexString.fromText(mark.text) }) });
        break;
      }
      case 'memo': {
        const box = boxOf(matrix, x, top - MEMO, MEMO, MEMO);
        annotate(page, 'Text', box, shape(box, memoShape(x, top)), { Name: 'Note', C: rgbOf('#ffd84d'), Contents: PDFHexString.fromText(mark.text) });
        break;
      }
      case 'image': {
        const image = await doc.embedPng(mark.png!);
        const box = boxOf(matrix, x, top - h, w, h);
        lay(shape(box, [concatTransformationMatrix(w, 0, 0, h, x, top - h), drawObject('Picture')], { XObject: { Picture: image.ref } }));
        break;
      }
      case 'text': {
        const { font, check } = await letters();
        check(mark.text);
        const texts = mark.text.split('\n');
        const lines = texts.flatMap((line, i) => [setTextMatrix(1, 0, 0, 1, x, top - mark.size * (LINE * i + BASE)), showText(font.encodeText(line))]);
        const [wide, tall] = [Math.max(...texts.map((line) => font.widthOfTextAtSize(line, mark.size))), texts.length * mark.size * LINE];
        const box = boxOf(matrix, x, top - tall, wide, tall);
        lay(shape(box, [beginText(), setFillingColor(colorOf(mark.color)), setFontAndSize('Letters', mark.size), ...lines, endText()], { Font: { Letters: font.ref } }));
        break;
      }
    }
  }
}

/** 노란 쪽지. 화면의 그림과 같은 모양이다. */
function memoShape(x: number, top: number): PDFOperator[] {
  const line = (n: number) => [rectangle(x + 4, top - 7 - n * 4, n === 2 ? 7 : 12, 1.4), fill()];
  return [setFillingColor(colorOf('#ffd84d')), rectangle(x, top - MEMO, MEMO, MEMO), fill(), setFillingColor(colorOf('#7a5b00')), ...line(0), ...line(1), ...line(2)];
}

const rgbOf = (color: string): number[] => {
  const { red, green, blue } = colorOf(color);
  return [red, green, blue];
};

const at = ([a, b, c, d, e, f]: Matrix, x: number, y: number) => [a * x + c * y + e, b * x + d * y + f];

/** 네 모서리를 왼쪽 위, 오른쪽 위, 왼쪽 아래, 오른쪽 아래 차례로 적는다. 뷰어들이 이 차례로 읽는다. */
const quad = (matrix: Matrix, x: number, y: number, w: number, h: number) => [at(matrix, x, y + h), at(matrix, x + w, y + h), at(matrix, x, y), at(matrix, x + w, y)].flat();

function boxOf(matrix: Matrix, x: number, y: number, w: number, h: number): number[] {
  const [x1, y1] = at(matrix, x, y);
  const [x2, y2] = at(matrix, x + w, y + h);
  return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
}

/** 페이지 안의 자리 그대로 그린 그림. 페이지의 내용으로도, 표시의 모양으로도 쓴다. */
function shapeOf(page: PDFPage, matrix: Matrix, box: number[], operators: PDFOperator[], resources: Record<string, unknown>): PDFRef {
  const { context } = page.doc;
  return context.register(context.formXObject([concatTransformationMatrix(...matrix), ...operators], { BBox: context.obj(box), Resources: context.obj(resources as Record<string, never>) }));
}

/** 다른 프로그램에서도 고치고 지울 수 있는 표시. 모양까지 함께 넣어 어디서나 같게 보인다. */
function annotate(page: PDFPage, kind: string, box: number[], look: PDFRef, more: Record<string, unknown>): void {
  const { context } = page.doc;
  const ref = context.register(context.obj({ Type: 'Annot', Subtype: kind, Rect: box, F: 4, P: page.ref, M: PDFString.fromDate(new Date()), AP: { N: look }, ...(more as Record<string, never>) }));
  const list = page.node.lookup(N('Annots'));
  if (list instanceof PDFArray) list.push(ref);
  else page.node.set(N('Annots'), context.obj([ref]));
}
