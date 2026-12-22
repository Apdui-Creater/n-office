import { element } from '../dom.ts';
import { moved } from './order.ts';

/** 끌기로 보는 움직임. 이보다 적게 움직이면 누른 것이다. */
const SLACK = 6;
const EDGE = 48;

/**
 * 카드를 늘어놓고 끌어서 순서를 바꾸는 판.
 * 파일을 끌어다 놓는 기능을 쓰는 창에서는 브라우저의 끌어 놓기가 돌지 않아 마우스 움직임을 직접 따른다.
 */
export class Grid<T extends object> {
  readonly box = element('div', { className: 'cards' });
  items: readonly T[] = [];
  chosen = new Set<T>();
  /** 순서를 바꾸거나 고를 수 없는 동안 */
  locked = false;
  onChoose?: () => void;
  onMove?: (items: T[]) => void;

  private cards = new Map<T, HTMLElement>();
  private make: (item: T) => HTMLElement;
  private drop: (card: HTMLElement) => void;
  private last: T | undefined;
  private line = element('div', { className: 'drop-line' });
  private drag: { item: T; x: number; y: number; id: number; moving: boolean; to: number } | undefined;
  private frame = 0;

  /** `make` 는 카드를 만들고, `drop` 은 버리는 카드를 치운다. */
  constructor(make: (item: T) => HTMLElement, drop: (card: HTMLElement) => void) {
    this.make = make;
    this.drop = drop;
    this.box.addEventListener('pointerdown', this.press);
    this.box.addEventListener('pointermove', this.follow);
    this.box.addEventListener('pointerup', this.release);
    this.box.addEventListener('pointercancel', () => this.cancel());
    this.box.addEventListener('click', this.click);
  }

  card(item: T): HTMLElement | undefined {
    return this.cards.get(item);
  }

  /** 남은 카드는 다시 만들지 않고 자리만 옮긴다. */
  show(items: readonly T[]): void {
    this.cancel();
    this.items = items;
    const now = new Set(items);
    for (const [item, card] of this.cards) {
      if (now.has(item)) continue;
      this.drop(card);
      card.remove();
      this.cards.delete(item);
      this.chosen.delete(item);
    }
    if (this.last && !now.has(this.last)) this.last = undefined;
    for (const [i, item] of items.entries()) {
      let card = this.cards.get(item);
      if (!card) this.cards.set(item, (card = this.make(item)));
      if (this.box.children[i] !== card) this.box.insertBefore(card, this.box.children[i] ?? null);
    }
    this.paint();
  }

  choose(items: Iterable<T>): void {
    this.chosen = new Set(items);
    this.paint();
    this.onChoose?.();
  }

  /** 끌던 것을 제자리에 둔다. 끌고 있었는지 알려 준다. */
  cancel(): boolean {
    const was = !!this.drag?.moving;
    cancelAnimationFrame(this.frame);
    this.drag = undefined;
    this.line.remove();
    this.box.classList.remove('dragging');
    this.paint();
    return was;
  }

  private paint(): void {
    const held = this.drag?.moving ? this.held(this.drag.item) : undefined;
    for (const [item, card] of this.cards) {
      card.ariaPressed = String(this.chosen.has(item));
      card.classList.toggle('held', !!held?.has(item));
    }
  }

  /** 고른 카드를 끌면 고른 것이 모두 따라온다. */
  private held(item: T): Set<T> {
    return this.chosen.has(item) ? this.chosen : new Set([item]);
  }

  private itemAt(target: EventTarget | null): T | undefined {
    const card = (target as Element | null)?.closest('.card');
    for (const [item, each] of this.cards) if (each === card) return item;
    return undefined;
  }

  private press = (event: PointerEvent) => {
    if (event.button !== 0 || this.locked || (event.target as Element).closest('.card-tool')) return;
    const item = this.itemAt(event.target);
    if (item) this.drag = { item, x: event.clientX, y: event.clientY, id: event.pointerId, moving: false, to: -1 };
  };

  private follow = (event: PointerEvent) => {
    const { drag } = this;
    if (!drag || drag.id !== event.pointerId) return;
    if (!drag.moving) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < SLACK) return;
      drag.moving = true;
      this.box.setPointerCapture(event.pointerId);
      this.box.classList.add('dragging');
      this.paint();
    }
    drag.x = event.clientX;
    drag.y = event.clientY;
    this.aim();
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(this.scroll);
  };

  /** 끌던 채로 위아래 끝에 있으면 저절로 넘긴다. */
  private scroll = () => {
    const { drag } = this;
    if (!drag?.moving) return;
    const { top, bottom } = this.box.getBoundingClientRect();
    const by = drag.y < top + EDGE ? -14 : drag.y > bottom - EDGE ? 14 : 0;
    if (!by) return;
    const before = this.box.scrollTop;
    this.box.scrollTop += by;
    if (this.box.scrollTop === before) return;
    this.aim();
    this.frame = requestAnimationFrame(this.scroll);
  };

  /** 놓을 자리를 찾아 줄을 긋는다. 읽는 순서로 처음 만나는, 마우스보다 뒤에 있는 카드 앞이다. */
  private aim(): void {
    const drag = this.drag!;
    const outer = this.box.getBoundingClientRect();
    const spots = this.items.map((item) => this.cards.get(item)!.getBoundingClientRect());
    const found = spots.findIndex((spot) => drag.y < spot.top || (drag.y < spot.bottom && drag.x < spot.left + spot.width / 2));
    drag.to = found < 0 ? spots.length : found;
    // 줄의 맨 끝에 놓을 때는 다음 줄 앞이 아니라 그 줄 끝에 보인다.
    const before = spots[drag.to - 1];
    const atEnd = before && (found < 0 || (drag.y < before.bottom && drag.y >= before.top));
    const near = atEnd ? before : spots[drag.to];
    const x = atEnd ? near.right + 5 : near.left - 8;
    this.line.style.cssText = `left:${x - outer.left + this.box.scrollLeft}px;top:${near.top - outer.top + this.box.scrollTop}px;height:${near.height}px`;
    this.box.append(this.line);
  }

  private release = (event: PointerEvent) => {
    const { drag } = this;
    if (!drag || drag.id !== event.pointerId) return;
    const items = drag.moving ? moved(this.items, this.held(drag.item), drag.to) : undefined;
    if (drag.moving) this.dropped = true;
    setTimeout(() => (this.dropped = false));
    this.cancel();
    if (items?.some((item, i) => item !== this.items[i])) this.onMove?.(items);
  };

  /** 끌어 놓은 뒤에 따라오는 누름은 고른 것이 아니다. */
  private dropped = false;

  private click = (event: MouseEvent) => {
    if (this.dropped || this.locked || (event.target as Element).closest('.card-tool')) return;
    const item = this.itemAt(event.target);
    if (!item) return;
    const chosen = new Set(this.chosen);
    if (event.shiftKey && this.last) {
      const [from, to] = [this.items.indexOf(this.last), this.items.indexOf(item)].sort((a, b) => a - b);
      for (const each of this.items.slice(from, to + 1)) chosen.add(each);
    } else {
      if (!chosen.delete(item)) chosen.add(item);
      this.last = item;
    }
    this.choose(chosen);
  };
}
