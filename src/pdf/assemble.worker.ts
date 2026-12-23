import fontUrl from '@expo-google-fonts/noto-sans-kr/400Regular/NotoSansKR_400Regular.ttf?url';
import { DocumentError } from '../errors.ts';
import type { Heading } from '../outline.ts';
import type { Paper } from './paper.ts';
import { photoPdf, withoutInfo, type PhotoPage } from './photos.ts';
import { finish, type Finish } from './finish.ts';
import type { Encode } from './shrink.ts';
import { assemble, openSource, type Loss, type PageRef, type Source } from './assemble.ts';

export interface SourceFile {
  id: number;
  name: string;
  password: string;
  /** 화면에서 센 페이지 수. 다르면 그사이 파일이 바뀐 것이다. */
  pages: number;
  /** PDF 의 내용, 또는 한 페이지씩 만들 사진 */
  data: ArrayBuffer | PhotoPage[];
  paper: Paper;
  /** 책갈피로 넣을 목차 */
  headings?: Heading[];
  /** 가린 페이지를 대신할 그림 */
  cover?: boolean;
}

export type Job = { open: SourceFile } | { make: PageRef[]; finish?: Finish };
export type Answer = { opened: true } | { data: ArrayBuffer; losses: Loss[] } | { problem: string };

/** 번호는 화면이 정한 파일 번호다. */
const sources: Source[] = [];

async function run(job: Job): Promise<Answer> {
  if ('open' in job) {
    const { id, name, password, pages, data, paper, headings, cover } = job.open;
    try {
      sources[id] = await openSource(Array.isArray(data) ? await photoPdf(data, paper) : data, name, password, headings);
      sources[id].cover = cover;
    } catch (error) {
      console.error(error);
      return { problem: `${name}: 손상됐거나 지원하지 않는 방식으로 만든 파일입니다` };
    }
    if (sources[id].doc.getPageCount() !== pages) return { problem: `${name}: 페이지 수가 맞지 않습니다. 파일을 빼고 다시 추가해 주세요` };
    return { opened: true };
  }
  const { data, losses } = await assemble(sources, job.make, job.finish && ((target) => finish(target, job.finish!, { encode, font })));
  return { data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), losses };
}

/** 글을 적을 때만 읽는다. */
const font = async () => new Uint8Array(await (await fetch(fontUrl)).arrayBuffer());

/** 색은 문서에 적힌 규칙으로 읽으므로 여기서는 값을 바꾸지 않는다. */
const encode: Encode = async (pixels, side, quality) => {
  // 문서는 사진에 적힌 방향을 보지 않는다. 그 표시를 떼어 브라우저도 돌리지 않게 한다.
  const source = 'jpg' in pixels ? new Blob([withoutInfo(pixels.jpg) as Uint8Array<ArrayBuffer>]) : new ImageData(pixels.rgba, pixels.width, pixels.height);
  const image = await createImageBitmap(source, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const scale = Math.min(1, side / Math.max(image.width, image.height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
  const pen = canvas.getContext('2d')!;
  pen.imageSmoothingQuality = 'high';
  pen.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  return { data: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height };
};

self.onmessage = async ({ data }: MessageEvent<Job>) => {
  const answer = await run(data).catch((error): Answer => (console.error(error), { problem: error instanceof DocumentError ? error.title : 'PDF를 만들지 못했습니다' }));
  self.postMessage(answer, { transfer: 'data' in answer ? [answer.data] : [] });
};
