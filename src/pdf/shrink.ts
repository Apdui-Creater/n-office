import { decodePDFRawStream, PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, type PDFContext, type PDFObject } from '@cantoo/pdf-lib';

export type Level = 'light' | 'normal' | 'strong';

/** 긴 변의 픽셀 수와 JPG 화질. A4 를 꽉 채운 사진이면 차례로 220, 150, 96dpi 쯤이다. */
export const LEVELS: Record<Level, { side: number; quality: number }> = {
  light: { side: 2560, quality: 0.8 },
  normal: { side: 1754, quality: 0.7 },
  strong: { side: 1120, quality: 0.5 },
};

/** 풀어 놓은 그림. rgba 는 한 점에 네 칸이다. */
export type Pixels = { jpg: Uint8Array } | { rgba: Uint8ClampedArray<ArrayBuffer>; width: number; height: number };
/** 긴 변이 side 를 넘지 않는 JPG 로 다시 만든다. */
export type Encode = (pixels: Pixels, side: number, quality: number) => Promise<{ data: Uint8Array; width: number; height: number }>;

const N = (name: string) => PDFName.of(name);
/** 이보다 작은 그림은 줄여도 얻는 것이 없다. */
const SMALL = 8 * 1024;

/** 문서 안의 사진을 다시 줄여 담는다. 글과 선은 건드리지 않는다. 다시 만든 것이 더 크거나 다룰 수 없는 그림은 그대로 둔다. */
export async function shrink(context: PDFContext, level: Level, encode: Encode): Promise<void> {
  const { side, quality } = LEVELS[level];
  const objects = context.enumerateIndirectObjects();
  // 투명한 정도를 적은 그림은 색이 아니라서 JPG 로 바꾸면 가장자리가 지저분해진다.
  const masks = new Set<PDFObject>();
  for (const [, object] of objects) {
    if (!(object instanceof PDFStream)) continue;
    for (const key of ['SMask', 'Mask']) {
      const mask = object.dict.get(N(key));
      if (mask instanceof PDFRef) masks.add(mask);
    }
  }
  for (const [ref, object] of objects) {
    if (!(object instanceof PDFRawStream) || masks.has(ref) || object.dict.lookup(N('Subtype')) !== N('Image')) continue;
    if (object.contents.length < SMALL) continue;
    try {
      const pixels = read(object, context);
      if (!pixels) continue;
      const made = await encode(pixels, side, quality);
      if (made.data.length > object.contents.length * 0.9) continue;
      context.assign(ref, PDFRawStream.of(describe(object.dict, made, context), made.data));
    } catch (error) {
      console.warn('줄이지 못한 그림', error); // 그대로 두면 된다
    }
  }
}

/** 새 그림의 설명. 투명도처럼 그림과 따로 적힌 것은 남긴다. */
function describe(old: PDFDict, { data, width, height }: { data: Uint8Array; width: number; height: number }, context: PDFContext): PDFDict {
  const dict = old.clone(context);
  for (const key of ['DecodeParms', 'DP', 'Decode', 'Intent']) dict.delete(N(key));
  dict.set(N('Filter'), N('DCTDecode'));
  dict.set(N('Width'), PDFNumber.of(width));
  dict.set(N('Height'), PDFNumber.of(height));
  dict.set(N('BitsPerComponent'), PDFNumber.of(8));
  dict.set(N('Length'), PDFNumber.of(data.length));
  // 새 JPG 는 늘 세 가지 색이다. 회색 그림이었으면 색 설명도 맞춘다.
  if (channels(old.lookup(N('ColorSpace')), context) === 1) dict.set(N('ColorSpace'), N('DeviceRGB'));
  return dict;
}

const numberIn = (dict: PDFDict, key: string): number | undefined => {
  const value = dict.lookup(N(key));
  return value instanceof PDFNumber ? value.asNumber() : undefined;
};

/** 회색이면 1, RGB 면 3. 그 밖의 색은 바꾸다 달라질 수 있어 다루지 않는다. */
function channels(space: PDFObject | undefined, context: PDFContext): 1 | 3 | undefined {
  if (space === N('DeviceRGB')) return 3;
  if (space === N('DeviceGray')) return 1;
  if (!(space instanceof PDFArray) || space.lookup(0) !== N('ICCBased')) return undefined;
  const profile = context.lookup(space.get(1));
  const count = profile instanceof PDFStream ? numberIn(profile.dict, 'N') : undefined;
  return count === 1 || count === 3 ? count : undefined;
}

function read(image: PDFRawStream, context: PDFContext): Pixels | undefined {
  const { dict } = image;
  const mask = dict.lookup(N('SMask'));
  // 배경색이 미리 섞인 그림과, 어떤 색을 투명으로 치는 그림은 색이 조금만 바뀌어도 어긋난다.
  if (mask instanceof PDFStream && mask.dict.has(N('Matte'))) return undefined;
  if (dict.lookup(N('Mask')) instanceof PDFArray || dict.has(N('Decode')) || dict.lookup(N('ImageMask'))) return undefined;
  const [width, height] = [numberIn(dict, 'Width'), numberIn(dict, 'Height')];
  const count = channels(dict.lookup(N('ColorSpace')), context);
  if (!count || !width || !height || numberIn(dict, 'BitsPerComponent') !== 8) return undefined;
  let filter = dict.lookup(N('Filter'));
  if (filter instanceof PDFArray) filter = filter.size() === 1 ? filter.lookup(0) : undefined;
  let options = dict.lookup(N('DecodeParms'));
  if (options instanceof PDFArray) options = options.lookup(0);
  if (filter === N('DCTDecode')) return options instanceof PDFDict ? undefined : { jpg: image.contents };
  if (filter !== N('FlateDecode')) return undefined;
  let data = decodePDFRawStream(image).decode();
  const predictor = options instanceof PDFDict ? (numberIn(options, 'Predictor') ?? 1) : 1;
  if (predictor >= 10) data = unfilter(data, width * count, count);
  else if (predictor !== 1) return undefined;
  if (data.length < width * height * count) return undefined;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let from = 0, to = 0; to < rgba.length; from += count, to += 4) {
    rgba[to] = data[from];
    rgba[to + 1] = data[count === 3 ? from + 1 : from];
    rgba[to + 2] = data[count === 3 ? from + 2 : from];
    rgba[to + 3] = 255;
  }
  return { rgba, width, height };
}

/** PNG 처럼 이웃한 점과의 차이로 적은 줄을 원래 값으로 되돌린다. */
export function unfilter(data: Uint8Array, row: number, step: number): Uint8Array {
  const rows = Math.floor(data.length / (row + 1));
  const made = new Uint8Array(rows * row);
  for (let y = 0; y < rows; y++) {
    const from = y * (row + 1);
    const to = y * row;
    const kind = data[from];
    for (let x = 0; x < row; x++) {
      const left = x >= step ? made[to + x - step] : 0;
      const up = y ? made[to + x - row] : 0;
      let guess = 0;
      if (kind === 1) guess = left;
      else if (kind === 2) guess = up;
      else if (kind === 3) guess = (left + up) >> 1;
      else if (kind === 4) guess = paeth(left, up, y && x >= step ? made[to + x - row - step] : 0);
      made[to + x] = data[from + 1 + x] + guess;
    }
  }
  return made;
}

function paeth(left: number, up: number, corner: number): number {
  const guess = left + up - corner;
  const a = Math.abs(guess - left);
  const b = Math.abs(guess - up);
  const c = Math.abs(guess - corner);
  return a <= b && a <= c ? left : b <= c ? up : corner;
}
