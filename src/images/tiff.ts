import * as UTIF from 'utif2';
import type { Size } from './edit.ts';

/** TIFF 는 화면 엔진이 읽지 못해 직접 푼다. 한 파일에 여러 쪽이 들 수 있다. */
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
    return createImageBitmap(new ImageData(new Uint8ClampedArray(rgba.buffer as ArrayBuffer, rgba.byteOffset, width * height * 4), width, height));
  }
}
