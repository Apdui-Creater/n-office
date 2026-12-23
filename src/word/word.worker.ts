import init, { HwpDocument } from '@rhwp/core';
import wasmUrl from '@rhwp/core/rhwp_bg.wasm?url';
import { NoRedline, redline } from '../compare/redline.ts';
import { writeDocx } from './docx.ts';
import { readHwpx } from './hwpx.ts';
import { writeMarkdown } from './markdown.ts';
import type { Writing } from './model.ts';

/** 한글 문서, PDF 에서 이미 꺼낸 글, 또는 달라진 글을 표시할 두 Word 문서 */
export type WordJob = (({ data: ArrayBuffer; zipped: boolean; password?: string } | { writing: Writing }) & { as: 'docx' | 'md' }) | { before: ArrayBuffer; after: ArrayBuffer; date: string };
/** refused 는 고장이 아니라 만들지 않는 까닭이다. */
export type WordReply = { data: ArrayBuffer; notes: string[]; count?: number } | { failed: string; refused?: boolean };

declare const self: Worker;

const measure = new OffscreenCanvas(1, 1).getContext('2d')!;
(globalThis as Record<string, unknown>).measureTextWidth = (font: string, text: string) => {
  measure.font = font;
  return measure.measureText(text).width;
};

/** HWP 와 암호가 걸린 HWPX 는 엔진이 HWPX 로 풀어 준다. */
async function unpack(data: ArrayBuffer, password = ''): Promise<{ data: Uint8Array; lost: boolean }> {
  await init({ module_or_path: wasmUrl });
  const bytes = new Uint8Array(data);
  const doc = password ? HwpDocument.openWithPassword(bytes, password) : new HwpDocument(bytes);
  try {
    const made = doc.exportHwpxWithReport();
    return { data: made.takeBytes(), lost: JSON.parse(made.contentLoss()).count > 0 };
  } finally {
    doc.free();
  }
}

self.onmessage = async ({ data: job }: MessageEvent<WordJob>) => {
  try {
    if ('before' in job) {
      const { data, count, notes } = await redline(job.before, job.after, job.date);
      const { buffer } = data as Uint8Array<ArrayBuffer>;
      return self.postMessage({ data: buffer, notes, count } satisfies WordReply, [buffer]);
    }
    let writing: Writing;
    let lost = false;
    if ('writing' in job) writing = job.writing;
    else if (job.zipped && !job.password) writing = await readHwpx(job.data);
    else {
      const made = await unpack(job.data, job.password);
      lost = made.lost;
      writing = await readHwpx(made.data);
    }
    const made = job.as === 'md' ? writeMarkdown(writing) : { data: await writeDocx(writing), notes: writing.notes };
    const { buffer } = ('text' in made ? new TextEncoder().encode(made.text) : made.data) as Uint8Array<ArrayBuffer>;
    const notes = [...made.notes, ...(lost ? ['일부 내용은 옮기지 못함'] : [])];
    self.postMessage({ data: buffer, notes } satisfies WordReply, [buffer]);
  } catch (error) {
    const refused = error instanceof NoRedline;
    if (!refused) console.error(error);
    self.postMessage({ failed: refused ? error.message : String(error), refused } satisfies WordReply);
  }
};
