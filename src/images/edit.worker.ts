import UPNG from 'upng-js';
import { canDraw, centered, kindFor, markSpots, padded, pixels, resized, turned, type Edit, type Kind, type Mark, type Output, type Pad, type Rect, type Size } from './edit.ts';
import { Tiff } from './tiff.ts';

export interface Job {
  /** 사진 파일. SVG 는 화면 쪽에서 그려 넘긴다. */
  source: Blob | ImageBitmap;
  /** 원본 형식 */
  from: string;
  /** 여러 쪽인 TIFF 에서 쓸 쪽. 0부터 */
  page?: number;
  edit: Edit;
  output: Output;
}

/** 여러 장을 한 그림에 놓는다. 자리는 화면 쪽에서 셈한다. */
export interface JoinJob {
  parts: { source: Blob | ImageBitmap; from: string }[];
  spots: Rect[];
  size: Size;
  color: string;
  output: Output;
}

export type Answer = { blob: Blob; kind: Kind; width: number; height: number; natural: Size; pages: number } | { problem: string };

/** 사용자에게 그대로 보여 줄 수 있는 실패 */
class Problem extends Error {}

const MIME: Record<Kind, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

function canvasOf(width: number, height: number): [OffscreenCanvas, OffscreenCanvasRenderingContext2D] {
  if (!canDraw({ width, height })) throw new Problem('사진이 너무 큽니다');
  const canvas = new OffscreenCanvas(width, height);
  const pen = canvas.getContext('2d')!;
  pen.imageSmoothingQuality = 'high';
  return [canvas, pen];
}

/** 휴대폰 사진은 돌려 찍은 방향이 파일에 따로 적혀 있다. 화면에 보이는 방향으로 푼다. */
async function decode({ source, from, page = 0 }: Pick<Job, 'source' | 'from' | 'page'>): Promise<[image: ImageBitmap, pages: number]> {
  if (source instanceof ImageBitmap) return [source, 1];
  if (from !== 'tiff') return [await createImageBitmap(source, { imageOrientation: 'from-image' }), 1];
  const tiff = new Tiff(await source.arrayBuffer());
  return [await tiff.decode(page), tiff.count];
}

function layOut(image: ImageBitmap, { turns = 0, flipX, flipY, crop, resize, tone }: Edit): [OffscreenCanvas, OffscreenCanvasRenderingContext2D] {
  const upright = turned(image, turns);
  const area = crop ? pixels(typeof crop === 'number' ? centered(crop, upright) : crop, upright) : { x: 0, y: 0, w: upright.width, h: upright.height };
  const size = resized({ width: area.w, height: area.h }, resize);
  const [canvas, pen] = canvasOf(size.width, size.height);
  if (tone) pen.filter = `brightness(${tone.brightness}%) contrast(${tone.contrast}%) saturate(${tone.saturation}%)`;
  // 뒤에서부터 읽는다: 돌리고 뒤집은 사진에서 자를 곳을 골라 새 크기에 맞춘다.
  pen.scale(size.width / area.w, size.height / area.h);
  pen.translate(-area.x, -area.y);
  pen.translate(upright.width / 2, upright.height / 2);
  pen.scale(flipX ? -1 : 1, flipY ? -1 : 1);
  pen.rotate((turns * Math.PI) / 2);
  pen.drawImage(image, -image.width / 2, -image.height / 2);
  pen.resetTransform();
  pen.filter = 'none';
  return [canvas, pen];
}

/** 흐리게 한 자리는 되살릴 수 없게, 몇 칸의 색만 남기고 버린 뒤 늘린다. */
function hide(canvas: OffscreenCanvas, pen: OffscreenCanvasRenderingContext2D, areas: Rect[], how: 'blur' | 'fill'): void {
  for (const area of areas) {
    const { x, y, w, h } = pixels(area, canvas);
    if (how === 'fill') {
      pen.fillStyle = '#000';
      pen.fillRect(x, y, w, h);
      continue;
    }
    const cell = Math.max(w, h) / 6;
    const [small, tiny] = canvasOf(Math.max(1, Math.round(w / cell)), Math.max(1, Math.round(h / cell)));
    tiny.drawImage(canvas, x, y, w, h, 0, 0, small.width, small.height);
    pen.clearRect(x, y, w, h);
    pen.drawImage(small, x, y, w, h);
  }
}

function pad(from: OffscreenCanvas, how: Pad): [OffscreenCanvas, OffscreenCanvasRenderingContext2D] {
  const { width, height, x, y } = padded(from, how);
  const [canvas, pen] = canvasOf(width, height);
  pen.fillStyle = how.color;
  pen.fillRect(0, 0, width, height);
  // 투명한 사진의 바탕까지 칠하지는 않는다.
  pen.clearRect(x, y, from.width, from.height);
  pen.drawImage(from, x, y);
  return [canvas, pen];
}

async function mark(canvas: OffscreenCanvas, pen: OffscreenCanvasRenderingContext2D, { text, image, size, color, opacity, place }: Mark): Promise<void> {
  const height = (Math.min(canvas.width, canvas.height) * size) / 100;
  pen.globalAlpha = opacity;
  if (image) {
    const picture = await createImageBitmap(image).catch(() => {
      throw new Problem('워터마크 그림을 읽을 수 없습니다');
    });
    const width = (picture.width / picture.height) * height;
    for (const { x, y } of markSpots(place, canvas, { width, height })) pen.drawImage(picture, x, y, width, height);
  } else {
    pen.font = `700 ${height}px 'Malgun Gothic', '맑은 고딕', sans-serif`;
    pen.textBaseline = 'middle';
    pen.fillStyle = color;
    // 바탕과 색이 비슷해도 읽히게 가는 테를 두른다.
    pen.strokeStyle = color === '#000000' ? '#ffffff' : '#000000';
    pen.lineWidth = height / 24;
    pen.lineJoin = 'round';
    const { width } = pen.measureText(text);
    for (const { x, y } of markSpots(place, canvas, { width, height })) {
      pen.strokeText(text, x, y + height / 2);
      pen.fillText(text, x, y + height / 2);
    }
  }
  pen.globalAlpha = 1;
}

/** JPG 는 투명한 자리를 담지 못한다. 그대로 두면 검게 나온다. */
function whiten(canvas: OffscreenCanvas, pen: OffscreenCanvasRenderingContext2D): void {
  pen.globalCompositeOperation = 'destination-over';
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.globalCompositeOperation = 'source-over';
}

async function write(canvas: OffscreenCanvas, kind: Kind, quality: number, squeeze?: boolean): Promise<Blob> {
  if (kind === 'png' && squeeze) {
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
    const colors = quality >= 0.8 ? 256 : quality >= 0.6 ? 128 : quality >= 0.4 ? 64 : 24;
    return new Blob([UPNG.encode([data.buffer as ArrayBuffer], canvas.width, canvas.height, colors)], { type: MIME.png });
  }
  const blob = await canvas.convertToBlob({ type: MIME[kind], quality });
  if (blob.type !== MIME[kind]) throw new Error(`${kind} 로 저장할 수 없음`);
  return blob;
}

/** 화질을 먼저 낮추고, 그래도 크면 크기를 줄인다. */
async function fit(canvas: OffscreenCanvas, kind: Kind, maxBytes: number): Promise<[Blob, OffscreenCanvas]> {
  let now = canvas;
  for (;;) {
    const steps = kind === 'png' ? [0.9, 0.7, 0.5, 0.3] : [0.92, 0.85, 0.78, 0.7, 0.6, 0.5, 0.4, 0.3];
    let low = 0;
    let high = steps.length - 1;
    let best: Blob | undefined;
    let smallest = Infinity;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const blob = await write(now, kind, steps[middle], true);
      smallest = Math.min(smallest, blob.size);
      if (blob.size <= maxBytes) {
        best = blob;
        high = middle - 1;
      } else low = middle + 1;
    }
    if (best) return [best, now];
    const shrink = Math.min(0.9, Math.sqrt(maxBytes / smallest) * 0.95);
    if (now.width * shrink < 16 || now.height * shrink < 16) throw new Problem('그 크기까지는 줄일 수 없습니다');
    const [smaller, pen] = canvasOf(Math.round(now.width * shrink), Math.round(now.height * shrink));
    pen.drawImage(canvas, 0, 0, smaller.width, smaller.height);
    now = smaller;
  }
}

async function run(job: Job): Promise<Answer> {
  const { edit, output, from } = job;
  const [image, pages] = await decode(job).catch(() => {
    throw new Problem('사진을 읽을 수 없습니다');
  });
  let [canvas, pen] = layOut(image, edit);
  const natural = { width: image.width, height: image.height };
  image.close();
  if (edit.hide) hide(canvas, pen, edit.hide.areas, edit.hide.how);
  if (edit.pad) [canvas, pen] = pad(canvas, edit.pad);
  if (edit.mark) await mark(canvas, pen, edit.mark);
  return finish(canvas, pen, kindFor(from, output.kind), output, natural, pages);
}

async function finish(canvas: OffscreenCanvas, pen: OffscreenCanvasRenderingContext2D, kind: Kind, output: Output, natural: Size, pages: number): Promise<Answer> {
  if (kind === 'jpg') whiten(canvas, pen);
  const [blob, made] = output.maxBytes
    ? await fit(canvas, kind, output.maxBytes)
    : [await write(canvas, kind, output.quality, output.squeeze), canvas];
  return { blob, kind, width: made.width, height: made.height, natural, pages };
}

/** 한 장씩 풀어 그리고 바로 버린다. */
async function join({ parts, spots, size, color, output }: JoinJob): Promise<Answer> {
  const [canvas, pen] = canvasOf(size.width, size.height);
  pen.fillStyle = color;
  pen.fillRect(0, 0, size.width, size.height);
  for (const [i, part] of parts.entries()) {
    const [image] = await decode(part).catch(() => {
      throw new Problem(`${i + 1}번째 사진을 읽을 수 없습니다`);
    });
    const { x, y, w, h } = spots[i];
    pen.drawImage(image, x, y, w, h);
    image.close();
  }
  return finish(canvas, pen, kindFor(parts[0].from, output.kind), output, size, 1);
}

self.onmessage = async ({ data }: MessageEvent<Job | JoinJob>) => {
  const answer = await ('parts' in data ? join(data) : run(data)).catch((error): Answer => {
    if (!(error instanceof Problem)) console.error(error);
    return { problem: error instanceof Problem ? error.message : '처리하지 못했습니다' };
  });
  self.postMessage(answer);
};
