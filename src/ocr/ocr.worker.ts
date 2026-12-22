import * as ort from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import { findLines, readLine, type Found, type Photo, type Tensor } from './read.ts';

export type OcrJob = { find: Photo } | { read: Photo[] };
export type OcrReply = { found: Found } | { texts: string[] } | { failed: string };

declare const self: Worker;

// 일꾼을 여럿 두어 나눠 읽으므로 하나하나는 갈래를 나누지 않는다.
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = { wasm: wasmUrl };

const open = async (path: string) => {
  const session = await ort.InferenceSession.create(path, { executionProviders: ['wasm'] });
  return async ({ data, dims }: Tensor): Promise<Tensor> => {
    const made = (await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', data, dims) }))[session.outputNames[0]];
    return { data: made.data as Float32Array, dims: [...made.dims] };
  };
};
const once = <T>(make: () => Promise<T>) => {
  let made: Promise<T> | undefined;
  return () => (made ??= make());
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
      for (const photo of job.read) reply.texts.push((await readLine(photo, models)).text);
    }
  } catch (error) {
    console.error(error);
    reply = { failed: String(error) };
  }
  self.postMessage(reply);
};
