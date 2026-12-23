import { beside, stopsOf, type Move, type Position } from './deck.ts';
import { element } from './dom.ts';
import type { Engine } from './engines/types.ts';

interface Layer {
  element: HTMLElement;
  ready: boolean;
  release: () => void;
}

/** 한 페이지를 자리에 꽉 차게 보여 준다. 다음 페이지를 미리 그려 두고, 다 그릴 때까지는 앞의 페이지를 남겨 둔다. */
export class Slide {
  /** 보여 달라고 한 페이지가 화면에 나타날 때마다 불린다. */
  onShown?: (page: number) => void;
  private layers = new Map<number, Layer>();
  private position: Position | undefined;
  private visible: number | undefined;
  private host: HTMLElement;
  private engine: Engine;
  /** 앞뒤 페이지를 미리 그려 둔다. */
  private ahead: boolean;
  private resize: ResizeObserver;

  constructor(host: HTMLElement, engine: Engine, ahead: boolean) {
    this.host = host;
    this.engine = engine;
    this.ahead = ahead;
    host.classList.add('slide');
    this.resize = new ResizeObserver(() => this.redraw());
    this.resize.observe(host);
  }

  /** 보여 달라고 한 페이지가 이미 나타났는가 */
  get settled(): boolean {
    return this.visible === this.position?.page;
  }

  show(position: Position): void {
    const refit = this.position && this.position.fit !== position.fit;
    this.position = position;
    if (refit) this.redraw();
    else this.update();
  }

  /** 페이지가 늘어나기를 기다리던 중이면 이어서 그린다. */
  pagesAdded(): void {
    this.update();
  }

  close(): void {
    this.resize.disconnect();
    for (const page of [...this.layers.keys()]) this.drop(page);
    this.host.classList.remove('slide');
  }

  private redraw(): void {
    for (const page of [...this.layers.keys()]) this.drop(page);
    this.update();
  }

  private update(): void {
    const { position, host } = this;
    if (!position || !host.clientWidth || !host.clientHeight) return;
    const { page } = position;
    const wanted = (this.ahead ? [page, beside(this.engine, page, 1), beside(this.engine, page, -1)] : [page]).filter((p): p is number => p !== undefined && !!this.engine.pages[p]);
    if (!wanted.includes(page)) return;
    if (this.layers.get(page)?.ready) this.reveal(page);
    for (const old of [...this.layers.keys()]) if (!wanted.includes(old) && old !== this.visible) this.drop(old);
    // 지금 보여 줄 페이지를 다 그린 뒤에 이웃을 그린다.
    const next = this.layers.get(page)?.ready ? wanted.find((p) => !this.layers.has(p)) : page;
    if (next !== undefined && !this.layers.has(next)) void this.draw(next, position.fit);
  }

  private reveal(page: number): void {
    const { stop, fit } = this.position!;
    for (const [number, { element }] of this.layers) element.style.visibility = number === page ? 'visible' : 'hidden';
    const { element: sheet } = this.layers.get(page)!;
    const top = stopsOf(this.engine.pages[page], this.size, fit)[stop] ?? 0;
    const height = sheet.offsetHeight;
    sheet.style.top = `${height > this.host.clientHeight + 1 ? -top * height : (this.host.clientHeight - height) / 2}px`;
    const changed = this.visible !== page;
    this.visible = page;
    if (changed) this.onShown?.(page);
  }

  private get size() {
    return { width: this.host.clientWidth, height: this.host.clientHeight };
  }

  private async draw(page: number, fit: Position['fit']): Promise<void> {
    const { width, height } = this.engine.pages[page];
    const byWidth = this.host.clientWidth / width;
    const scale = fit === 'width' ? byWidth : Math.min(byWidth, this.host.clientHeight / height);
    const sheet = element('div', { className: 'sheet' });
    const inner = element('div');
    sheet.append(inner);
    sheet.style.cssText = `width:${width * scale}px;height:${height * scale}px;visibility:hidden`;
    let dispose = () => {};
    let gone = false;
    const layer: Layer = {
      element: sheet,
      ready: false,
      release: () => {
        gone = true;
        dispose();
        sheet.remove();
      },
    };
    this.layers.set(page, layer);
    this.host.append(sheet);
    try {
      dispose = await this.engine.render(page, inner, scale);
      if (gone) return dispose();
    } catch (error) {
      console.error(error);
      if (gone) return;
      inner.replaceChildren(element('p', { className: 'page-error' }, '이 페이지를 표시하지 못했습니다.'));
    }
    layer.ready = true;
    this.update();
  }

  private drop(page: number): void {
    this.layers.get(page)?.release();
    this.layers.delete(page);
    if (this.visible === page) this.visible = undefined;
  }
}

/** 청중이 보는 자리. 페이지 위에 가리기와 끝 화면을 덮는다. */
export class AudienceStage {
  readonly slide: Slide;
  private cover = element('div', { className: 'cover' });
  private host: HTMLElement;
  private idle: number | undefined;

  constructor(host: HTMLElement, engine: Engine, go: (move: Move) => void) {
    this.host = host;
    const area = element('div', { className: 'audience' });
    host.append(area, this.cover);
    this.slide = new Slide(area, engine, true);
    host.onclick = () => go('next');
    host.oncontextmenu = (event) => {
      event.preventDefault();
      go('previous');
    };
    let turned = 0;
    host.onwheel = (event) => {
      // 휠을 한 번 굴려도 신호가 여러 번 온다.
      if (event.timeStamp - turned < 250 || !event.deltaY) return;
      turned = event.timeStamp;
      go(event.deltaY > 0 ? 'next' : 'previous');
    };
    host.onmousemove = ({ movementX, movementY }) => {
      if (movementX || movementY) this.showCursor();
    };
    this.showCursor();
  }

  show(position: Position): void {
    const { cover, ended } = position;
    this.slide.show(position);
    this.cover.hidden = !cover && !ended;
    this.cover.classList.toggle('white', cover === 'white');
    this.cover.textContent = ended && !cover ? '발표가 끝났습니다' : '';
  }

  close(): void {
    clearTimeout(this.idle);
    this.slide.close();
    this.host.replaceChildren();
    this.host.onclick = this.host.oncontextmenu = this.host.onwheel = this.host.onmousemove = null;
    this.host.classList.remove('idle');
  }

  /** 움직이지 않으면 마우스 화살표를 감춘다. */
  private showCursor(): void {
    this.host.classList.remove('idle');
    clearTimeout(this.idle);
    this.idle = window.setTimeout(() => this.host.classList.add('idle'), 2000);
  }
}
