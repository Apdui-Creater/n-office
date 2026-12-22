import init, { HwpDocument } from '@rhwp/core';
import wasmUrl from '@rhwp/core/rhwp_bg.wasm?url';
import { writeDocx } from './docx.ts';
import { readHwpx } from './hwpx.ts';
import { writeMarkdown } from './markdown.ts';
import type { Writing } from './model.ts';

/** 한글 문서, 또는 PDF 에서 이미 꺼낸 글 */
export type WordJob = ({ data: ArrayBuffer; zipped: boolean } | { writing: Writing }) & { as: 'docx' | 'md' };
export type WordReply = { data: ArrayBuffer; notes: string[] } | { failed: string };

declare const self: Worker;

const measure = new OffscreenCanvas(1, 1).getContext('2d')!;
(globalThis as Record<string, unknown>).measureTextWidth = (font: string, text: string) => {
  measure.font = font;
  return measure.measureText(text).width;
};

/** HWP 는 엔진이 HWPX 로 풀어 준다. */
async function unpack(data: ArrayBuffer): Promise<{ data: Uint8Array; lost: boolean }> {
  await init({ module_or_path: wasmUrl });
  const doc = new HwpDocument(new Uint8Array(data));
  try {
    const made = doc.exportHwpxWithReport();
    return { data: made.takeBytes(), lost: JSON.parse(made.contentLoss()).count > 0 };
  } finally {
    doc.free();
  }
}

self.onmessage = async ({ data: job }: MessageEvent<WordJob>) => {
  try {
    let writing: Writing;
    let lost = false;
    if ('writing' in job) writing = job.writing;
    else if (job.zipped) writing = await readHwpx(job.data);
    else {
      const made = await unpack(job.data);
      lost = made.lost;
      writing = await readHwpx(made.data);
    }
    const made = job.as === 'md' ? writeMarkdown(writing) : { data: await writeDocx(writing), notes: writing.notes };
    const { buffer } = ('text' in made ? new TextEncoder().encode(made.text) : made.data) as Uint8Array<ArrayBuffer>;
    const notes = [...made.notes, ...(lost ? ['일부 내용은 옮기지 못함'] : [])];
    self.postMessage({ data: buffer, notes } satisfies WordReply, [buffer]);
  } catch (error) {
    console.error(error);
    self.postMessage({ failed: String(error) } satisfies WordReply);
  }
};
