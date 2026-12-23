import { Tiff } from './tiff.ts';

export interface Source {
  /** 사진 파일. SVG 는 화면 쪽에서 그려 넘긴다. */
  source: Blob | ImageBitmap;
  /** 원본 형식 */
  from: string;
  /** 여러 페이지인 TIFF 에서 쓸 페이지. 0부터 */
  page?: number;
}

/** 휴대폰 사진은 돌려 찍은 방향이 파일에 따로 적혀 있다. 화면에 보이는 방향으로 푼다. */
export async function decode({ source, from, page = 0 }: Source): Promise<[image: ImageBitmap, pages: number]> {
  if (source instanceof ImageBitmap) return [source, 1];
  if (from !== 'tiff') return [await createImageBitmap(source, { imageOrientation: 'from-image' }), 1];
  const tiff = new Tiff(await source.arrayBuffer());
  return [await tiff.decode(page), tiff.count];
}
