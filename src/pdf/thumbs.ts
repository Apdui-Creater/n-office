import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Rect, Size } from '../images/edit.ts';
import type { MarkImage } from './decor.ts';
import { numberSpot, stampSpots } from './finish.ts';
import { place, type Paper } from './paper.ts';

/** 그린 것과, 지울 때 할 일 */
export interface Drawn {
  element: HTMLElement;
  dispose(): void;
}
export type Draw = () => Promise<HTMLCanvasElement | Drawn>;

const WIDTH = 132;
const HEIGHT = 176;
/** 작은 그림에서도 글씨가 뭉개지지 않게 두 배로 그린다. */
const DENSITY = Math.max(2, devicePixelRatio);

/** 화면에 보이는 페이지만 한 장씩 그리고, 멀어지면 지운다. 천 페이지가 넘는 문서도 가볍다. */
export class Thumbs {
  private what = new Map<Element, Draw>();
  private seen: IntersectionObserver;
  private waiting = new Set<HTMLElement>();
  private busy = false;
  private drawn = new Map<Element, () => void>();

  constructor(root: HTMLElement) {
    this.seen = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          const host = target as HTMLElement;
          if (isIntersecting) this.waiting.add(host);
          else {
            this.waiting.delete(host);
            this.clear(host);
          }
        }
        void this.work();
      },
      { root, rootMargin: '400px' },
    );
  }

  show(host: HTMLElement, draw: Draw): void {
    this.what.set(host, draw);
    this.seen.unobserve(host);
    this.seen.observe(host); // 이미 보이는 자리도 다시 알려 주므로 돌린 페이지를 새로 그린다
  }

  forget(host: HTMLElement): void {
    this.what.delete(host);
    this.waiting.delete(host);
    this.seen.unobserve(host);
    this.clear(host);
  }

  private clear(host: HTMLElement): void {
    this.drawn.get(host)?.();
    this.drawn.delete(host);
    host.replaceChildren();
  }

  private async work(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    for (let [host] = this.waiting; host; [host] = this.waiting) {
      this.waiting.delete(host);
      const draw = this.what.get(host);
      if (!draw) continue;
      const made = await draw().catch((error) => (console.error(error), undefined));
      // 그리는 사이 돌렸거나 사라졌으면 버린다.
      const drawn = made && ('dispose' in made ? made : { element: made, dispose: () => undefined });
      if (!drawn) continue;
      if (this.what.get(host) !== draw) {
        drawn.dispose();
        continue;
      }
      this.clear(host);
      host.append(drawn.element);
      this.drawn.set(host, drawn.dispose);
    }
    this.busy = false;
  }
}

function sheet(width: number, height: number): [HTMLCanvasElement, number] {
  const scale = Math.min(WIDTH / width, HEIGHT / height) * DENSITY;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.style.width = `${canvas.width / DENSITY}px`;
  return [canvas, scale];
}

type Over = (pen: CanvasRenderingContext2D, size: Size) => Promise<void>;

/** `over` 는 다 그린 페이지 위에 pt 단위로 덧그린다. */
export async function drawPage(doc: PDFDocumentProxy, index: number, turns: number, over?: Over): Promise<HTMLCanvasElement> {
  const page = await doc.getPage(index + 1);
  const rotation = (page.rotate + turns * 90) % 360;
  const { width, height } = page.getViewport({ scale: 1, rotation });
  const [canvas, scale] = sheet(width, height);
  await page.render({ canvas, viewport: page.getViewport({ scale, rotation }) }).promise;
  page.cleanup();
  if (over) {
    const pen = canvas.getContext('2d')!;
    pen.setTransform(scale, 0, 0, scale, 0, 0);
    await over(pen, { width, height });
  }
  return canvas;
}

/** 작은 그림에 미리 보여 줄 꾸밈. key 가 같으면 모습도 같다. */
export interface Look {
  key: string;
  trim?: () => Promise<Rect>;
  mark?: Promise<MarkImage>;
  number?: { text: string; place: number; size: number };
}

/** 새 PDF 와 같은 셈으로 자리를 잡는다. 잘릴 곳은 어둡게 덮는다. */
export async function decorate(pen: CanvasRenderingContext2D, size: Size, { trim, mark, number }: Look): Promise<void> {
  const { x, y, w, h } = trim ? await trim() : { x: 0, y: 0, w: 1, h: 1 };
  const room = { width: w * size.width, height: h * size.height };
  const stamp = await mark;
  pen.save();
  pen.beginPath();
  pen.rect(x * size.width, y * size.height, room.width, room.height);
  pen.clip();
  pen.translate(x * size.width, y * size.height);
  if (stamp) {
    pen.globalAlpha = stamp.opacity;
    for (const spot of stampSpots(stamp, room)) pen.drawImage(stamp.canvas, spot.x, spot.y, spot.w, spot.h);
    pen.globalAlpha = 1;
  }
  if (number) {
    pen.font = `${number.size}px Helvetica, Arial, sans-serif`;
    pen.fillStyle = '#333';
    const spot = numberSpot(number.place, room, { width: pen.measureText(number.text).width, height: number.size });
    pen.fillText(number.text, spot.x, spot.y + number.size * 0.8);
  }
  pen.restore();
  if (!trim) return;
  pen.beginPath();
  pen.rect(0, 0, size.width, size.height);
  pen.rect(x * size.width, y * size.height, room.width, room.height);
  pen.fillStyle = 'rgb(28 43 41 / 45%)';
  pen.fill('evenodd');
}

/** 크게 볼 페이지. width 는 화면에서의 너비다. bare 면 양식 칸을 그리지 않는다. */
export async function drawSheet(doc: PDFDocumentProxy, index: number, turns: number, width: number, bare = false): Promise<HTMLCanvasElement> {
  const page = await doc.getPage(index + 1);
  const rotation = (page.rotate + turns * 90) % 360;
  const scale = (width / page.getViewport({ scale: 1, rotation }).width) * DENSITY;
  const viewport = page.getViewport({ scale, rotation });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  canvas.style.width = `${width}px`;
  await page.render({ canvas, viewport, annotationMode: bare ? 2 : 1 }).promise; // ENABLE_FORMS : ENABLE
  page.cleanup();
  return canvas;
}

/** 새 PDF 에서 사진이 용지에 놓일 모습 */
export async function drawPhoto({ size, image }: { size: Size; image: ImageBitmap }, paper: Paper, turns: number): Promise<HTMLCanvasElement> {
  const { width, height, x, y, w, h } = place(size, paper);
  const [canvas, scale] = turns % 2 ? sheet(height, width) : sheet(width, height);
  const pen = canvas.getContext('2d')!;
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.translate(canvas.width / 2, canvas.height / 2);
  pen.rotate((turns * Math.PI) / 2);
  pen.scale(scale, scale);
  pen.drawImage(image, x - width / 2, y - height / 2, w, h);
  return canvas;
}
