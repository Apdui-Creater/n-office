import type { ImageKind } from '../detect.ts';
import { element } from '../dom.ts';
import { DocumentError } from '../errors.ts';
import { MIME } from '../images/photo.ts';
import { Tiff } from '../images/tiff.ts';
import type { Engine, PageSize } from './types.ts';

const NO_TEXT = { text: '', boxes: () => [] };
const broken = () => new DocumentError('사진을 열 수 없습니다', '파일이 손상됐거나 아직 지원하지 않는 방식으로 만들어졌습니다.');

/** 사진 한 장을 한 페이지짜리 문서로 다룬다. 여러 페이지가 든 TIFF 는 여러 페이지가 된다. */
export async function openPhoto(data: ArrayBuffer, kind: ImageKind): Promise<Engine> {
  const { pages, render, close } = kind === 'tiff' ? await fromTiff(data) : await fromPicture(new Blob([data], { type: MIME[kind] }));
  return { pages, complete: true, limits: [], render, text: async () => NO_TEXT, outline: async () => [], close };
}

type Drawn = Pick<Engine, 'pages' | 'render' | 'close'>;

async function fromPicture(blob: Blob): Promise<Drawn> {
  const url = URL.createObjectURL(blob);
  const picture = () => element('img', { src: url, alt: '', draggable: false, className: 'photo-page' });
  const first = picture();
  await first.decode().catch(() => {
    URL.revokeObjectURL(url);
    throw broken();
  });
  return {
    // 크기를 적지 않은 SVG 는 0 이다.
    pages: [{ width: first.naturalWidth || 300, height: first.naturalHeight || 300 }],
    async render(_, host) {
      const image = picture();
      await image.decode();
      host.replaceChildren(image);
      return () => image.remove();
    },
    close: () => URL.revokeObjectURL(url),
  };
}

async function fromTiff(data: ArrayBuffer): Promise<Drawn> {
  let tiff: Tiff;
  const pages: PageSize[] = [];
  try {
    tiff = new Tiff(data);
    for (let page = 0; page < tiff.count; page++) {
      const image = await tiff.decode(page);
      pages.push({ width: image.width, height: image.height });
      image.close();
    }
  } catch (error) {
    console.error(error);
    throw broken();
  }
  return {
    pages,
    async render(page, host) {
      const image = await tiff.decode(page);
      const canvas = element('canvas', { width: image.width, height: image.height, className: 'photo-page' });
      canvas.getContext('bitmaprenderer')!.transferFromImageBitmap(image);
      host.replaceChildren(canvas);
      return () => canvas.remove();
    },
    close() {},
  };
}
