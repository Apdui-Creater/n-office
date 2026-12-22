import type { Paper } from './paper.ts';
import { photoPdf, type PhotoPage } from './photos.ts';
import { assemble, openSource, type Loss, type PageRef, type Source } from './assemble.ts';

export interface SourceFile {
  id: number;
  name: string;
  password: string;
  /** 화면에서 센 쪽 수. 다르면 그사이 파일이 바뀐 것이다. */
  pages: number;
  /** PDF 의 내용, 또는 한 쪽씩 만들 사진 */
  data: ArrayBuffer | PhotoPage[];
  paper: Paper;
}

export type Job = { open: SourceFile } | { make: PageRef[] };
export type Answer = { opened: true } | { data: ArrayBuffer; losses: Loss[] } | { problem: string };

/** 번호는 화면이 정한 파일 번호다. */
const sources: Source[] = [];

async function run(job: Job): Promise<Answer> {
  if ('open' in job) {
    const { id, name, password, pages, data, paper } = job.open;
    try {
      sources[id] = await openSource(Array.isArray(data) ? await photoPdf(data, paper) : data, name, password);
    } catch (error) {
      console.error(error);
      return { problem: `${name}: 손상됐거나 지원하지 않는 방식으로 만든 파일입니다` };
    }
    if (sources[id].doc.getPageCount() !== pages) return { problem: `${name}: 쪽 수가 맞지 않습니다. 파일을 빼고 다시 추가해 주세요` };
    return { opened: true };
  }
  const { data, losses } = await assemble(sources, job.make);
  return { data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), losses };
}

self.onmessage = async ({ data }: MessageEvent<Job>) => {
  const answer = await run(data).catch((error): Answer => (console.error(error), { problem: 'PDF를 만들지 못했습니다' }));
  self.postMessage(answer, { transfer: 'data' in answer ? [answer.data] : [] });
};
