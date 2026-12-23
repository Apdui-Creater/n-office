import { concatTransformationMatrix, drawObject, PDFDocument, popGraphicsState, pushGraphicsState } from '@cantoo/pdf-lib';
import type { Size } from '../images/edit.ts';
import { place, type Paper } from './paper.ts';

export interface PhotoPage {
  data: ArrayBuffer;
  kind: 'jpg' | 'png';
  /** 눈에 보이는 방향의 크기 */
  size: Size;
  /** 페이지를 그림으로 바꾼 것이면 그 페이지의 크기(pt). 용지를 따르지 않고 꽉 채운다. */
  sheet?: Size;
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

/** 사진 한 장을 한 페이지로. JPG 는 다시 압축하지 않되, 찍은 곳과 기기 정보는 빼고 넣는다. */
export async function photoPdf(photos: PhotoPage[], paper: Paper): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  for (const { data, kind, size, sheet } of photos) {
    const image = kind === 'jpg' ? await doc.embedJpg(withoutInfo(new Uint8Array(data))) : await doc.embedPng(data);
    const { width, height, x, y, w, h } = sheet ? { ...sheet, x: 0, y: 0, w: sheet.width, h: sheet.height } : place(size, paper);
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

/** 파일을 이루는 조각들. 그림 자료는 앞 조각(SOS)에 붙이고, 그림이 끝나는 표시(EOI)까지만 본다. */
function* segments(jpg: Uint8Array): Generator<{ marker: number; start: number; end: number }> {
  for (let at = 2; at + 2 <= jpg.length && jpg[at] === 0xff; ) {
    const marker = jpg[at + 1];
    if (marker === 0xff) {
      at++; // 사이를 채운 바이트
      continue;
    }
    if (marker === 0xd9) return yield { marker, start: at, end: at + 2 };
    let end = at + 2 + (jpg[at + 2] << 8) + jpg[at + 3];
    // 그림 자료 안의 FF 뒤에는 00 이나 되돌이 표시(D0~D7)만 온다. 여러 번 나눠 담은 사진은 이 조각이 되풀이된다.
    if (marker === 0xda) while (end < jpg.length && !(jpg[end] === 0xff && jpg[end + 1] !== 0 && !(jpg[end + 1] >= 0xd0 && jpg[end + 1] <= 0xd7))) end++;
    yield { marker, start: at, end };
    at = end;
  }
}

/** 찍은 곳, 기기, 설명이 적힌 조각(EXIF, XMP, IPTC, 주석)과, 그림 뒤에 붙은 것(모션 포토의 영상 등)을 뺀다. 색 정보는 남긴다. */
export function withoutInfo(jpg: Uint8Array): Uint8Array {
  const kept: Uint8Array[] = [];
  let from = 0;
  let last = jpg.length;
  for (const { marker, start, end } of segments(jpg)) {
    if (marker === 0xd9) last = end;
    if (marker !== 0xe1 && marker !== 0xed && marker !== 0xfe) continue;
    kept.push(jpg.subarray(from, start));
    from = end;
  }
  kept.push(jpg.subarray(from, last));
  const made = new Uint8Array(kept.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of kept) {
    made.set(part, at);
    at += part.length;
  }
  return made;
}

/** 휴대폰 사진에 적힌 방향. 없거나 읽지 못하면 1 */
export function orientationOf(jpg: Uint8Array): number {
  const view = new DataView(jpg.buffer, jpg.byteOffset, jpg.byteLength);
  try {
    for (const { marker, start: at } of segments(jpg)) {
      if (marker !== 0xe1 || view.getUint32(at + 4) !== 0x45786966) continue; // 'Exif'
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
