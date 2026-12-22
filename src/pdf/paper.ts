import type { Size } from '../images/edit.ts';

/** 사진을 올릴 용지 */
export interface Paper {
  size: 'photo' | 'a4';
  /** auto 는 사진마다 가로세로에 맞춘다. 용지가 사진 크기면 쓰지 않는다. */
  way: 'auto' | 'tall' | 'wide';
  /** mm */
  margin: number;
}

/** 용지와 그 위의 사진 자리. pt 이고, 왼쪽 위가 0이다. */
export interface Placed extends Size {
  x: number;
  y: number;
  w: number;
  h: number;
}

const MM = 72 / 25.4;
const A4: Size = { width: 210 * MM, height: 297 * MM };
/** 화면에서 보는 크기(96dpi)로 친다. */
const PT_PER_PX = 72 / 96;
/** PDF 가 받는 가장 긴 변 */
const MAX = 14400;

export function place(photo: Size, { size, way, margin }: Paper): Placed {
  const gap = margin * MM;
  if (size === 'photo') {
    const scale = Math.min(PT_PER_PX, (MAX - gap * 2) / Math.max(photo.width, photo.height));
    const [w, h] = [photo.width * scale, photo.height * scale];
    return { width: w + gap * 2, height: h + gap * 2, x: gap, y: gap, w, h };
  }
  const wide = way === 'wide' || (way === 'auto' && photo.width > photo.height);
  const { width, height } = wide ? { width: A4.height, height: A4.width } : A4;
  const scale = Math.min((width - gap * 2) / photo.width, (height - gap * 2) / photo.height);
  const [w, h] = [photo.width * scale, photo.height * scale];
  return { width, height, x: (width - w) / 2, y: (height - h) / 2, w, h };
}
