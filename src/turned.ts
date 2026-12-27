import type { Box } from './engines/text.ts';
import type { Engine, Limit, PageSize, PageText } from './engines/types.ts';

/** 페이지마다 오른쪽으로 몇 번(90도씩) 돌렸는지. rest 는 아직 정해지지 않은 뒤쪽 페이지에 쓴다. */
export interface Turns {
  pages: number[];
  rest: number;
}

const around = (turns: number) => ((turns % 4) + 4) % 4;

export const turnOf = ({ pages, rest }: Turns, page: number): number => pages[page] ?? rest;

/** 돌리기 전 크기가 `size` 인 페이지 안의 자리가, 돌린 뒤에 놓이는 자리 */
export function turnBox({ x, y, w, h }: Box, { width, height }: PageSize, turns: number): Box {
  switch (turns) {
    case 1:
      return { x: height - y - h, y: x, w: h, h: w };
    case 2:
      return { x: width - x - w, y: height - y - h, w, h };
    case 3:
      return { x: y, y: width - x - w, w: h, h: w };
    default:
      return { x, y, w, h };
  }
}

/** 문서를 돌려서 보여 준다. 화면 쪽 코드는 돌린 줄 모르고, 원본 파일은 그대로다. */
export class TurnedEngine implements Engine {
  readonly pages: PageSize[] = [];
  onProgress?: (error?: unknown) => void;
  readonly placeOf?: (page: number) => string;
  readonly notes?: () => Promise<string[]>;
  private inner: Engine;
  private own: Turns;

  constructor(inner: Engine, turns: Turns = { pages: [], rest: 0 }) {
    this.inner = inner;
    this.own = { pages: [...turns.pages], rest: turns.rest };
    if (inner.placeOf) this.placeOf = (page) => inner.placeOf!(page);
    if (inner.notes) this.notes = () => inner.notes!();
    this.grow();
    inner.onProgress = (error) => {
      this.grow();
      this.onProgress?.(error);
    };
  }

  /** 다른 화면이나 도구에 넘길 사본 */
  get turns(): Turns {
    return { pages: [...this.own.pages], rest: this.own.rest };
  }

  /** 지금 있는 페이지 가운데 돌린 것이 있는가 */
  get changed(): boolean {
    return this.pages.some((_, page) => turnOf(this.own, page) > 0);
  }

  /** 고른 페이지를 돌린다. 고르지 않으면 앞으로 늘어날 페이지까지 모두 돌린다. */
  turn(by: number, pages?: readonly number[]): void {
    const turned = this.pages.map((_, page) => turnOf(this.own, page));
    for (const page of pages ?? turned.keys()) turned[page] = around(turned[page] + by);
    this.set({ pages: turned, rest: pages ? this.own.rest : around(this.own.rest + by) });
  }

  reset(): void {
    this.set({ pages: [], rest: 0 });
  }

  get complete(): boolean {
    return this.inner.complete;
  }

  get hidden(): ReadonlySet<number> | undefined {
    return this.inner.hidden;
  }

  get limits(): readonly Limit[] {
    return this.inner.limits;
  }

  get checked(): Promise<void> | undefined {
    return this.inner.checked;
  }

  async render(page: number, host: HTMLElement, scale: number): Promise<() => void> {
    const turns = turnOf(this.own, page);
    if (!turns) return this.inner.render(page, host, scale);
    const { width, height } = this.inner.pages[page];
    const turned = this.pages[page];
    const sheet = document.createElement('div');
    sheet.style.cssText = `position:absolute;left:50%;top:50%;width:${width * scale}px;height:${height * scale}px;transform:translate(-50%,-50%) rotate(${turns * 90}deg)`;
    const frame = document.createElement('div');
    frame.style.cssText = `position:relative;overflow:hidden;width:${turned.width * scale}px;height:${turned.height * scale}px`;
    frame.append(sheet);
    host.append(frame);
    return this.inner.render(page, sheet, scale);
  }

  async text(page: number): Promise<PageText> {
    const found = await this.inner.text(page);
    // 한 번 읽은 글을 돌린 뒤에도 그대로 쓰므로, 자리는 물을 때마다 센다.
    return { text: found.text, boxes: (from, to) => found.boxes(from, to).map((box) => turnBox(box, this.inner.pages[page], turnOf(this.own, page))) };
  }

  outline() {
    return this.inner.outline();
  }

  get encrypted(): boolean {
    return !!this.inner.encrypted;
  }

  turnsOf(page: number): number {
    return turnOf(this.own, page);
  }

  copyBlocked(page: number): boolean {
    return !!this.inner.copyBlocked?.(page);
  }

  close(): void {
    this.inner.close();
  }

  private set(turns: Turns): void {
    this.own = turns;
    this.pages.length = 0;
    this.grow();
  }

  private grow(): void {
    for (let page = this.pages.length; page < this.inner.pages.length; page++) {
      const { width, height } = this.inner.pages[page];
      this.pages.push(turnOf(this.own, page) % 2 ? { width: height, height: width } : { width, height });
    }
  }
}
