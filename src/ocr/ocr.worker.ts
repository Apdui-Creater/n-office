import { once, openModel } from '../ai/ort.ts';
import type { Photo, Tensor } from '../ai/photo.ts';
import { findLines, readLine, type Found, type Span } from './read.ts';

export type OcrJob = { find: Photo } | { read: Photo[] };
export type OcrReply = { found: Found } | { texts: { text: string; spans: Span[] }[] } | { failed: string };

declare const self: Worker;

const open = async (path: string) => {
  const run = await openModel(path);
  return async (input: Tensor): Promise<Tensor> => (await run(input))[0];
};
const detect = once(() => open('/ocr/detect.onnx'));
const recognize = once(() => open('/ocr/korean.onnx'));
// 첫 줄은 빈칸표 자리다.
const letters = once(async () => [...(await (await fetch('/ocr/korean.txt')).text()).replace(/\r?\n$/, '').split(/\r?\n/), ' ']);

self.onmessage = async ({ data: job }: MessageEvent<OcrJob>) => {
  let reply: OcrReply;
  try {
    if ('find' in job) reply = { found: await findLines(job.find, { detect: await detect() }) };
    else {
      const models = { recognize: await recognize(), letters: await letters() };
      reply = { texts: [] };
      for (const photo of job.read) {
        const { text, spans } = await readLine(photo, models);
        reply.texts.push({ text, spans });
      }
    }
  } catch (error) {
    console.error(error);
    reply = { failed: String(error) };
  }
  self.postMessage(reply);
};
