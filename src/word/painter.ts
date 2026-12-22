import type { PDFPageProxy } from 'pdfjs-dist';
import type { Box, Word } from './leaf.ts';

export interface Made {
  data: Uint8Array;
  type: 'jpg' | 'png';
}

/** 그림판을 내어 주고 파일로 바꾸는 일은 브라우저와 시험에서 서로 다르다. */
export interface Studio {
  canvas(width: number, height: number): HTMLCanvasElement;
  save(canvas: HTMLCanvasElement, type: 'jpg' | 'png'): Promise<Uint8Array>;
}

export const browser: Studio = {
  canvas(width, height) {
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [width, height];
    return canvas;
  },
  save: (canvas, type) =>
    new Promise((done, fail) =>
      canvas.toBlob(async (blob) => (blob ? done(new Uint8Array(await blob.arrayBuffer())) : fail(new Error('그림을 만들지 못했습니다'))), type === 'jpg' ? 'image/jpeg' : 'image/png', 0.9),
    ),
};

interface Raw {
  width: number;
  height: number;
  bitmap?: CanvasImageSource;
  data?: Uint8Array | Uint8ClampedArray;
  /** 1 흑백 1비트, 2 RGB, 3 RGBA */
  kind?: number;
}

const DPI = 220;
const SHOT = 2.5;
const LIMIT = 24_000_000;

export class Painter {
  private shown?: { page: PDFPageProxy; rotation: number; scale: number; canvas: Promise<HTMLCanvasElement> };

  private readonly studio: Studio;

  constructor(studio: Studio) {
    this.studio = studio;
  }

  /** 문서에 든 그림을 놓인 크기에 맞춰 파일로 만든다. 다룰 수 없는 꼴이면 비운다. */
  async encode(source: unknown, box: Box): Promise<Made | undefined> {
    const raw = source as Raw | null;
    if (!raw?.width || !raw.height || raw.width * raw.height > LIMIT * 4) return undefined;
    let image: CanvasImageSource;
    let clear = true;
    if (raw.bitmap) image = raw.bitmap;
    else {
      const pixels = rgba(raw);
      if (!pixels) return undefined;
      const full = this.studio.canvas(raw.width, raw.height);
      const pen = full.getContext('2d')!;
      const area = pen.createImageData(raw.width, raw.height);
      area.data.set(pixels);
      pen.putImageData(area, 0, 0);
      image = full;
      clear = raw.kind === 3;
    }
    const scale = Math.min(1, ((box.w / 72) * DPI) / raw.width, Math.sqrt(LIMIT / (raw.width * raw.height)));
    const canvas = this.studio.canvas(Math.max(1, Math.round(raw.width * scale)), Math.max(1, Math.round(raw.height * scale)));
    const pen = canvas.getContext('2d')!;
    pen.imageSmoothingQuality = 'high';
    pen.drawImage(image, 0, 0, canvas.width, canvas.height);
    if (clear) clear = seeThrough(pen.getImageData(0, 0, canvas.width, canvas.height).data);
    // 사진은 JPG 가 훨씬 작고, 로고나 도장은 PNG 가 또렷하다.
    const type = !clear && canvas.width * canvas.height > 160_000 && raw.kind !== 1 ? 'jpg' : 'png';
    const data = await this.studio.save(canvas, type);
    canvas.width = canvas.height = 0;
    return { data, type };
  }

  async shoot(page: PDFPageProxy, rotation: number, box: Box): Promise<Made> {
    const { canvas, scale } = await this.whole(page, rotation);
    const part = this.studio.canvas(Math.max(1, Math.round(box.w * scale)), Math.max(1, Math.round(box.h * scale)));
    const pen = part.getContext('2d')!;
    pen.fillStyle = '#fff';
    pen.fillRect(0, 0, part.width, part.height);
    pen.drawImage(canvas, -box.x * scale, -box.y * scale);
    const type = part.width * part.height > 1_500_000 ? 'jpg' : 'png';
    return { data: await this.studio.save(part, type), type };
  }

  async weigh(page: PDFPageProxy, rotation: number, words: Word[]): Promise<number[]> {
    const { canvas, scale } = await this.whole(page, rotation);
    const pen = canvas.getContext('2d', { willReadFrequently: true })!;
    const { data } = pen.getImageData(0, 0, canvas.width, canvas.height);
    return words.map(({ x, y, w, size }) => {
      const [x1, x2] = [Math.max(0, Math.round(x * scale)), Math.min(canvas.width, Math.round((x + w) * scale))];
      const [y1, y2] = [Math.max(0, Math.round((y - size * 0.85) * scale)), Math.min(canvas.height, Math.round((y + size * 0.15) * scale))];
      let [ink, lightest, darkest] = [0, 0, 255];
      for (let at = y1; at < y2; at++) {
        for (let i = (at * canvas.width + x1) * 4, end = (at * canvas.width + x2) * 4; i < end; i += 4) {
          const light = data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11;
          ink += light;
          lightest = Math.max(lightest, light);
          darkest = Math.min(darkest, light);
        }
      }
      const area = (x2 - x1) * (y2 - y1);
      // 글자색이 옅어도 바탕과의 차이로 잰다.
      return area > 0 && lightest - darkest > 40 ? (lightest - ink / area) / (lightest - darkest) : 0;
    });
  }

  close(): void {
    const { shown } = this;
    this.shown = undefined;
    void shown?.canvas.then((canvas) => (canvas.width = canvas.height = 0), () => {});
  }

  private async whole(page: PDFPageProxy, rotation: number): Promise<{ canvas: HTMLCanvasElement; scale: number }> {
    if (this.shown?.page !== page || this.shown.rotation !== rotation) {
      this.close();
      const view = page.getViewport({ scale: 1, rotation });
      const scale = Math.min(SHOT, Math.sqrt(LIMIT / (view.width * view.height)));
      const draw = async () => {
        const viewport = page.getViewport({ scale, rotation });
        const canvas = this.studio.canvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        await page.render({ canvas, canvasContext: canvas.getContext('2d', { willReadFrequently: true })!, viewport }).promise;
        return canvas;
      };
      this.shown = { page, rotation, scale, canvas: draw() };
    }
    const { canvas, scale } = this.shown;
    return { canvas: await canvas, scale };
  }
}

function seeThrough(pixels: Uint8ClampedArray): boolean {
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i] < 250) return true;
  return false;
}

function rgba({ width, height, data, kind }: Raw): Uint8ClampedArray | undefined {
  if (!data) return undefined;
  const pixels = new Uint8ClampedArray(width * height * 4);
  if (kind === 3) {
    pixels.set(data.subarray(0, pixels.length));
    return pixels;
  }
  const row = (width + 7) >> 3;
  if (data.length < (kind === 2 ? width * height * 3 : row * height)) return undefined;
  for (let i = 0, at = 0; i < width * height; i++, at += 4) {
    if (kind === 2) for (let n = 0; n < 3; n++) pixels[at + n] = data[i * 3 + n];
    else pixels[at] = pixels[at + 1] = pixels[at + 2] = (data[Math.floor(i / width) * row + ((i % width) >> 3)] >> (7 - ((i % width) & 7))) & 1 ? 255 : 0;
    pixels[at + 3] = 255;
  }
  return pixels;
}
