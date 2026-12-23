import { element } from './dom.ts';
import type { Engine } from './engines/types.ts';

/** 보이는 페이지와 그 이웃만 그리고, 멀어지면 치운다. 본문과 미리보기가 함께 쓴다. */
export class LazyPages {
  private hosts: HTMLElement[] = [];
  private numbers = new Map<Element, number>();
  /** 그렸거나 그리는 중인 페이지. release 는 그 페이지를 치운다. */
  private held = new Map<number, { release: () => void; ready: boolean }>();
  private observer: IntersectionObserver;
  onDraw?: (page: number) => void;

  private engine: Engine;
  private scaleOf: (page: number) => number;

  constructor(engine: Engine, root: HTMLElement, scaleOf: (page: number) => number) {
    this.engine = engine;
    this.scaleOf = scaleOf;
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          const page = this.numbers.get(target)!;
          if (!isIntersecting) this.release(page);
          else if (!this.held.has(page)) void this.draw(page);
        }
      },
      { root, rootMargin: '100% 0px' },
    );
  }

  get drawn(): number[] {
    return [...this.held].filter(([, { ready }]) => ready).map(([page]) => page);
  }

  add(host: HTMLElement): void {
    this.numbers.set(host, this.hosts.length);
    this.hosts.push(host);
    this.observer.observe(host);
  }

  releaseAll(): void {
    for (const page of [...this.held.keys()]) this.release(page);
  }

  /** 크기만 바뀌고 보이는 상태가 그대로면 관찰자가 다시 알리지 않으므로 새로 관찰한다. */
  watch(): void {
    this.observer.disconnect();
    for (const host of this.hosts) this.observer.observe(host);
  }

  private release(page: number): void {
    this.held.get(page)?.release();
    this.held.delete(page);
  }

  private async draw(page: number): Promise<void> {
    // 다 그리기 전에 치우라는 요청이 오면 표시만 해 두었다가 끝난 뒤 바로 치운다.
    let cancelled = false;
    this.held.set(page, { release: () => (cancelled = true), ready: false });
    const host = element('div');
    host.style.cssText = 'width:100%;height:100%';
    try {
      const dispose = await this.engine.render(page, host, this.scaleOf(page));
      if (cancelled) return dispose();
      this.hosts[page].replaceChildren(host);
      this.held.set(page, {
        ready: true,
        release: () => {
          dispose();
          this.hosts[page].replaceChildren();
        },
      });
      this.onDraw?.(page);
    } catch (error) {
      console.error(error);
      if (!cancelled) this.hosts[page].replaceChildren(element('p', { className: 'page-error' }, '이 페이지를 표시하지 못했습니다.'));
    }
  }
}
