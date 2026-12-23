import * as UTIF from 'utif2';
import type { Size } from './edit.ts';

/** TIFF 는 화면 엔진이 읽지 못해 직접 푼다. 한 파일에 여러 페이지가 들 수 있다. */
export class Tiff {
  private data: ArrayBuffer;
  private pages: UTIF.IFD[];

  constructor(data: ArrayBuffer) {
    this.data = data;
    // 크기가 없는 항목은 그림이 아니다.
    this.pages = UTIF.decode(data).filter((page) => page.t256 && page.t257);
    if (!this.pages.length) throw new Error('그림이 없는 TIFF');
  }

  get count(): number {
    return this.pages.length;
  }

  decode(index: number): Promise<ImageBitmap> {
    const page = this.pages[index];
    UTIF.decodeImage(this.data, page);
    const { width, height }: Size = page;
    const rgba = UTIF.toRGBA8(page);
    page.data = new Uint8Array(); // 푼 내용은 크므로 들고 있지 않는다
    const { data, ...size } = upright(new Uint32Array(rgba.buffer as ArrayBuffer, rgba.byteOffset, width * height), { width, height }, (page.t274 as number[] | undefined)?.[0]);
    return createImageBitmap(new ImageData(new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), size.width, size.height));
  }
}

/** 스캐너와 카메라는 돌려 찍은 방향을 번호(1~8)로 적어 둔다. 화면에 보일 방향으로 픽셀을 옮긴다. */
export function upright(
  from: Uint32Array<ArrayBuffer>,
  { width, height }: Size,
  orientation = 1,
): Size & { data: Uint32Array<ArrayBuffer> } {
  if (orientation < 2 || orientation > 8) return { data: from, width, height };
  const lying = orientation >= 5;
  const size = lying ? { width: height, height: width } : { width, height };
  const data = new Uint32Array(from.length);
  const right = [2, 3, 6, 7].includes(orientation);
  const bottom = [3, 4, 7, 8].includes(orientation);
  let at = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const across = lying ? y : x;
      const down = lying ? x : y;
      data[(bottom ? size.height - 1 - down : down) * size.width + (right ? size.width - 1 - across : across)] = from[at++];
    }
  }
  return { data, ...size };
}
