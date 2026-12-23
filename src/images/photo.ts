import type { ImageKind } from '../detect.ts';
import { element } from '../dom.ts';
import type { Size } from './edit.ts';
import { Tiff } from './tiff.ts';

export const MIME: Record<Exclude<ImageKind, 'tiff'>, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
};
const MIN_SCALE = 0.02;
const MAX_SCALE = 16;

/** 사진 한 장을 창에 맞춰 보여 준다. 확대하면 끌어서 옮긴다. */
export class Photo {
  private host: HTMLElement;
  private picture: HTMLElement | undefined;
  private size: Size = { width: 1, height: 1 };
  private tiff: Tiff | undefined;
  private url = '';
  /** 창 가운데에서 사진 가운데까지 */
  private offset = { x: 0, y: 0 };
  /** 창에 맞춘 상태. 창 크기가 바뀌면 다시 맞춘다. */
  private fitted = true;
  /** 앞서 부른 사진이 나중에 준비되면 버린다. */
  private turn = 0;
  scale = 1;
  /** 0부터. 여러 페이지가 든 TIFF 에서만 바뀐다. */
  page = 0;
  onChange?: () => void;

  constructor(host: HTMLElement) {
    this.host = host;
    new ResizeObserver(() => (this.fitted ? this.fit() : this.place())).observe(host);
    host.addEventListener('wheel', this.wheeled, { passive: false });
    host.addEventListener('pointerdown', this.grabbed);
    host.ondblclick = () => (this.fitted ? this.zoom(1) : this.fit());
  }

  get pages(): number {
    return this.tiff?.count ?? 1;
  }

  get natural(): Size {
    return this.size;
  }

  /** 새 사진이 준비될 때까지 앞 사진을 그대로 둔다. */
  async show(data: ArrayBuffer, kind: ImageKind): Promise<void> {
    const turn = ++this.turn;
    if (kind === 'tiff') {
      const tiff = new Tiff(data);
      const canvas = await drawn(tiff, 0);
      if (turn !== this.turn) return;
      this.put(canvas, canvas, '');
      this.tiff = tiff;
    } else {
      const url = URL.createObjectURL(new Blob([data], { type: MIME[kind] }));
      const image = element('img', { src: url, alt: '', draggable: false });
      const failed = await image.decode().then(() => false, () => true);
      if (failed || turn !== this.turn) {
        URL.revokeObjectURL(url);
        if (failed && turn === this.turn) throw new Error('사진을 풀지 못함');
        return;
      }
      this.put(image, { width: image.naturalWidth || 300, height: image.naturalHeight || 300 }, url);
    }
    this.onChange?.();
  }

  async goToPage(page: number): Promise<void> {
    if (!this.tiff || page < 0 || page >= this.pages || page === this.page) return;
    const { tiff } = this;
    const turn = ++this.turn;
    const canvas = await drawn(tiff, page);
    if (turn !== this.turn) return;
    this.put(canvas, canvas, '');
    this.tiff = tiff;
    this.page = page;
    this.onChange?.();
  }

  /** 읽지 못한 사진 자리에 까닭을 보여 준다. 다음 사진으로는 넘어갈 수 있다. */
  fail(title: string, text: string): void {
    this.turn++;
    this.put(element('div', { className: 'photo-error' }, element('b', {}, title), element('p', {}, text)), { width: 360, height: 120 }, '');
    this.onChange?.();
  }

  private put(picture: HTMLElement, { width, height }: Size, url: string): void {
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = url;
    this.tiff = undefined;
    this.page = 0;
    this.picture = picture;
    this.size = { width, height };
    picture.classList.add('photo');
    this.host.replaceChildren(picture);
    this.fit();
  }

  /** 창보다 작은 사진은 늘리지 않는다. */
  fit(): void {
    const { clientWidth, clientHeight } = this.host;
    if (!clientWidth || !clientHeight) return;
    this.fitted = true;
    this.offset = { x: 0, y: 0 };
    this.scale = Math.min(1, clientWidth / this.size.width, clientHeight / this.size.height);
    this.place();
  }

  /** 창의 그 자리(가운데 기준)에 있던 곳이 움직이지 않게 확대한다. */
  zoom(scale: number, at = { x: 0, y: 0 }): void {
    const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
    const ratio = next / this.scale;
    this.offset = { x: at.x - (at.x - this.offset.x) * ratio, y: at.y - (at.y - this.offset.y) * ratio };
    this.scale = next;
    this.fitted = false;
    this.place();
  }

  private place(): void {
    if (!this.picture) return;
    const { clientWidth, clientHeight } = this.host;
    const width = this.size.width * this.scale;
    const height = this.size.height * this.scale;
    // 사진이 창 밖으로 사라지지 않게 한다.
    const keep = (value: number, own: number, room: number) => {
      const most = Math.max(0, (own - room) / 2);
      return Math.min(most, Math.max(-most, value));
    };
    this.offset = { x: keep(this.offset.x, width, clientWidth), y: keep(this.offset.y, height, clientHeight) };
    this.host.classList.toggle('movable', width > clientWidth + 1 || height > clientHeight + 1);
    this.picture.style.cssText = `width:${width}px;height:${height}px;left:${(clientWidth - width) / 2 + this.offset.x}px;top:${(clientHeight - height) / 2 + this.offset.y}px`;
    this.picture.classList.toggle('sharp', this.scale >= 3);
    this.onChange?.();
  }

  private wheeled = (event: WheelEvent) => {
    event.preventDefault();
    const box = this.host.getBoundingClientRect();
    const at = { x: event.clientX - box.left - box.width / 2, y: event.clientY - box.top - box.height / 2 };
    this.zoom(this.scale * (event.deltaY < 0 ? 1.15 : 1 / 1.15), at);
  };

  private grabbed = (event: PointerEvent) => {
    if (event.button !== 0 || !this.host.classList.contains('movable')) return;
    const from = { x: event.clientX - this.offset.x, y: event.clientY - this.offset.y };
    this.host.setPointerCapture(event.pointerId);
    this.host.onpointermove = (move) => {
      this.offset = { x: move.clientX - from.x, y: move.clientY - from.y };
      this.fitted = false;
      this.place();
    };
    this.host.onpointerup = this.host.onpointercancel = () => (this.host.onpointermove = null);
  };
}

async function drawn(tiff: Tiff, page: number): Promise<HTMLCanvasElement> {
  const bitmap = await tiff.decode(page);
  const canvas = element('canvas', { width: bitmap.width, height: bitmap.height });
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas;
}
