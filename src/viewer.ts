import { element } from './dom.ts';
import type { Box } from './engines/text.ts';
import type { Engine } from './engines/types.ts';
import { LazyPages } from './lazy.ts';

const MIN_SCALE = 0.25;
const MAX_SCALE = 4;
const GAP = 16;

export interface Mark {
  box: Box;
  /** 지금 보고 있는 결과 */
  strong: boolean;
  /** 칠한 색. 없으면 찾은 곳의 색 */
  color?: string;
  /** 지금 고른 글 */
  picked?: boolean;
  /** 메모가 붙은 자리의 끝에 작은 쪽지를 그린다. */
  noted?: boolean;
}

export type Fit = 'width' | 'page' | undefined;

/** 페이지를 위아래로 이어 보여 주고, 보이는 페이지와 그 이웃만 그린다. */
export class PageView {
  private hosts: HTMLElement[] = [];
  private pages: LazyPages;
  /** 여러 페이지가 한 화면에 보이면 스크롤 자리만으로는 어느 페이지를 골랐는지 알 수 없다. */
  private chosen: { page: number; top: number } | undefined;
  private resize: ResizeObserver;
  /** 다른 화면에 가려진 동안 보던 페이지. 가려지면 스크롤 자리가 사라져 페이지를 셀 수 없다. */
  private away: number | undefined;
  /** 창 크기에 맞추는 중이면 그 방식, 직접 고른 확대율이면 undefined */
  fit: Fit = 'width';
  scale = 1;
  onChange?: () => void;
  /** 처음으로 한 페이지를 다 그렸을 때 한 번 불린다. */
  onFirstDraw?: () => void;
  /** 페이지 위에 표시할 자리 */
  marksOn?: (page: number) => Promise<Mark[]>;

  private scroller: HTMLElement;
  private list: HTMLElement;
  private engine: Engine;

  constructor(scroller: HTMLElement, list: HTMLElement, engine: Engine) {
    this.scroller = scroller;
    this.list = list;
    this.engine = engine;
    list.replaceChildren();
    this.pages = new LazyPages(engine, scroller, () => this.scale);
    this.pages.onDraw = (page) => {
      void this.paintMarks(page);
      this.onFirstDraw?.();
      this.onFirstDraw = undefined;
    };
    this.resize = new ResizeObserver(() => this.away === undefined && this.fit && this.setFit(this.fit));
    this.addPages();
    this.setFit('width');
    this.choose(0);
    this.resize.observe(scroller);
    scroller.addEventListener('scroll', this.scrolled);
  }

  private scrolled = () => {
    if (this.away !== undefined) return;
    if (this.chosen && Math.abs(this.scroller.scrollTop - this.chosen.top) > 1) this.chosen = undefined;
    this.onChange?.();
  };

  /** 페이지의 크기나 방향이 바뀌었을 때 부른다. 보던 페이지는 그대로 보인다. */
  resized(): void {
    const { current: page, fit } = this;
    this.pages.releaseAll();
    this.hosts.forEach((_, i) => this.applySize(i));
    this.pages.watch();
    this.goTo(page);
    if (fit) this.setFit(fit);
    this.center();
    this.goTo(page);
  }

  /** 스크롤을 움직이기 전까지 이 페이지를 보고 있는 것으로 친다. */
  private choose(page: number): void {
    this.chosen = { page, top: this.scroller.scrollTop };
    this.onChange?.();
  }

  get pageCount(): number {
    return this.hosts.length;
  }

  /** 골라서 간 페이지. 고르지 않았으면 화면 가운데에 걸린 페이지(0부터) */
  get current(): number {
    if (this.away !== undefined) return this.away;
    if (this.chosen) return this.chosen.page;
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

  /** 엔진이 새로 알려 준 페이지를 뒤에 붙인다. */
  addPages(): void {
    const added = document.createDocumentFragment();
    for (let i = this.hosts.length; i < this.engine.pages.length; i++) {
      const host = element('div', { className: 'page', onclick: () => this.choose(i) });
      this.hosts.push(host);
      this.applySize(i);
      this.pages.add(host);
      added.append(host);
    }
    this.list.append(added);
    this.center();
    this.onChange?.();
  }

  /** 다른 화면이 이 화면을 가리기 전에 부른다. */
  leave(): void {
    this.away = this.current;
  }

  /** 다시 보인 뒤에 부른다. 그사이 창 크기가 바뀌었을 수 있다. */
  comeBack(): void {
    const page = this.current;
    this.away = undefined;
    this.chosen = { page, top: this.scroller.scrollTop };
    if (this.fit) this.setFit(this.fit);
    this.goTo(page);
  }

  goTo(page: number): void {
    const index = Math.min(this.hosts.length - 1, Math.max(0, page));
    this.scroller.scrollTop = this.hosts[index].offsetTop - GAP / 2;
    this.choose(index);
  }

  /** 페이지 안의 자리가 화면 위쪽 3분의 1쯤에 오게 한다. 이미 보이면 움직이지 않는다. */
  reveal(page: number, box: Box): void {
    const { scrollTop, clientHeight, scrollLeft, clientWidth } = this.scroller;
    const host = this.hosts[page];
    const top = host.offsetTop + box.y * this.scale;
    if (top < scrollTop || top + box.h * this.scale > scrollTop + clientHeight) {
      this.scroller.scrollTop = top - clientHeight / 3;
    }
    const left = host.offsetLeft + box.x * this.scale;
    if (left < scrollLeft || left + box.w * this.scale > scrollLeft + clientWidth) this.scroller.scrollLeft = left - GAP;
    this.choose(page);
  }

  /** 화면의 한 점이 어느 페이지의 어디인지(확대율 100%일 때의 px). 페이지 밖이면 가장 가까운 페이지의 바깥 자리다. */
  spotAt(clientX: number, clientY: number): { page: number; x: number; y: number } {
    let low = 0;
    let high = this.hosts.length - 1;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.hosts[mid].getBoundingClientRect().bottom < clientY) low = mid + 1;
      else high = mid;
    }
    const { left, top } = this.hosts[low].getBoundingClientRect();
    return { page: low, x: (clientX - left) / this.scale, y: (clientY - top) / this.scale };
  }

  /** 정해 둔 페이지를 기준으로 본 자리. 페이지 밖일 수도 있다. */
  spotOn(page: number, clientX: number, clientY: number): { x: number; y: number } {
    const { left, top } = this.hosts[page].getBoundingClientRect();
    return { x: (clientX - left) / this.scale, y: (clientY - top) / this.scale };
  }

  /** 페이지 안의 자리가 놓인, 스크롤하는 판에서의 자리(px) */
  boardAt(page: number, { x, y, w, h }: Box): Box {
    const { offsetLeft, offsetTop } = this.hosts[page];
    return { x: offsetLeft + x * this.scale, y: offsetTop + y * this.scale, w: w * this.scale, h: h * this.scale };
  }

  hostOf(page: number): HTMLElement {
    return this.hosts[page];
  }

  /** 표시할 자리가 바뀌었을 때 부른다. */
  refreshMarks(): void {
    for (const page of this.pages.drawn) void this.paintMarks(page);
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
    // 보던 자리를 그대로 두려고, 지금 페이지의 어디쯤을 보고 있었는지 기억한다.
    const anchor = this.hosts[this.current];
    const offset = (this.scroller.scrollTop - anchor.offsetTop) / this.scale;
    this.scale = next;
    this.pages.releaseAll();
    this.hosts.forEach((_, i) => this.applySize(i));
    this.scroller.scrollTop = anchor.offsetTop + offset * next;
    if (this.chosen) this.chosen.top = this.scroller.scrollTop;
    this.center();
    this.pages.watch();
    this.onChange?.();
  }

  /** 가로 페이지가 섞여 창보다 넓어지면 가운데를 보여 준다. */
  private center(): void {
    this.scroller.scrollLeft = (this.scroller.scrollWidth - this.scroller.clientWidth) / 2;
  }

  private applySize(index: number): void {
    const { width, height } = this.engine.pages[index];
    const { style } = this.hosts[index];
    style.width = `${width * this.scale}px`;
    style.height = `${height * this.scale}px`;
  }

  private async paintMarks(page: number): Promise<void> {
    const marks = (await this.marksOn?.(page)) ?? [];
    const host = this.hosts[page];
    host.querySelector(':scope > .marks')?.remove();
    if (!marks.length || !this.pages.drawn.includes(page)) return;
    const { width, height } = this.engine.pages[page];
    const layer = element('div', { className: 'marks' });
    for (const { box, strong, color, picked, noted } of marks) {
      const mark = element('div', { className: ['mark', strong && 'strong', picked && 'picked', noted && 'noted'].filter(Boolean).join(' ') });
      if (color) mark.style.background = color;
      // 비율로 두면 확대율이 바뀌어도 그대로 맞는다.
      mark.style.left = `${(box.x / width) * 100}%`;
      mark.style.top = `${(box.y / height) * 100}%`;
      mark.style.width = `${(box.w / width) * 100}%`;
      mark.style.height = `${(box.h / height) * 100}%`;
      layer.append(mark);
    }
    host.append(layer);
  }
}
