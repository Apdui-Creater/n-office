import * as ort from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import type { Tensor } from './photo.ts';

// 일꾼을 여럿 두어 나눠 하므로 하나하나는 갈래를 나누지 않는다.
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = { wasm: wasmUrl };

/** 프로그램에 든 모델을 읽는다. 넣는 것은 하나이고, 내놓는 것은 모델에 적힌 차례대로다. */
export async function openModel(path: string): Promise<(input: Tensor) => Promise<Tensor[]>> {
  const session = await ort.InferenceSession.create(path, { executionProviders: ['wasm'] });
  return async ({ data, dims }) => {
    const made = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', data, dims) });
    return session.outputNames.map((name) => ({ data: made[name].data as Float32Array, dims: [...made[name].dims] }));
  };
}

/** 처음 쓸 때 한 번만 만든다. 만들지 못했으면 다음에 다시 해 본다. */
export function once<T>(make: () => Promise<T>): () => Promise<T> {
  let made: Promise<T> | undefined;
  return () =>
    (made ??= make().catch((error) => {
      made = undefined;
      throw error;
    }));
}
