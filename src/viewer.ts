import type { Engine } from './engines/types.ts';

const MIN_SCALE = 0.25;
const MAX_SCALE = 4;
const GAP = 16;

export type Fit = 'width' | 'page' | undefined;

/** 쪽을 위아래로 이어 보여 주고, 보이는 쪽과 그 이웃만 그린다. */
export class PageView {
  private hosts: HTMLElement[] = [];
  /** 그렸거나 그리는 중인 쪽. 값은 그 쪽을 치우는 함수다. */
  private drawn = new Map<number, () => void>();
  private observer: IntersectionObserver;
  private resize: ResizeObserver;
  /** 창 크기에 맞추는 중이면 그 방식, 직접 고른 확대율이면 undefined */
  fit: Fit = 'width';
  scale = 1;
  onChange?: () => void;
  /** 처음으로 한 쪽을 다 그렸을 때 한 번 불린다. */
  onFirstDraw?: () => void;

  private scroller: HTMLElement;
  private list: HTMLElement;
  private engine: Engine;

  constructor(scroller: HTMLElement, list: HTMLElement, engine: Engine) {
    this.scroller = scroller;
    this.list = list;
    this.engine = engine;
    list.replaceChildren();
    this.observer = new IntersectionObserver((entries) => this.update(entries), {
      root: scroller,
      rootMargin: '100% 0px',
    });
    this.resize = new ResizeObserver(() => this.fit && this.setFit(this.fit));
    this.addPages();
    this.setFit('width');
    this.resize.observe(scroller);
    scroller.addEventListener('scroll', this.scrolled);
  }

  private scrolled = () => this.onChange?.();

  get pageCount(): number {
    return this.hosts.length;
  }

  /** 화면 가운데에 걸린 쪽(0부터) */
  get current(): number {
    const middle = this.scroller.scrollTop + this.scroller.clientHeight / 2;
    let low = 0;
    let high = this.hosts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (this.hosts[mid].offsetTop <= middle) low = mid;
      else high = mid - 1;
    }
    return low;
  }

  /** 엔진이 새로 알려 준 쪽을 뒤에 붙인다. */
  addPages(): void {
    const added = document.createDocumentFragment();
    for (let i = this.hosts.length; i < this.engine.pages.length; i++) {
      const host = document.createElement('div');
      host.className = 'page';
      host.dataset.page = String(i);
      this.hosts.push(host);
      this.applySize(i);
      this.observer.observe(host);
      added.append(host);
    }
    this.list.append(added);
    this.center();
    this.onChange?.();
  }

  goTo(page: number): void {
    const index = Math.min(this.hosts.length - 1, Math.max(0, page));
    this.scroller.scrollTop = this.hosts[index].offsetTop - GAP / 2;
    this.onChange?.();
  }

  setFit(fit: Exclude<Fit, undefined>): void {
    const { width, height } = this.engine.pages[this.current];
    const byWidth = (this.scroller.clientWidth - GAP * 2) / width;
    const byHeight = (this.scroller.clientHeight - GAP * 2) / height;
    this.setScale(fit === 'width' ? byWidth : Math.min(byWidth, byHeight));
    this.fit = fit;
  }

  setScale(scale: number): void {
    this.fit = undefined;
    const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
    if (Math.abs(next - this.scale) < 0.001) return;
    // 보던 자리를 그대로 두려고, 지금 쪽의 어디쯤을 보고 있었는지 기억한다.
    const anchor = this.hosts[this.current];
    const offset = (this.scroller.scrollTop - anchor.offsetTop) / this.scale;
    this.scale = next;
    for (const page of [...this.drawn.keys()]) this.release(page);
    this.hosts.forEach((_, i) => this.applySize(i));
    this.scroller.scrollTop = anchor.offsetTop + offset * next;
    this.center();
    // 크기만 바뀌고 보이는 상태가 그대로면 관찰자가 다시 알리지 않으므로 새로 관찰한다.
    this.observer.disconnect();
    for (const host of this.hosts) this.observer.observe(host);
    this.onChange?.();
  }

  close(): void {
    this.observer.disconnect();
    this.resize.disconnect();
    this.scroller.removeEventListener('scroll', this.scrolled);
    for (const page of [...this.drawn.keys()]) this.release(page);
    this.list.replaceChildren();
    this.engine.close();
  }

  /** 가로 쪽이 섞여 창보다 넓어지면 가운데를 보여 준다. */
  private center(): void {
    this.scroller.scrollLeft = (this.scroller.scrollWidth - this.scroller.clientWidth) / 2;
  }

  private applySize(index: number): void {
    const { width, height } = this.engine.pages[index];
    const { style } = this.hosts[index];
    style.width = `${width * this.scale}px`;
    style.height = `${height * this.scale}px`;
  }

  private update(entries: IntersectionObserverEntry[]): void {
    for (const { target, isIntersecting } of entries) {
      const page = Number((target as HTMLElement).dataset.page);
      if (!isIntersecting) this.release(page);
      else if (!this.drawn.has(page)) void this.draw(page);
    }
  }

  private release(page: number): void {
    this.drawn.get(page)?.();
    this.drawn.delete(page);
  }

  private async draw(page: number): Promise<void> {
    // 다 그리기 전에 치우라는 요청이 오면 표시만 해 두었다가 끝난 뒤 바로 치운다.
    let cancelled = false;
    const cancel = () => (cancelled = true);
    this.drawn.set(page, cancel);
    const host = document.createElement('div');
    host.style.cssText = 'width:100%;height:100%';
    try {
      const dispose = await this.engine.render(page, host, this.scale);
      if (cancelled) return dispose();
      this.hosts[page].replaceChildren(host);
      this.drawn.set(page, () => {
        dispose();
        this.hosts[page].replaceChildren();
      });
      this.onFirstDraw?.();
      this.onFirstDraw = undefined;
    } catch (error) {
      console.error(error);
      if (cancelled) return;
      const note = document.createElement('p');
      note.className = 'page-error';
      note.textContent = '이 쪽을 표시하지 못했습니다.';
      this.hosts[page].replaceChildren(note);
    }
  }
}
