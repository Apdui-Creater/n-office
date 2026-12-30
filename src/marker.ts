import { Caret } from './caret.ts';
import type { Content } from './content.ts';
import { copyText } from './copy.ts';
import { button, element } from './dom.ts';
import type { Engine, PageText } from './engines/types.ts';
import type { Box } from './engines/text.ts';
import { around, byPlace, hides, joined, LIGHTS, painted, placeIn, trimmed, wordAt, type Light, type Span } from './lights.ts';
import { markOf } from './note-links.ts';
import type { Notebook } from './notebook.ts';
import { penCursor, penWidth } from './pen.ts';
import { turnBox } from './turned.ts';
import type { Mark, PageView } from './viewer.ts';

/** 이만큼 움직이기 전에는 끈 것이 아니라 누른 것이다. */
const SLACK = 4;
/** 끌다가 위아래 끝에 다가가면 저절로 넘긴다. */
const EDGE = 28;
/** 글자 자리를 기억해 두는 페이지 수 */
const KEPT = 24;

/** 한 문서의 기록. 묶음에서는 여러 개이고 first 는 묶음에서 그 문서가 시작하는 페이지다. */
export interface Shelf {
  book: Notebook;
  first: number;
}

/** 형광펜 하나와, 그것이 든 기록 */
export interface Item {
  light: Light;
  shelf: Shelf;
}

/** 칠한 곳 하나를 새 PDF 에 얹을 모양. 자리는 보이는 페이지에 대한 비율이다. */
export interface Stroke {
  page: number;
  rect: { x: number; y: number; w: number; h: number };
  color: string;
  memo: string;
}

type Point = { page: number; at: number };

/** 펜으로 긋는 한 줄. area 는 펜이 지나간 자리이고, 위아래로 흔들린 것은 셈하지 않는다. */
interface Line {
  page: number;
  start: { x: number; y: number };
  from: { x: number; y: number };
  area: Box;
  moving: boolean;
  spans: [from: number, to: number][];
  /** 지나간 자리에 글이 없을 때 칠할 띠 */
  band?: Box;
}

/** 문서 위에서 글을 끌어 고르고, 복사하고, 형광펜을 칠하고, 메모를 붙인다. */
export class Marker {
  onChange?: () => void;
  /** 형광펜을 들거나 놓았다. */
  onPen?: (color: string | undefined) => void;
  private view: PageView;
  private engine: Engine;
  private content: Content;
  private shelves: readonly Shelf[];
  private scroller: HTMLElement;
  /** 글을 읽다가 실패한 페이지. 글자가 없는 페이지와 달리 칠하지 못한다. */
  private unread = new Set<number>();
  private carets = new Map<number, Promise<Caret>>();
  /** 고른 글의 양 끝. 뒤쪽이 먼저일 수도 있다. */
  private picked: { from: Point; to: Point } | undefined;
  private drag: { x: number; y: number; from: Promise<Point>; moving: boolean; last: PointerEvent } | undefined;
  /** 들고 있는 형광펜의 색 */
  private pen: string | undefined;
  private line: Line | undefined;
  /** 펜으로 그은 차례. 되돌릴 때 지울 것과 되살릴 것이다. */
  private drawn: { shelf: Shelf; added: number[]; covered: Light[] }[] = [];
  private aiming: Promise<void> = Promise.resolve();
  private frame = 0;
  private painting = 0;
  private bar = element('div', { className: 'pick-bar', hidden: true });
  /** 단추 줄이 붙어 있는 자리 */
  private anchor: { page: number; box: Box } | undefined;
  /** 메모를 고치고 있는 형광펜 */
  private open: Item | undefined;

  constructor(scroller: HTMLElement, list: HTMLElement, view: PageView, engine: Engine, content: Content, shelves: readonly Shelf[]) {
    this.scroller = scroller;
    this.view = view;
    this.engine = engine;
    this.content = content;
    this.shelves = shelves;
    list.append(this.bar);
    scroller.addEventListener('pointerdown', this.press);
    scroller.addEventListener('pointermove', this.hover);
    scroller.addEventListener('dblclick', this.word);
  }

  // ── 보여 주기 ──

  /** 뷰어가 페이지를 그릴 때마다 묻는다. */
  async marksOn(page: number): Promise<Mark[]> {
    const lights = this.itemsOn(page);
    const span = this.spanOn(page);
    const line = this.line?.page === page ? this.line : undefined;
    const marks: Mark[] = line?.band ? [{ box: line.band, strong: false, color: this.pen }] : [];
    if (!lights.length && !span && !line?.spans.length) return marks;
    const text = await this.textOf(page);
    for (const { light } of lights) {
      const boxes = this.boxesOf(light, page, text);
      boxes.forEach((box, i) => marks.push({ box, strong: false, color: light.color, noted: !!light.memo && i === boxes.length - 1 }));
    }
    for (const place of line?.spans ?? []) for (const box of text.boxes(...place)) marks.push({ box, strong: false, color: this.pen });
    if (span) for (const box of text.boxes(span.from, Math.min(span.to, text.text.length))) marks.push({ box, strong: false, picked: true });
    return marks;
  }

  /** 모든 형광펜. 자리를 잃은 것이 뒤에 온다. */
  get items(): Item[] {
    return this.shelves.flatMap((shelf) => [...shelf.book.lights].sort(byPlace).map((light) => ({ light, shelf })));
  }

  pageOf({ light, shelf }: Item): number | undefined {
    return light.page === null ? undefined : shelf.first + light.page;
  }

  async quoteOf(item: Item): Promise<string> {
    const page = this.pageOf(item);
    if (item.light.area) return '글자가 없는 곳에 칠한 표시';
    if (page === undefined || page >= this.engine.pages.length) return item.light.quote;
    const { text } = await this.content.textOf(page);
    const place = placeIn(text, item.light);
    return place ? text.slice(...place) : item.light.quote;
  }

  /** 기록이 바뀌었을 때 부른다. */
  refresh(): void {
    if (this.open && !this.find(this.open)) this.close();
    this.paint();
    this.onChange?.();
  }

  /** 페이지의 크기나 방향, 확대율이 바뀌었을 때 부른다. */
  moved(turned = false): void {
    if (turned) this.carets.clear();
    if (turned) this.clear();
    else this.settle();
  }

  async show(item: Item): Promise<void> {
    const page = this.pageOf(item);
    if (page === undefined || page >= this.engine.pages.length) return;
    const boxes = this.boxesOf(item.light, page, await this.textOf(page));
    this.view.goTo(page);
    if (!boxes.length) return;
    this.view.reveal(page, boxes[0]);
    this.card(item, page, boxes[boxes.length - 1]);
  }

  /** 칠한 것을 모두 새 PDF 에 얹을 모양으로. lost 는 자리를 찾지 못해 넣지 못한 표시의 수 */
  async strokes(): Promise<{ strokes: Stroke[]; lost: number }> {
    const strokes: Stroke[] = [];
    let lost = 0;
    for (const item of this.items) {
      const page = this.pageOf(item);
      if (page === undefined || page >= this.engine.pages.length) {
        lost++;
        continue;
      }
      const boxes = this.boxesOf(item.light, page, await this.textOf(page));
      if (!boxes.length) {
        lost++;
        continue;
      }
      const { width, height } = this.engine.pages[page];
      const { color, memo } = item.light;
      boxes.forEach(({ x, y, w, h }, i) => strokes.push({ page, rect: { x: x / width, y: y / height, w: w / width, h: h / height }, color, memo: i ? '' : memo }));
    }
    return { strokes, lost };
  }

  /** 형광펜을 든다. 색이 없으면 놓는다. */
  hold(color: string | undefined): void {
    this.pen = color;
    this.clear();
    this.scroller.classList.toggle('pen', !!color);
    if (color) this.scroller.style.setProperty('--pen', penCursor(color));
    this.onPen?.(color);
  }

  remove({ light, shelf }: Item): void {
    this.drawn = [];
    this.close();
    shelf.book.lights = shelf.book.lights.filter((each) => each.id !== light.id);
  }

  // ── 고르기 ──

  /** 이 자리에서 다룬 글쇠이면 true */
  key(event: KeyboardEvent): boolean {
    if (event.key === 'Escape' && (this.picked || !this.bar.hidden)) {
      this.clear();
      return true;
    }
    const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
    if (this.pen && !typing) {
      if (event.key === 'Escape') {
        // 긋던 중이면 그 줄만 그만둔다.
        if (this.line?.moving) {
          this.line = undefined;
          this.paint();
        } else this.hold(undefined);
        return true;
      }
      if (event.ctrlKey && event.key.toLowerCase() === 'z') {
        this.undo();
        return true;
      }
    }
    if (event.ctrlKey && event.key.toLowerCase() === 'c' && this.picked && !typing) {
      void this.copy();
      return true;
    }
    return false;
  }

  clear(): void {
    this.picked = undefined;
    this.close();
    this.paint();
  }

  private itemsOn(page: number): Item[] {
    const shelf = this.shelfAt(page);
    return shelf.book.lights.filter((light) => light.page === page - shelf.first).map((light) => ({ light, shelf }));
  }

  private shelfAt(page: number): Shelf {
    return this.shelves.findLast(({ first }) => first <= page)!;
  }

  private find({ light, shelf }: Item): Light | undefined {
    return shelf.book.lights.find(({ id }) => id === light.id);
  }

  /** 이미 칠한 것을 보여 줄 때 쓴다. 글을 읽지 못하면 글에 맞춘 표시만 보이지 않는다. */
  private textOf(page: number): Promise<PageText> {
    return this.content.textOf(page).catch((error) => (console.error(error), { text: '', boxes: () => [] }));
  }

  /** 칠한 자리. 문서가 바뀌어 맞지 않으면 없다. */
  private boxesOf(light: Light, page: number, text: PageText): Box[] {
    if (light.area) return [this.shown(light.area, page)];
    const place = placeIn(text.text, light);
    return place ? text.boxes(...place) : [];
  }

  /** 돌리지 않은 페이지에 대한 비율로 적은 자리가 지금 놓인 곳(px) */
  private shown({ x, y, w, h }: Box, page: number): Box {
    const turns = this.engine.turnsOf?.(page) ?? 0;
    const now = this.engine.pages[page];
    const [width, height] = turns % 2 ? [now.height, now.width] : [now.width, now.height];
    return turnBox({ x: x * width, y: y * height, w: w * width, h: h * height }, { width, height }, turns);
  }

  /** 보이는 자리(px)를, 돌리지 않은 페이지에 대한 비율로 */
  private stored(box: Box, page: number): Box {
    const turns = this.engine.turnsOf?.(page) ?? 0;
    const now = this.engine.pages[page];
    const [width, height] = turns % 2 ? [now.height, now.width] : [now.width, now.height];
    const { x, y, w, h } = turnBox(box, now, (4 - turns) % 4);
    return { x: x / width, y: y / height, w: w / width, h: h / height };
  }

  private caretOf(page: number): Promise<Caret> {
    let known = this.carets.get(page);
    if (!known) {
      known = this.content.textOf(page).then((text) => (this.unread.delete(page), new Caret(text)), (error) => {
        // 읽지 못한 것은 기억하지 않고 다음에 다시 읽는다.
        console.error(error);
        this.carets.delete(page);
        this.unread.add(page);
        return new Caret({ text: '', boxes: () => [] });
      });
      this.carets.set(page, known);
      if (this.carets.size > KEPT) this.carets.delete(this.carets.keys().next().value!);
    }
    return known;
  }

  private async pointAt(clientX: number, clientY: number): Promise<Point> {
    const { page, x, y } = this.view.spotAt(clientX, clientY);
    return { page, at: (await this.caretOf(page)).near(x, y) ?? 0 };
  }

  private press = (event: PointerEvent) => {
    const target = event.target as Element;
    if (event.button !== 0 || event.pointerType === 'touch' || this.bar.contains(target)) return;
    this.clear();
    if (!target.closest('.page')) return;
    if (this.pen) return this.draw(event, this.pen);
    this.drag = { x: event.clientX, y: event.clientY, from: this.pointAt(event.clientX, event.clientY), moving: false, last: event };
    this.drag.from.catch(console.error);
    window.addEventListener('pointermove', this.follow);
    window.addEventListener('pointerup', this.release);
    window.addEventListener('pointercancel', this.release);
  };

  /** 펜을 댄 자리부터 움직인 만큼, 댄 글줄을 따라 곧게 칠한다. 글이 없으면 댄 높이에서 가로로 곧게 칠한다. */
  private draw(event: PointerEvent, color: string): void {
    const { page, x, y } = this.view.spotAt(event.clientX, event.clientY);
    const line: Line = (this.line = { page, start: { x: event.clientX, y: event.clientY }, from: { x, y }, area: { x, y, w: 0, h: 0 }, moving: false, spans: [] });
    const { width, height } = this.engine.pages[page];
    const thick = penWidth(width, height);
    const caret = this.caretOf(page);
    let known: Caret | undefined;
    const lay = () => {
      line.spans = known?.swath(known.row(x, y), line.area) ?? [];
      const [left, right] = [Math.max(0, line.area.x), Math.min(width, line.area.x + line.area.w)];
      line.band = line.spans.length || right <= left || (known && this.unread.has(page)) ? undefined : { x: left, y: Math.max(0, Math.min(height - thick, y - thick / 2)), w: right - left, h: thick };
      this.paint();
    };
    let reached: Promise<void> = Promise.resolve();
    const move = (next: PointerEvent) => {
      if (this.line !== line) return;
      line.moving ||= Math.hypot(next.clientX - line.start.x, next.clientY - line.start.y) >= SLACK;
      if (!line.moving) return;
      const spot = this.view.spotOn(page, next.clientX, next.clientY);
      const [left, top] = [Math.min(line.area.x, spot.x), Math.min(line.area.y, spot.y)];
      line.area = { x: left, y: top, w: Math.max(line.area.x + line.area.w, spot.x) - left, h: Math.max(line.area.y + line.area.h, spot.y) - top };
      // 글을 읽는 동안에도 긋는 것은 바로 보여 준다.
      if (!known) lay();
      reached = caret.then((read) => {
        if (this.line !== line) return;
        known = read;
        lay();
      });
      reached.catch(console.error);
    };
    const end = (last: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (last.type === 'pointerup') move(last);
      void reached.then(async () => {
        if (this.line !== line) return;
        if (last.type === 'pointerup' && !line.moving) await this.tap(last.clientX, last.clientY);
        else if (last.type === 'pointerup') await this.ink(line, color);
        if (this.line === line) this.line = undefined;
        this.paint();
      }).catch(console.error);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }

  private async ink({ page, from, spans, band }: Pick<Line, 'page' | 'from' | 'spans' | 'band'>, color: string): Promise<void> {
    const trouble = this.trouble([{ page, from: 0, to: 0 }]) ?? (this.unread.has(page) ? '이 페이지의 글을 읽지 못해 칠하지 않았습니다. 다시 그어 보고, 그래도 안 되면 문서를 닫았다가 다시 열어 주세요.' : undefined);
    if (trouble) {
      this.place(page, { ...from, w: 0, h: 0 }, element('span', { role: 'status' }, trouble));
      return;
    }
    const shelf = this.shelfAt(page);
    const before = shelf.book.lights;
    const added = band ? await this.addBand(page, band, color) : await this.addText(page, spans, color);
    if (!added.length) return;
    const now = shelf.book.lights;
    this.drawn.push({ shelf, added, covered: before.filter((light) => !now.some(({ id }) => id === light.id)) });
  }

  private async addText(page: number, spans: Line['spans'], color: string): Promise<number[]> {
    const { text } = await this.content.textOf(page);
    // 같은 색으로 이어 그으면 하나로 잇는다. 따로 두면 겹친 곳이 짙어진다.
    const same = this.itemsOn(page).flatMap(({ light }) => (light.color === color && !light.memo && !light.area ? [placeIn(text, light) ?? []] : []));
    const kept = spans.flatMap(([from, to]) => {
      for (const [start, end] of same) if (start! < to && end! > from) [from, to] = [Math.min(from, start!), Math.max(to, end!)];
      const span = trimmed({ page, from, to }, text);
      return span ? [{ ...span, text: text.slice(span.from, span.to) }] : [];
    });
    return (await this.add(kept, color)).map(({ light }) => light.id);
  }

  /** 글이 없는 곳에 그은 띠를 남긴다. */
  private async addBand(page: number, band: Box, color: string): Promise<number[]> {
    // 가로로 거의 움직이지 않은 것은 그은 것이 아니다.
    if (band.w < band.h / 2) return [];
    const { key } = markOf((await this.content.textOf(page)).text);
    const { book, first } = this.shelfAt(page);
    const bands = this.itemsOn(page).flatMap(({ light }) => (light.area && !light.memo ? [{ light, box: this.shown(light.area, page) }] : []));
    const whole = joined(band, bands.filter(({ light }) => light.color === color).map(({ box }) => box));
    const under = new Set(bands.filter(({ box }) => hides(whole, box)).map(({ light }) => light.id));
    const id = nextId(book);
    book.lights = [...book.lights.filter((light) => !under.has(light.id)), { id, page: page - first, from: 0, to: 0, quote: '', before: '', after: '', key, color, memo: '', area: this.stored(whole, page) }];
    return [id];
  }

  /** 펜으로 마지막에 그은 것을 되돌린다. 그 뒤에 메모를 적은 것은 남긴다. */
  private undo(): void {
    const last = this.drawn.pop();
    if (!last || last.shelf.book.locked) return;
    const { book } = last.shelf;
    this.clear();
    book.lights = [...book.lights.filter(({ id, memo }) => memo || !last.added.includes(id)), ...last.covered];
  }

  private follow = (event: PointerEvent) => {
    const { drag } = this;
    if (!drag) return;
    drag.last = event;
    if (!drag.moving) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < SLACK) return;
      drag.moving = true;
      this.frame = requestAnimationFrame(this.roll);
    }
    this.aim();
  };

  /** 끌던 채로 위아래 끝에 있으면 이어서 넘긴다. */
  private roll = () => {
    const { drag, scroller } = this;
    if (!drag?.moving) return;
    const { top, bottom } = scroller.getBoundingClientRect();
    const { clientY } = drag.last;
    const by = clientY < top + EDGE ? clientY - top - EDGE : clientY > bottom - EDGE ? clientY - bottom + EDGE : 0;
    const before = scroller.scrollTop;
    if (by) scroller.scrollTop += Math.max(-30, Math.min(30, by / 2));
    if (scroller.scrollTop !== before) this.aim();
    this.frame = requestAnimationFrame(this.roll);
  };

  private aim(): void {
    const { drag } = this;
    if (!drag) return;
    const { clientX, clientY } = drag.last;
    this.aiming = Promise.all([drag.from, this.pointAt(clientX, clientY)]).then(([from, to]) => {
      // 그사이 다른 곳을 새로 눌렀다.
      if (this.drag !== drag) return;
      this.picked = { from, to };
      this.paint();
    }, console.error);
  }

  private release = (event: PointerEvent) => {
    window.removeEventListener('pointermove', this.follow);
    window.removeEventListener('pointerup', this.release);
    window.removeEventListener('pointercancel', this.release);
    cancelAnimationFrame(this.frame);
    const { drag } = this;
    if (!drag) return;
    if (drag.moving) {
      void this.aiming.then(() => {
        if (this.drag !== drag) return;
        this.drag = undefined;
        return this.offer();
      }).catch(console.error);
      return;
    }
    this.drag = undefined;
    if (event.type === 'pointerup') void this.tap(event.clientX, event.clientY).catch(console.error);
  };

  private word = (event: MouseEvent) => {
    if (!(event.target as Element).closest('.page')) return;
    void (async () => {
      const { page, x, y } = this.view.spotAt(event.clientX, event.clientY);
      const caret = await this.caretOf(page);
      if (!caret.over(x, y)) return;
      const [from, to] = wordAt(caret.text, caret.letter(x, y)!);
      if (this.pen) {
        this.clear();
        return this.ink({ page, from: { x, y }, spans: [[from, to]] }, this.pen);
      }
      this.picked = { from: { page, at: from }, to: { page, at: to } };
      this.paint();
      await this.offer();
    })().catch(console.error);
  };

  /** 칠한 곳을 누르면 메모를 연다. */
  private async tap(clientX: number, clientY: number): Promise<void> {
    const { page, x, y } = this.view.spotAt(clientX, clientY);
    const found = await this.itemAt(page, x, y);
    if (found) this.card(found.item, page, found.last);
  }

  private async itemAt(page: number, x: number, y: number): Promise<{ item: Item; last: Box } | undefined> {
    const items = this.itemsOn(page);
    if (!items.length) return undefined;
    const text = await this.textOf(page);
    // 겹쳤으면 나중에 칠한 것
    for (const item of items.reverse()) {
      const boxes = this.boxesOf(item.light, page, text);
      if (boxes.some((box) => x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h)) return { item, last: boxes[boxes.length - 1] };
    }
    return undefined;
  }

  private hover = (event: PointerEvent) => {
    if (event.buttons || event.pointerType === 'touch' || !(event.target as Element).closest('.page')) return;
    const { page, x, y } = this.view.spotAt(event.clientX, event.clientY);
    const host = this.view.hostOf(page);
    void (async () => {
      const over = (await this.caretOf(page)).over(x, y);
      const memo = (await this.itemAt(page, x, y))?.item.light.memo ?? '';
      host.style.cursor = over && !this.pen ? 'text' : '';
      if (host.title !== memo) host.title = memo;
    })().catch(console.error);
  };

  /** 이 페이지에서 고른 부분. 끝을 모르면 무한대이다. */
  private spanOn(page: number): Span | undefined {
    if (!this.picked) return undefined;
    const { from: a, to: b } = this.picked;
    const [from, to] = a.page < b.page || (a.page === b.page && a.at <= b.at) ? [a, b] : [b, a];
    if (page < from.page || page > to.page) return undefined;
    const span = { page, from: page === from.page ? from.at : 0, to: page === to.page ? to.at : Infinity };
    return span.from < span.to ? span : undefined;
  }

  /** 고른 글을 페이지마다 나눈 것 */
  private async spans(): Promise<(Span & { text: string })[]> {
    if (!this.picked) return [];
    const { from, to } = this.picked;
    const spans: (Span & { text: string })[] = [];
    for (let page = Math.min(from.page, to.page); page <= Math.max(from.page, to.page); page++) {
      const span = this.spanOn(page);
      if (!span) continue;
      const { text } = await this.content.textOf(page);
      const kept = trimmed({ ...span, to: Math.min(span.to, text.length) }, text);
      if (kept) spans.push({ ...kept, text: text.slice(kept.from, kept.to) });
    }
    return spans;
  }

  private paint(): void {
    cancelAnimationFrame(this.painting);
    this.painting = requestAnimationFrame(() => this.view.refreshMarks());
  }

  // ── 단추 줄과 메모 ──

  /** 고른 글 아래에 할 일을 보여 준다. */
  private async offer(): Promise<void> {
    const { picked } = this;
    const spans = await this.spans();
    if (picked !== this.picked) return;
    const last = spans.at(-1);
    if (!last) return this.clear();
    const box = (await this.content.textOf(last.page)).boxes(last.from, last.to).at(-1);
    if (picked !== this.picked || !box) return;
    const copy = button('복사', () => void this.copy(), { title: 'Ctrl+C' });
    const memo = button('메모', () => void this.light(LIGHTS[0][1], true));
    this.place(last.page, box, copy, swatches('', (color) => void this.light(color, false)), memo);
  }

  private async copy(): Promise<void> {
    const spans = await this.spans();
    if (!spans.length) return;
    if (spans.some(({ page }) => this.engine.copyBlocked?.(page))) return this.say('만든 사람이 복사를 막아 둔 문서입니다.');
    await copyText(spans.map(({ text }) => text).join('\n')).then(
      () => this.say('복사했습니다.'),
      (error) => (console.error(error), this.say('복사하지 못했습니다.')),
    );
  }

  private async light(color: string, memo: boolean): Promise<void> {
    const spans = await this.spans();
    const trouble = this.trouble(spans);
    if (trouble) return this.say(trouble);
    const [first] = await this.add(spans, color);
    this.clear();
    if (memo && first) await this.show(first);
  }

  /** 칠할 수 없는 까닭 */
  private trouble(spans: Span[]): string | undefined {
    for (const { book } of new Set(spans.map(({ page }) => this.shelfAt(page)))) {
      if (book.locked) return '이 문서가 다른 탭이나 창에도 열려 있어 표시할 수 없습니다. 그곳을 닫고 다시 열어 주세요.';
      if (!book.ready) return '기록을 불러오는 중입니다. 잠시 뒤에 다시 해 주세요.';
    }
    return undefined;
  }

  private async add(spans: (Span & { text: string })[], color: string): Promise<Item[]> {
    const added: Item[] = [];
    for (const { page, from, to, text } of spans) {
      const shelf = this.shelfAt(page);
      const { book } = shelf;
      const id = nextId(book);
      const whole = (await this.content.textOf(page)).text;
      const kept = book.secret ? { quote: '', before: '', after: '' } : { quote: text, ...around(whole, from, to) };
      const light: Light = { id, page: page - shelf.first, from, to, ...kept, key: markOf(whole).key, color, memo: '' };
      book.lights = painted(book.lights, light);
      added.push({ light, shelf });
    }
    return added;
  }

  /** 칠한 곳의 메모와 색을 고친다. */
  private card(item: Item, page: number, box: Box): void {
    const { book } = item.shelf;
    const now = this.find(item);
    if (!now) return;
    this.picked = undefined;
    const change = (next: Partial<Light>) => (book.lights = book.lights.map((light) => (light.id === item.light.id ? { ...light, ...next } : light)));
    const area = element('textarea', { value: now.memo, placeholder: '메모를 적으세요', ariaLabel: '메모', maxLength: 5000, disabled: book.locked });
    area.oninput = () => change({ memo: area.value });
    const parts: Node[] = book.locked
      ? [element('p', { className: 'hint' }, '다른 탭이나 창에도 열려 있어 볼 수만 있습니다.')]
      : [element('div', { className: 'pick-row' }, swatches(now.color, (color) => (change({ color }), this.card(item, page, box))), button('지우기', () => this.remove(item)), button('닫기', () => this.clear()))];
    this.place(page, box, area, ...parts);
    this.bar.classList.add('open');
    this.open = item;
    if (!book.locked) area.focus({ preventScroll: true });
  }

  private place(page: number, box: Box, ...parts: Node[]): void {
    this.bar.classList.remove('open');
    this.open = undefined;
    this.anchor = { page, box };
    this.bar.replaceChildren(...parts);
    this.bar.hidden = false;
    this.settle();
  }

  /** 고른 글 바로 아래, 화면 안에 놓는다. 아래에 자리가 없으면 위에 놓는다. */
  private settle(): void {
    if (!this.anchor || this.bar.hidden) return;
    const { x, y, w, h } = this.view.boardAt(this.anchor.page, this.anchor.box);
    const { scrollLeft, scrollTop, clientWidth, clientHeight } = this.scroller;
    const { offsetWidth, offsetHeight } = this.bar;
    const below = y + h + 8;
    const above = y - offsetHeight - 8;
    this.bar.style.left = `${Math.max(scrollLeft + 8, Math.min(x + w - offsetWidth / 2, scrollLeft + clientWidth - offsetWidth - 8))}px`;
    this.bar.style.top = `${below + offsetHeight > scrollTop + clientHeight && above > scrollTop ? above : below}px`;
  }

  private say(text: string): void {
    if (!this.anchor || this.bar.hidden) return;
    const { page, box } = this.anchor;
    this.place(page, box, element('span', { role: 'status' }, text));
  }

  private close(): void {
    this.bar.hidden = true;
    this.bar.replaceChildren();
    this.anchor = this.open = undefined;
  }
}

const nextId = (book: Notebook): number => Math.max(0, ...book.lights.map(({ id }) => id)) + 1;

export function swatches(now: string, choose: (color: string) => void): HTMLElement {
  const made = element('div', { className: 'swatches', role: 'group', ariaLabel: '형광펜 색' });
  for (const [name, color] of LIGHTS) {
    const swatch = button('', () => choose(color), { ariaLabel: `형광펜 ${name}`, title: `형광펜 ${name}`, ariaPressed: String(color === now) });
    swatch.style.setProperty('--swatch', color);
    made.append(swatch);
  }
  return made;
}
