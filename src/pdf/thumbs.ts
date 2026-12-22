import type * as Pdfjs from 'pdfjs-dist';

type Doc = Pdfjs.PDFDocumentProxy;

export interface Thumb {
  doc: Doc;
  /** 0부터 */
  index: number;
  turns: number;
}

const WIDTH = 132;
const HEIGHT = 176;

/** 화면에 보이는 쪽만 한 장씩 그리고, 멀어지면 지운다. 천 쪽이 넘는 문서도 가볍다. */
export class Thumbs {
  private what = new Map<Element, Thumb>();
  private seen: IntersectionObserver;
  private waiting = new Set<HTMLElement>();
  private busy = false;

  constructor(root: HTMLElement) {
    this.seen = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          const host = target as HTMLElement;
          if (isIntersecting) this.waiting.add(host);
          else {
            this.waiting.delete(host);
            host.replaceChildren();
          }
        }
        void this.work();
      },
      { root, rootMargin: '400px' },
    );
  }

  show(host: HTMLElement, thumb: Thumb): void {
    this.what.set(host, thumb);
    this.seen.unobserve(host);
    this.seen.observe(host); // 이미 보이는 자리도 다시 알려 주므로 돌린 쪽을 새로 그린다
  }

  forget(host: HTMLElement): void {
    this.what.delete(host);
    this.waiting.delete(host);
    this.seen.unobserve(host);
  }

  private async work(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    for (let [host] = this.waiting; host; [host] = this.waiting) {
      this.waiting.delete(host);
      const thumb = this.what.get(host);
      if (!thumb) continue;
      const canvas = await draw(thumb).catch((error) => (console.error(error), undefined));
      // 그리는 사이 돌렸거나 사라졌으면 버린다.
      if (canvas && this.what.get(host) === thumb) host.replaceChildren(canvas);
    }
    this.busy = false;
  }
}

async function draw({ doc, index, turns }: Thumb): Promise<HTMLCanvasElement> {
  const page = await doc.getPage(index + 1);
  const rotation = (page.rotate + turns * 90) % 360;
  const { width, height } = page.getViewport({ scale: 1, rotation });
  const viewport = page.getViewport({ scale: Math.min(WIDTH / width, HEIGHT / height) * devicePixelRatio, rotation });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  canvas.style.width = `${canvas.width / devicePixelRatio}px`;
  await page.render({ canvas, viewport }).promise;
  page.cleanup();
  return canvas;
}
