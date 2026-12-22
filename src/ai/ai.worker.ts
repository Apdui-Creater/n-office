import { decode, type Source } from '../images/decode.ts';
import { decodeFaces, distinct, FACE_SIDE, GROWTH, looks, pictured, planes, whole, type Box, type Photo } from './photo.ts';
import { once, openModel } from './ort.ts';

export type AiJob =
  /** 뒤에 남길 것만 비치는 작은 그림을 만든다. */
  | { do: 'cut'; from: Source; fine: boolean }
  | { do: 'faces'; from: Source }
  /** 화면을 멈추지 않게 사진을 여기서 푼다. */
  | { do: 'open'; from: Source }
  | { do: 'grow'; tile: Photo };
export type AiReply = { mask: ImageBitmap | null } | { faces: Box[]; width: number; height: number } | { image: ImageBitmap } | { tile: Photo } | { failed: string; unreadable?: boolean };

declare const self: Worker;

const fine = once(() => openModel('/ai/cut/model.onnx'));
const fast = once(() => openModel('/ai/fast/model.onnx'));
const face = once(() => openModel('/ai/face/model.onnx'));
const grow = once(() => openModel('/ai/grow/model.onnx'));
const MEAN = [0.485, 0.456, 0.406];
const DEVIATION = [0.229, 0.224, 0.225];

function penOf(width: number, height: number): OffscreenCanvasRenderingContext2D {
  const pen = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
  pen.imageSmoothingQuality = 'high';
  return pen;
}

/** 사진의 한 자리를 정사각형으로 떠 온다. 투명한 곳과 사진 밖은 바탕색이 된다. */
function look(image: ImageBitmap, { x, y, w, h }: Box, side: number, ground: string): Photo {
  const pen = penOf(side, side);
  pen.fillStyle = ground;
  pen.fillRect(0, 0, side, side);
  pen.drawImage(image, x, y, w, h, 0, 0, side, side);
  return pen.getImageData(0, 0, side, side);
}

async function cut(image: ImageBitmap, isFine: boolean): Promise<ImageBitmap | null> {
  const side = isFine ? 512 : 320;
  const run = await (isFine ? fine : fast)();
  const [{ data }] = await run({ data: planes(look(image, { x: 0, y: 0, w: image.width, h: image.height }, side, '#fff'), MEAN, DEVIATION), dims: [1, 3, side, side] });
  let [least, most, sure] = [Infinity, -Infinity, 0];
  for (const each of data) {
    least = Math.min(least, each);
    most = Math.max(most, each);
    if (each > (isFine ? 0 : 0.5)) sure++;
  }
  if (sure < data.length / 2000) return null;
  const mask = new ImageData(side, side);
  for (const [i, each] of data.entries()) {
    const kept = isFine ? 1 / (1 + Math.exp(-each)) : (each - least) / (most - least || 1);
    // 바탕에 옅게 남는 얼룩과 안쪽의 옅은 구멍은 없앤다.
    mask.data[i * 4 + 3] = ((kept - 0.06) / 0.88) * 255;
  }
  return createImageBitmap(mask);
}

async function faces(image: ImageBitmap): Promise<Box[]> {
  const run = await face();
  const found = [];
  for (const each of looks(image.width, image.height)) {
    const { data } = look(image, each, FACE_SIDE, '#000');
    const colors = new Float32Array(FACE_SIDE * FACE_SIDE * 3);
    for (let i = 0; i < FACE_SIDE * FACE_SIDE; i++) for (let c = 0; c < 3; c++) colors[i * 3 + c] = data[i * 4 + c] / 127.5 - 1;
    const made = await run({ data: colors, dims: [1, FACE_SIDE, FACE_SIDE, 3] });
    const [scores, places] = [1, 16].map((size) => made.find(({ dims }) => dims[2] === size)!.data);
    found.push(...decodeFaces(places, scores, each).filter((one) => whole(one, each, image.width, image.height)));
  }
  return distinct(found.sort((a, b) => b.sure - a.sure));
}

async function answer(job: AiJob): Promise<[AiReply, Transferable[]]> {
  if (job.do === 'grow') {
    const { width, height } = job.tile;
    const [{ data }] = await (await grow())({ data: planes(job.tile, [0, 0, 0], [1, 1, 1]), dims: [1, 3, height, width] });
    const tile = pictured(data, width * GROWTH, height * GROWTH);
    return [{ tile }, [tile.data.buffer]];
  }
  const opened = await decode(job.from).catch(() => undefined);
  if (!opened) return [{ failed: '사진을 읽을 수 없음', unreadable: true }, []];
  const [image] = opened;
  if (job.do === 'open') return [{ image }, [image]];
  try {
    if (job.do === 'faces') return [{ faces: await faces(image), width: image.width, height: image.height }, []];
    const mask = await cut(image, job.fine);
    return [{ mask }, mask ? [mask] : []];
  } finally {
    image.close();
  }
}

self.onmessage = async ({ data }: MessageEvent<AiJob>) => {
  const [reply, transfer] = await answer(data).catch((error): [AiReply, Transferable[]] => {
    console.error(error);
    return [{ failed: String(error) }, []];
  });
  self.postMessage(reply, transfer);
};
