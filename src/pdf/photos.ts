import { concatTransformationMatrix, drawObject, PDFDocument, popGraphicsState, pushGraphicsState } from '@cantoo/pdf-lib';
import type { Size } from '../images/edit.ts';
import { place, type Paper } from './paper.ts';

export interface PhotoPage {
  data: ArrayBuffer;
  kind: 'jpg' | 'png';
  /** 눈에 보이는 방향의 크기 */
  size: Size;
}

type Matrix = [number, number, number, number, number, number];
/** 사진에 적힌 방향(1~8)대로 놓는 법. PDF 는 이 표시를 읽지 않아 직접 돌려 놓는다. */
const WAYS: Matrix[] = [
  [1, 0, 0, 1, 0, 0],
  [-1, 0, 0, 1, 1, 0],
  [-1, 0, 0, -1, 1, 1],
  [1, 0, 0, -1, 0, 1],
  [0, -1, -1, 0, 1, 1],
  [0, -1, 1, 0, 0, 1],
  [0, 1, 1, 0, 0, 0],
  [0, 1, -1, 0, 1, 0],
];

/** 사진 한 장을 한 쪽으로. JPG 는 다시 압축하지 않고 그대로 넣는다. */
export async function photoPdf(photos: PhotoPage[], paper: Paper): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  for (const { data, kind, size } of photos) {
    const image = kind === 'jpg' ? await doc.embedJpg(data) : await doc.embedPng(data);
    const { width, height, x, y, w, h } = place(size, paper);
    const page = doc.addPage([width, height]);
    const name = page.node.newXObject('Photo', image.ref);
    const [a, b, c, d, e, f] = WAYS[(kind === 'jpg' ? orientationOf(new Uint8Array(data)) : 1) - 1];
    page.pushOperators(
      pushGraphicsState(),
      concatTransformationMatrix(w, 0, 0, h, x, height - y - h),
      concatTransformationMatrix(a, b, c, d, e, f),
      drawObject(name),
      popGraphicsState(),
    );
    await image.embed(); // 바로 넣어, 푼 그림을 모두 들고 있지 않게 한다
  }
  const made = await doc.save({ addDefaultPage: false });
  return made.slice().buffer;
}

/** 휴대폰 사진에 적힌 방향. 없거나 읽지 못하면 1 */
export function orientationOf(jpg: Uint8Array): number {
  const view = new DataView(jpg.buffer, jpg.byteOffset, jpg.byteLength);
  try {
    for (let at = 2; view.getUint8(at) === 0xff && view.getUint8(at + 1) !== 0xda; at += 2 + view.getUint16(at + 2)) {
      if (view.getUint8(at + 1) !== 0xe1 || view.getUint32(at + 4) !== 0x45786966) continue; // 'Exif'
      const start = at + 10;
      const little = view.getUint16(start) === 0x4949;
      const list = start + view.getUint32(start + 4, little);
      for (let i = 0; i < view.getUint16(list, little); i++) {
        const entry = list + 2 + i * 12;
        if (view.getUint16(entry, little) !== 0x0112) continue;
        const way = view.getUint16(entry + 8, little);
        return way >= 1 && way <= 8 ? way : 1;
      }
    }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error; // 중간에 잘린 파일
  }
  return 1;
}
