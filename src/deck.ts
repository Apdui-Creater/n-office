import type { Engine, PageSize } from './engines/types.ts';

export type ShowFit = 'page' | 'width';
export type Cover = 'black' | 'white' | null;

/** 발표에서 지금 보여 주는 자리 */
export interface Position {
  page: number;
  /** 폭 맞춤일 때 페이지 안에서 몇 번째 화면인가(0부터) */
  stop: number;
  fit: ShowFit;
  cover: Cover;
  /** 마지막 페이지를 넘겨 끝 화면을 보여 주는 중 */
  ended: boolean;
}

export interface Size {
  width: number;
  height: number;
}

/** 화면 단위로 내려갈 때, 이어 읽기 쉽게 조금 겹친다. */
const OVERLAP = 0.1;

/** 화면마다 페이지의 어디가 화면 맨 위에 오는지. 페이지 높이를 1로 본다. */
export function stopsOf(page: PageSize, screen: Size, fit: ShowFit): number[] {
  const visible = ((screen.height / screen.width) * page.width) / page.height;
  if (fit === 'page' || !(visible < 0.999)) return [0];
  const count = Math.ceil((1 - visible) / (visible * (1 - OVERLAP)));
  return Array.from({ length: count + 1 }, (_, i) => ((1 - visible) * i) / count);
}

type Pages = Pick<Engine, 'pages' | 'complete' | 'hidden'>;

/** 숨긴 페이지를 건너뛴 앞이나 뒤 페이지 */
export function beside({ pages, hidden }: Pick<Engine, 'pages' | 'hidden'>, page: number, by: 1 | -1): number | undefined {
  page += by;
  while (hidden?.has(page)) page += by;
  return page >= 0 && page < pages.length ? page : undefined;
}

/** 발표를 처음부터 할 때의 페이지. 모두 숨겼으면 맨 앞이다. */
export const firstPage = (engine: Pick<Engine, 'pages' | 'hidden'>): number => beside(engine, -1, 1) ?? 0;

/** 발표의 자리를 옮기는 규칙 */
export class Deck {
  position: Position;
  /** 청중 화면의 크기. 폭 맞춤에서 페이지를 나누는 기준이다. */
  screen: Size;
  onChange?: () => void;
  private engine: Pages;

  constructor(engine: Pages, page: number, fit: ShowFit, screen: Size) {
    this.engine = engine;
    this.screen = screen;
    this.position = { page, stop: 0, fit, cover: null, ended: false };
  }

  get stops(): number {
    return this.stopsAt(this.position.page);
  }

  /** 넘기면 나올 페이지. 마지막이면 undefined */
  get nextPage(): number | undefined {
    return beside(this.engine, this.position.page, 1);
  }

  next(): void {
    const { stop, ended } = this.position;
    if (ended) return;
    const page = this.nextPage;
    if (stop + 1 < this.stops) this.change({ stop: stop + 1 });
    else if (page !== undefined) this.change({ page, stop: 0 });
    else if (this.engine.complete) this.change({ ended: true });
  }

  previous(): void {
    const { stop, ended } = this.position;
    const page = beside(this.engine, this.position.page, -1);
    if (ended) this.change({ ended: false });
    else if (stop > 0) this.change({ stop: stop - 1 });
    else if (page !== undefined) this.change({ page, stop: this.stopsAt(page) - 1 });
  }

  goTo(page: number): void {
    this.change({ page: Math.min(this.engine.pages.length - 1, Math.max(0, page)), stop: 0, ended: false });
  }

  goToFirst(): void {
    this.goTo(firstPage(this.engine));
  }

  goToEnd(): void {
    this.goTo(beside(this.engine, this.engine.pages.length, -1) ?? this.engine.pages.length - 1);
  }

  setFit(fit: ShowFit): void {
    this.change({ fit, stop: 0 });
  }

  /** 화면 크기가 바뀌면 나누는 자리도 바뀌므로, 보던 높이에 가까운 자리로 맞춘다. */
  setScreen(screen: Size): void {
    if (screen.width === this.screen.width && screen.height === this.screen.height) return;
    const { page, stop, fit } = this.position;
    const top = stopsOf(this.engine.pages[page], this.screen, fit)[stop] ?? 0;
    this.screen = screen;
    const stops = stopsOf(this.engine.pages[page], screen, fit);
    const near = stops.findLastIndex((at) => at <= top + 0.001);
    this.change({ stop: Math.max(0, near), cover: this.position.cover });
  }

  toggleCover(cover: 'black' | 'white'): void {
    this.change({ cover: this.position.cover === cover ? null : cover });
  }

  private stopsAt(page: number): number {
    return stopsOf(this.engine.pages[page], this.screen, this.position.fit).length;
  }

  private change(part: Partial<Position>): void {
    // 가린 채로 넘기면 무엇이 나올지 알 수 없으므로, 움직이면 가리기를 푼다.
    this.position = { ...this.position, cover: null, ...part };
    this.onChange?.();
  }
}

/** 발표 중에 할 수 있는 동작 */
export type Move = 'next' | 'previous' | 'first' | 'last' | 'black' | 'white' | 'end' | { page: number };

const KEYS: Record<string, Move> = {
  ArrowRight: 'next',
  ArrowDown: 'next',
  Space: 'next',
  ' ': 'next',
  PageDown: 'next',
  ArrowLeft: 'previous',
  ArrowUp: 'previous',
  PageUp: 'previous',
  Backspace: 'previous',
  Home: 'first',
  End: 'last',
  KeyB: 'black',
  Period: 'black',
  KeyW: 'white',
  Comma: 'white',
  Escape: 'end',
};

/** 누른 키를 동작으로 바꾼다. 한글 입력 상태에서도 되도록 글자가 아니라 키의 자리를 본다. */
export class Keys {
  private digits = '';

  /** 정한 동작이 없으면 undefined */
  press({ key, code }: { key: string; code: string }): Move | undefined {
    if (/^\d$/.test(key)) {
      this.digits = (this.digits + key).slice(-5);
      return undefined;
    }
    const page = Number(this.digits);
    this.digits = '';
    if (key === 'Enter') return page ? { page: page - 1 } : 'next';
    // 리모컨은 code 없이 key 만 보내기도 한다.
    return KEYS[code] ?? KEYS[key];
  }
}

export function move(deck: Deck, to: Exclude<Move, 'end'>): void {
  if (typeof to === 'object') deck.goTo(to.page);
  else if (to === 'next') deck.next();
  else if (to === 'previous') deck.previous();
  else if (to === 'first') deck.goToFirst();
  else if (to === 'last') deck.goToEnd();
  else deck.toggleCover(to);
}
