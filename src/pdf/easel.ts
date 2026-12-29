import type { PDFDocumentProxy } from 'pdfjs-dist';
import { button, element } from '../dom.ts';
import { between } from '../images/areas.ts';
import type { Rect } from '../images/edit.ts';
import type { Answers } from './answers.ts';
import { LINE, MEMO, turned, type Mark, type MarkKind } from './marks.ts';
import { penCursor, penWidth } from '../pen.ts';
import { fieldsOf, lineAt, linesOf, snap, type Field } from './sheet.ts';
import { along, type ScanLine } from './seek.ts';
import { drawSheet, Thumbs } from './thumbs.ts';

/** 크게 펼쳐 놓은 페이지 하나 */
export interface Sheet {
  /** 표시가 가리키는 이름 */
  on: string;
  doc: PDFDocumentProxy;
  index: number;
  turns: number;
  title: string;
  answers: Answers;
}

export interface Pen extends Pick<Mark, 'color' | 'size' | 'image'> {
  kind: MarkKind | 'fill';
  /** 글이 없는 곳을 가릴 때, 형광펜 굵기의 몇 배로 그을지 */
  thick: number;
}

/** 가리자고 권하는 자리 */
export interface Hint extends Pick<Mark, 'on' | 'turns'> {
  id: string;
  rects: Rect[];
  /** 가리려고 골라 두었는지 */
  chosen: boolean;
}

interface Shown {
  sheet: Sheet;
  box: HTMLElement;
  page: HTMLElement;
  /** 표시를 얹은 방향마다 한 겹. 0은 지금 보이는 방향이다. */
  layers: Map<number, HTMLElement>;
  /** 글줄의 자리. 처음 그을 때 읽는다. */
  lines?: Promise<Rect[]>;
}

type Point = { x: number; y: number };

/** 이보다 작게 끈 것은 잘못 누른 것이다. */
const SMALLEST = 0.004;
/** 누르고 이보다 많이 움직여야 끈 것으로 친다. px */
const SLACK = 4;
const inside = (value: number, room = 1) => Math.min(Math.max(0, room), Math.max(0, value));

/** 페이지를 크게 늘어놓고 그 위에 표시를 얹거나 양식을 채우는 판 */
export class Easel {
  readonly box = element('div', { className: 'sheets' });
  pen: Pen = { kind: 'light', color: '#ffe14d', size: 12, thick: 1 };
  marks: readonly Mark[] = [];
  hints: readonly Hint[] = [];
  /** 스캔한 페이지에서 읽어 낸 글줄. 그을 때 이 줄에도 맞춘다. */
  scanned = new Map<string, { turns: number; lines: ScanLine[] }>();
  locked = false;
  /** 표시가 바뀌었다. 바뀌기 전 것을 건네준다. */
  onMarks?: (before: readonly Mark[]) => void;
  onAnswer?: () => void;

  private shown = new Map<string, Shown>();
  private made = new Map<number, { mark: Mark; look: string; node: HTMLElement }>();
  private thumbs = new Thumbs(this.box);
  private last = 0;
  private zoom = 1;

  constructor() {
    this.box.onpointerdown = (event) => this.press(event);
  }

  /** 보이는 페이지가 그대로면 보던 자리를 지킨다. */
  show(sheets: Sheet[], zoom: number): void {
    const filling = this.pen.kind === 'fill';
    this.box.dataset.pen = this.pen.kind;
    if (this.pen.kind === 'light' || this.pen.kind === 'cover') this.box.style.setProperty('--pen', penCursor(this.pen.kind === 'cover' ? '#111111' : this.pen.color));
    const kept = new Map<string, Shown>();
    for (const sheet of sheets) {
      const key = `${sheet.on} ${sheet.turns} ${filling}`;
      const known = this.shown.get(key);
      kept.set(key, known && known.sheet.doc === sheet.doc ? known : this.lay(sheet, filling));
    }
    for (const [key, { page, box }] of this.shown) if (!kept.has(key) || kept.get(key)!.box !== box) this.thumbs.forget(hostOf(page));
    this.shown = kept;
    const boxes = [...kept.values()].map(({ box }) => box);
    if (boxes.length !== this.box.children.length || boxes.some((box, i) => this.box.children[i] !== box)) {
      this.made.clear();
      for (const { layers } of kept.values()) for (const layer of layers.values()) layer.replaceChildren();
      this.box.replaceChildren(...boxes);
    }
    if (zoom !== this.zoom) {
      this.zoom = zoom;
      this.box.style.setProperty('--zoom', String(zoom));
      for (const { sheet, page } of kept.values()) this.thumbs.show(hostOf(page), () => this.drawing(sheet, page, filling));
    }
    this.draw();
  }

  clear(): void {
    this.show([], this.zoom);
    this.marks = this.hints = [];
    this.scanned.clear();
  }

  private lay(sheet: Sheet, filling: boolean): Shown {
    const page = element('div', { className: 'leaf-page' }, element('div', { className: 'leaf-host' }));
    const box = element('figure', { className: 'leaf' }, page, element('figcaption', {}, sheet.title));
    const shown: Shown = { sheet, box, page, layers: new Map() };
    this.thumbs.show(hostOf(page), () => this.drawing(sheet, page, filling));
    if (filling) void this.layFields(shown).catch(console.error);
    return shown;
  }

  private async drawing(sheet: Sheet, page: HTMLElement, filling: boolean): Promise<HTMLCanvasElement> {
    const { width, height } = await sizeOf(sheet);
    fit(page, width, height);
    return drawSheet(sheet.doc, sheet.index, sheet.turns, Math.min(1600, Math.max(300, page.clientWidth)), filling);
  }

  // ── 표시 ──

  private draw(): void {
    const on = new Map([...this.shown.values()].map((shown) => [shown.sheet.on, shown]));
    const left = new Set(this.made.keys());
    for (const mark of this.marks) {
      const shown = on.get(mark.on);
      if (!shown || (mark.kind === 'cover') !== (this.pen.kind === 'cover') || this.pen.kind === 'fill') continue;
      const away = (shown.sheet.turns - mark.turns + 4) % 4;
      const layer = this.layer(shown, away);
      const known = this.made.get(mark.id);
      left.delete(mark.id);
      if (known?.mark === mark && known.node.parentElement === layer) continue;
      // 글을 고치는 중에 새로 만들면 커서가 사라진다.
      if (known && known.node.parentElement === layer && known.look === lookOf(mark)) {
        known.mark = mark;
        place(known.node, mark);
        continue;
      }
      known?.node.remove();
      const node = this.build(mark);
      this.made.set(mark.id, { mark, look: lookOf(mark), node });
      layer.append(node);
    }
    for (const id of left) {
      this.made.get(id)!.node.remove();
      this.made.delete(id);
    }
    this.showHints();
  }

  /** 권하는 자리를 테두리로 보여 준다. */
  showHints(): void {
    for (const node of this.box.querySelectorAll('.hint')) node.remove();
    if (this.pen.kind !== 'cover') return;
    const on = new Map([...this.shown.values()].map((shown) => [shown.sheet.on, shown]));
    for (const { id, on: name, turns, rects, chosen } of this.hints) {
      const shown = on.get(name);
      if (!shown) continue;
      for (const rect of rects) {
        const node = element('div', { className: 'hint' });
        node.dataset.hint = id;
        node.dataset.chosen = String(chosen);
        node.style.cssText = boxStyle(rect);
        this.layer(shown, (shown.sheet.turns - turns + 4) % 4).prepend(node);
      }
    }
  }

  /** 권한 자리가 있는 곳으로 옮겨 가 잠깐 짚어 준다. 이미 가린 자리도 보여 준다. */
  reveal({ on, turns, rects: [rect] }: Pick<Hint, 'on' | 'turns' | 'rects'>): void {
    const shown = [...this.shown.values()].find(({ sheet }) => sheet.on === on);
    if (!shown || !rect) return;
    const node = element('div', { className: 'spot' });
    node.style.cssText = boxStyle(rect);
    this.layer(shown, (shown.sheet.turns - turns + 4) % 4).append(node);
    node.scrollIntoView({ block: 'center', inline: 'nearest' });
    setTimeout(() => node.remove(), 1600);
  }

  /** 여러 자리를 한꺼번에 가린다. 되돌리기도 한 번에 된다. */
  cover(spots: readonly Pick<Mark, 'on' | 'turns' | 'rect'>[], instead?: ReadonlySet<Mark['rect']>): void {
    if (this.locked || (!spots.length && !this.marks.some(({ rect }) => instead?.has(rect)))) return;
    const { color, size } = this.pen;
    const kept = instead ? this.marks.filter(({ rect }) => !instead.has(rect)) : this.marks;
    this.change([...kept, ...spots.map((spot): Mark => ({ ...spot, id: ++this.last, kind: 'cover', color, size, text: '' }))]);
  }

  private layer({ page, layers }: Shown, away: number): HTMLElement {
    let layer = layers.get(away);
    if (!layer) {
      layer = element('div', { className: 'leaf-layer' });
      layer.dataset.away = String(away);
      layers.set(away, layer);
      page.append(layer);
    }
    return layer;
  }

  private build(mark: Mark): HTMLElement {
    const { id, kind } = mark;
    const node = element('div', { className: 'on-sheet', tabIndex: 0, ariaLabel: NAMES[kind] });
    node.dataset.kind = kind;
    node.dataset.mark = String(id);
    place(node, mark);
    const erase = button('×', () => this.erase(id), { className: 'mark-erase', ariaLabel: `${NAMES[kind]} 지우기`, title: '지우기' });
    if (kind === 'light') node.style.background = mark.color;
    if (kind === 'text') {
      const words = element('div', { className: 'mark-text', textContent: mark.text });
      words.style.cssText = `color:${mark.color};font-size:calc(var(--pt) * ${mark.size});line-height:${LINE}`;
      node.append(words);
      node.ondblclick = () => this.write(node, id);
    }
    if (kind === 'memo') {
      const words = element('textarea', { className: 'mark-memo', value: mark.text, placeholder: '메모', ariaLabel: '메모 내용' });
      words.onchange = () => this.settle(id, words.value);
      words.onblur = () => this.settle(id, words.value);
      node.classList.toggle('left', mark.rect.x > 0.6);
      node.append(words);
    }
    if (kind === 'image') {
      const url = URL.createObjectURL(mark.image!);
      const picture = element('img', { src: url, alt: '', draggable: false });
      picture.onload = () => URL.revokeObjectURL(url);
      node.append(picture);
    }
    if (kind === 'image' || kind === 'light' || kind === 'cover') node.append(element('i', { className: 'mark-corner' }));
    node.append(erase);
    // false 를 돌려주면 메모에 글자가 적히지 않으므로 아무것도 돌려주지 않는다.
    node.onkeydown = (event) => {
      if (event.target === node) this.key(event, id);
    };
    return node;
  }

  /** 글 상자를 고친다. 다른 데를 누르면 끝난다. */
  private write(node: HTMLElement, id: number): void {
    if (this.locked) return;
    const words = node.querySelector<HTMLElement>('.mark-text')!;
    words.contentEditable = 'plaintext-only';
    words.focus();
    getSelection()?.selectAllChildren(words);
    getSelection()?.collapseToEnd();
    words.onkeydown = (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') words.blur();
    };
    words.onblur = () => {
      words.contentEditable = 'false';
      this.settle(id, words.innerText.replace(/\r/g, '').replace(/\n+$/, ''));
    };
  }

  /** 다 적은 글을 남긴다. 비워 두면 지운다. */
  private settle(id: number, text: string): void {
    const mark = this.marks.find((each) => each.id === id);
    if (!mark) return;
    if (!text.trim()) return this.erase(id);
    if (text !== mark.text) this.change(this.marks.map((each) => (each === mark ? { ...mark, text } : each)));
  }

  private change(marks: readonly Mark[]): void {
    const before = this.marks;
    this.marks = marks;
    this.draw();
    this.onMarks?.(before);
  }

  /** 문서를 보면서 칠한 것을 옮겨 놓는다. */
  bring(marks: readonly Omit<Mark, 'id'>[]): void {
    this.marks = [...this.marks, ...marks.map((mark) => ({ ...mark, id: ++this.last }))];
  }

  erase(id: number): void {
    if (!this.locked) this.change(this.marks.filter((mark) => mark.id !== id));
  }

  /** 양식 칸을 문서에 적혀 있던 값으로 되돌린다. */
  reset(): void {
    for (const { sheet } of this.shown.values()) this.sync(sheet);
  }

  /** 고른 표시의 색이나 크기를 바꾼다. */
  restyle(change: Partial<Pick<Mark, 'color' | 'size'>>): void {
    const { chosen } = this;
    if (chosen && chosen.kind === this.pen.kind) this.change(this.marks.map((mark) => (mark === chosen ? { ...mark, ...change } : mark)));
    if (chosen) this.made.get(chosen.id)?.node.focus();
  }

  /** 고른 표시. 색이나 크기를 바꾸면 이것부터 바뀐다. */
  get chosen(): Mark | undefined {
    const node = document.activeElement?.closest<HTMLElement>('.on-sheet');
    return node ? this.marks.find(({ id }) => String(id) === node.dataset.mark) : undefined;
  }

  private key(event: KeyboardEvent, id: number): void {
    if (this.locked) return;
    const mark = this.marks.find((each) => each.id === id)!;
    const step = event.ctrlKey ? 0.001 : 0.01;
    const move = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] } as Record<string, [number, number]>)[event.key];
    if (event.key === 'Delete') this.erase(id);
    else if (event.key === 'Enter' && mark.kind === 'text') this.write(this.made.get(id)!.node, id);
    else if (event.key === 'Enter' && mark.kind === 'memo') this.made.get(id)!.node.querySelector('textarea')!.focus();
    else if (move) {
      const { rect } = mark;
      const next = { ...rect, x: inside(rect.x + move[0], 1 - rect.w), y: inside(rect.y + move[1], 1 - rect.h) };
      this.change(this.marks.map((each) => (each === mark ? { ...mark, rect: next } : each)));
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  private press(event: PointerEvent): void {
    const target = event.target as HTMLElement;
    if (event.button !== 0 || this.locked || this.pen.kind === 'fill' || target.closest('button, textarea, [contenteditable="plaintext-only"]')) return;
    const page = target.closest<HTMLElement>('.leaf-page');
    const shown = page && [...this.shown.values()].find((each) => each.page === page);
    if (!shown?.page.style.aspectRatio) return;
    const node = target.closest<HTMLElement>('.on-sheet');
    const corner = target.className === 'mark-corner';
    // 칠한 곳 위에도 이어서 그을 수 있어야 한다. 골라 둔 것만 끌어서 옮긴다.
    const drawing = this.pen.kind === 'light' || this.pen.kind === 'cover';
    const over = drawing && node?.dataset.kind === this.pen.kind && !node.contains(document.activeElement) && !corner;
    // 고치던 글을 먼저 마무리한 뒤에 새로 얹는다.
    event.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur();
    if (over) this.stroke(event, shown, node);
    else if (node) this.drag(event, node, corner);
    else if (drawing) this.stroke(event, shown);
    else void this.add(event, shown).catch(console.error);
  }

  /** 이미 얹은 것을 옮기거나 크기를 바꾼다. */
  private drag(event: PointerEvent, node: HTMLElement, sizing: boolean): void {
    const mark = this.marks.find(({ id }) => String(id) === node.dataset.mark)!;
    const layer = node.parentElement!;
    const from = pointIn(layer, event);
    const { rect } = mark;
    const ratio = mark.kind === 'image' ? rect.w / rect.h : undefined;
    let next = rect;
    node.focus();
    this.follow(event, (move) => {
      const to = pointIn(layer, move);
      next = sizing ? between(rect, { x: inside(to.x), y: inside(to.y) }, ratio) : { ...rect, x: inside(rect.x + to.x - from.x, 1 - rect.w), y: inside(rect.y + to.y - from.y, 1 - rect.h) };
      if (next.w >= SMALLEST && next.h >= SMALLEST) place(node, { ...mark, rect: next });
    }, (moved) => {
      if (moved && next.w >= SMALLEST && next.h >= SMALLEST) this.change(this.marks.map((each) => (each === mark ? { ...mark, rect: next } : each)));
      else place(node, mark);
    });
  }

  /** 펜이 지나간 자리를 칠한다. 손이 위아래로 흔들려도 댄 글줄을 따라 가로로 곧게 긋는다. */
  private stroke(event: PointerEvent, shown: Shown, under?: HTMLElement): void {
    const { sheet, page } = shown;
    const { color, size, thick: times } = this.pen;
    const kind = this.pen.kind as 'light' | 'cover';
    const layer = this.layer(shown, 0);
    const from = pointIn(layer, event);
    const thick = (penWidth(page.clientWidth, page.clientHeight) * (kind === 'cover' ? times : 1)) / page.clientHeight;
    let row: Rect = { x: 0, y: inside(from.y - thick / 2, 1 - thick), w: 0, h: thick };
    let lines: Rect[] | undefined;
    /** 그은 줄이 기운 스캔이면 그 줄 */
    let leaning: ScanLine | undefined;
    let [left, right] = [from.x, from.x];
    const ghost = element('div', { className: 'on-sheet ghost' });
    ghost.dataset.kind = kind;
    const show = () => {
      ghost.style.cssText = `background:${kind === 'cover' ? '#000' : color};${boxStyle({ x: left, y: row.y, w: right - left, h: row.h })}`;
      if (leaning) {
        ghost.style.transformOrigin = `${((from.x - left) / (right - left || 1)) * 100}% 50%`;
        ghost.style.transform = `skewY(${Math.atan((leaning.slope * page.clientHeight) / page.clientWidth)}rad)`;
      }
    };
    const read = (shown.lines ??= linesOf(sheet)).then((texts) => {
      const scan = this.scanned.get(sheet.on);
      const same = scan?.turns === sheet.turns;
      leaning = same ? scan!.lines.find((line) => line.slope && lineAt(from.x, from.y - line.slope * (from.x - line.rect.x - line.rect.w / 2), [line.rect])) : undefined;
      if (leaning) {
        row = along(leaning, from.x, from.x)[0];
        return show();
      }
      const flat = scan ? scan.lines.flatMap(({ rect, slope }) => (slope ? [] : [turned(rect, (sheet.turns - scan.turns + 4) % 4)])) : [];
      const all = [...texts, ...flat];
      const line = lineAt(from.x, from.y, all);
      if (!line) return;
      lines = all;
      row = line;
      show();
    }).catch((error) => {
      console.error(error);
      shown.lines = undefined;
    });
    this.follow(event, (move) => {
      const x = inside(pointIn(layer, move).x);
      [left, right] = [Math.min(left, x), Math.max(right, x)];
      if (!ghost.isConnected) layer.append(ghost);
      show();
    }, (moved) => {
      if (!moved) return under?.focus();
      void read.then(() => {
        ghost.remove();
        if (right - left < SMALLEST || this.shown.get(keyOf(sheet, false)) !== shown) return;
        const drawn = { x: left, y: row.y, w: right - left, h: row.h };
        const rects = leaning ? along(leaning, left, right) : lines ? snap({ ...drawn, y: row.y + row.h / 2, h: 0 }, lines).map((rect) => (rect.h ? rect : drawn)) : [drawn];
        // 같은 색으로 이어 그으면 하나로 잇는다. 따로 두면 겹친 곳이 짙어진다.
        const near = (mark: Mark, { x, y, w, h }: Rect) =>
          mark.kind === kind && mark.on === sheet.on && mark.turns === sheet.turns && (kind === 'cover' || mark.color === color) && !mark.text && Math.abs(mark.rect.y - y) < h / 10 && Math.abs(mark.rect.h - h) < h / 10 && mark.rect.x < x + w && mark.rect.x + mark.rect.w > x;
        let { marks } = this;
        for (let rect of rects) {
          for (const { rect: old } of marks.filter((mark) => near(mark, rect))) {
            const x = Math.min(old.x, rect.x);
            rect = { ...rect, x, w: Math.max(old.x + old.w, rect.x + rect.w) - x };
          }
          marks = [...marks.filter((mark) => !near(mark, rect)), { id: ++this.last, on: sheet.on, turns: sheet.turns, kind, color, size, text: '', rect }];
        }
        this.change(marks);
      });
    });
  }

  private async add(event: PointerEvent, shown: Shown): Promise<void> {
    const { kind, color, size, image } = this.pen;
    if (kind === 'fill' || kind === 'light' || kind === 'cover') return;
    const { sheet } = shown;
    const layer = this.layer(shown, 0);
    const from = pointIn(layer, event);
    const base = { on: sheet.on, turns: sheet.turns, kind, color, size, text: '', image: kind === 'image' ? image : undefined };
    const put = (rect: Rect) => {
      const id = ++this.last;
      this.change([...this.marks, { ...base, id, rect }]);
      return this.made.get(id)!.node;
    };
    const { width, height } = await sizeOf(sheet);
    if (kind === 'image') {
      if (!image) return;
      const { width: w, height: h } = await createImageBitmap(image);
      // 처음에는 페이지 너비의 4분의 1쯤으로 놓고, 누른 자리가 가운데가 되게 한다.
      const scale = Math.min((width * 0.25) / w, (height * 0.25) / h);
      const own = { w: (w * scale) / width, h: (h * scale) / height };
      put({ x: inside(from.x - own.w / 2, 1 - own.w), y: inside(from.y - own.h / 2, 1 - own.h), ...own }).focus();
      return;
    }
    const own = kind === 'memo' ? { w: MEMO / width, h: MEMO / height } : { w: 0.01, h: (size * LINE) / height };
    const node = put({ x: inside(from.x, 1 - own.w), y: inside(from.y - own.h / 2, 1 - own.h), ...own });
    if (kind === 'text') this.write(node, this.last);
    else node.querySelector('textarea')!.focus();
  }

  private follow(event: PointerEvent, move: (event: PointerEvent) => void, end: (moved: boolean) => void): void {
    const { box } = this;
    let moved = false;
    box.setPointerCapture(event.pointerId);
    box.onpointermove = (next) => {
      moved ||= Math.hypot(next.clientX - event.clientX, next.clientY - event.clientY) > SLACK;
      if (moved) move(next);
    };
    box.onpointerup = box.onpointercancel = () => {
      box.onpointermove = box.onpointerup = box.onpointercancel = null;
      end(moved);
    };
  }

  // ── 양식 ──

  private async layFields({ sheet, page }: Shown): Promise<void> {
    const layer = element('div', { className: 'leaf-layer' });
    const fields = await fieldsOf(sheet);
    const { width, height } = await sizeOf(sheet);
    fit(page, width, height);
    layer.append(...fields.map((field) => this.field(field, sheet)));
    page.append(layer);
    this.sync(sheet);
  }

  private field(field: Field, sheet: Sheet): HTMLElement {
    const { name, kind, rect, options, size } = field;
    const set = (value: string | string[]) => {
      sheet.answers.set(name, value);
      this.sync(sheet, input);
      this.onAnswer?.();
    };
    let input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
    if (kind === 'check' || kind === 'radio') {
      input = element('input', { type: kind === 'check' ? 'checkbox' : 'radio' });
      input.onchange = () => set((input as HTMLInputElement).checked ? field.on : '');
    } else if (kind === 'choice') {
      const select = (input = element('select', { multiple: field.many }));
      if (!field.many) select.append(element('option', { value: '' }, ''));
      select.append(...options.map(([value, text]) => element('option', { value }, text)));
      select.onchange = () => set([...select.selectedOptions].map(({ value }) => value).filter(Boolean));
    } else {
      input = kind === 'lines' ? element('textarea') : element('input', { type: field.secret ? 'password' : 'text', autocomplete: 'off' });
      if (field.longest) (input as HTMLInputElement).maxLength = field.longest;
      input.oninput = () => set(input.value);
    }
    input.className = 'form-field';
    input.title = field.label;
    input.ariaLabel = field.label || name;
    input.disabled = field.locked;
    input.dataset.name = name;
    input.dataset.on = field.on;
    input.dataset.start = JSON.stringify(field.value);
    input.style.cssText = `${boxStyle(rect)};font-size:calc(var(--pt) * ${size})`;
    return input;
  }

  /** 이름이 같은 칸은 값을 나눠 갖는다. */
  private sync(sheet: Sheet, except?: HTMLElement): void {
    for (const { sheet: other, page } of this.shown.values()) {
      if (other.doc !== sheet.doc) continue;
      for (const input of page.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('.form-field')) {
        if (input === except) continue;
        const { name, on, start } = input.dataset;
        const value: string | string[] = sheet.answers.get(name!) ?? JSON.parse(start!);
        if (input instanceof HTMLSelectElement) for (const option of input.options) option.selected = value.length ? [value].flat().includes(option.value) : !option.value;
        else if (input.type === 'checkbox' || input.type === 'radio') (input as HTMLInputElement).checked = value === on;
        else input.value = [value].flat().join('');
      }
    }
  }
}

const NAMES: Record<MarkKind, string> = { light: '형광펜', text: '글 상자', memo: '메모', image: '그림', cover: '가린 자리' };

const keyOf = ({ on, turns }: Sheet, filling: boolean) => `${on} ${turns} ${filling}`;
const hostOf = (page: HTMLElement) => page.querySelector<HTMLElement>('.leaf-host')!;
/** 자리만 바뀌었으면 새로 만들지 않는다. */
const lookOf = ({ kind, color, size, text }: Mark) => [kind, color, size, kind === 'text' ? '' : text].join('/');
const boxStyle = ({ x, y, w, h }: Rect) => `left:${x * 100}%;top:${y * 100}%;width:${w * 100}%;height:${h * 100}%`;

/** 글 상자는 적은 만큼 커진다. 메모는 늘 같은 크기다. */
function place(node: HTMLElement, { rect, kind, text }: Mark): void {
  const { style } = node;
  style.left = `${rect.x * 100}%`;
  style.top = `${rect.y * 100}%`;
  if (kind !== 'text') [style.width, style.height] = [`${rect.w * 100}%`, `${rect.h * 100}%`];
  const words = node.querySelector<HTMLElement>('.mark-text');
  if (words && !words.isContentEditable && words.innerText !== text) words.textContent = text;
}

async function sizeOf({ doc, index, turns }: Sheet): Promise<{ width: number; height: number }> {
  const page = await doc.getPage(index + 1);
  return page.getViewport({ scale: 1, rotation: (page.rotate + turns * 90) % 360 });
}

function fit(page: HTMLElement, width: number, height: number): void {
  page.style.aspectRatio = `${width} / ${height}`;
  page.style.setProperty('--pt', `calc(100cqw / ${width})`);
  page.dataset.points = String(height);
  page.style.setProperty('--tall', String(height / width));
}

/** 돌아간 겹에서도 그 겹의 방향으로 본 자리 */
function pointIn(layer: HTMLElement, { clientX, clientY }: PointerEvent): Point {
  const { left, top, width, height } = layer.getBoundingClientRect();
  const [x, y] = [(clientX - left) / width, (clientY - top) / height];
  switch (layer.dataset.away) {
    case '1':
      return { x: y, y: 1 - x };
    case '2':
      return { x: 1 - x, y: 1 - y };
    case '3':
      return { x: 1 - y, y: x };
    default:
      return { x, y };
  }
}
