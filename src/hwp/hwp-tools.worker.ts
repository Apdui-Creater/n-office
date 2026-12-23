import init, { HwpDocument } from '@rhwp/core';
import wasmUrl from '@rhwp/core/rhwp_bg.wasm?url';
import { provideMeasure } from '../engines/hwp-measure.ts';
import { HwpWork, Refused, type HwpAnswer, type HwpJob } from './work.ts';

declare const self: Worker;

provideMeasure();

self.onmessage = async ({ data: job }: MessageEvent<HwpJob>) => {
  const post = (answer: HwpAnswer, transfer: Transferable[] = []) => self.postMessage(answer, transfer);
  try {
    await init({ module_or_path: wasmUrl });
    const answer = await new HwpWork(HwpDocument).run(job);
    post(answer, 'files' in answer ? [...new Set(answer.files.map(({ data }) => data.buffer))] : []);
  } catch (error) {
    if (!(error instanceof Refused)) console.error(error);
    post({ problem: error instanceof Refused ? error.problem : 'broken' });
  }
};
