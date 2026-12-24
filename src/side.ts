import { pageList, type Content } from './content.ts';
import { button, element } from './dom.ts';
import type { Engine } from './engines/types.ts';
import { LazyPages } from './lazy.ts';
import type { Heading } from './outline.ts';
import type { Pane } from './platform.ts';
import { find, fold, snippet, type Match } from './search.ts';
import { LightsPane } from './lights-pane.ts';
import type { Marker } from './marker.ts';
import { SummaryPane } from './summary-pane.ts';
import type { Mark, PageView } from './viewer.ts';

const THUMBNAIL_WIDTH = 132;
/** 목록이 너무 길면 화면이 느려진다. 넘는 결과도 다음·이전으로는 갈 수 있다. */
const MAX_LISTED = 300;
const TYPING_DELAY = 200;
const PANES: Record<Pane, string> = { outline: '목차', pages: '페이지', search: '검색', summary: '요약', lights: '표시' };

/** 왼쪽 칸. 한 창은 문서 하나만 보여 주므로 창이 닫힐 때까지 그대로 쓴다. */
export class Side {
  /** 닫혀 있으면 undefined */
  pane: Pane | undefined;
  onChange?: () => void;
  /** 칠한 것을 넣은 새 PDF 를 만든다. */
  set onSaveLights(save: () => void) {
    this.lights.onSave = save;
  }
  /** 미리보기에서 표시할, 노트가 있는 페이지 */
  set noted(has: (page: number) => boolean) {
    this.thumbnails.markNotes(has);
  }

  private last: Pane = 'outline';
  private host: HTMLElement;
  private content: Content;
  private tabs = new Map<Pane, HTMLButtonElement>();
  private bodies: Record<Pane, HTMLElement>;
  private outline: OutlinePane;
  private thumbnails: ThumbnailPane;
  readonly search: SearchPane;
  private summary: SummaryPane;
  private lights: LightsPane;

  constructor(host: HTMLElement, view: PageView, engine: Engine, content: Content, name: string, marker: Marker) {
    this.host = host;
    this.content = content;
    this.outline = new OutlinePane(view, content);
    this.thumbnails = new ThumbnailPane(view, engine);
    this.search = new SearchPane(view, content);
    this.summary = new SummaryPane(view, content, name, (word) => {
      this.open('search');
      this.search.find(word);
    });
    this.lights = new LightsPane(marker);
    view.marksOn = async (page) => [...(await marker.marksOn(page)), ...(await this.search.marksOn(page)), ...(await this.summary.marksOn(page))];
    this.bodies = { outline: this.outline.body, pages: this.thumbnails.body, search: this.search.body, summary: this.summary.body, lights: this.lights.body };
    const tabs = element('div', { className: 'side-tabs' });
    tabs.setAttribute('role', 'tablist');
    for (const [pane, label] of Object.entries(PANES) as [Pane, string][]) {
      const tab = button(label, () => this.open(pane));
      tab.setAttribute('role', 'tab');
      this.tabs.set(pane, tab);
      tabs.append(tab);
    }
    tabs.append(button('×', () => this.close(), { className: 'side-close', ariaLabel: '왼쪽 칸 닫기' }));
    host.replaceChildren(tabs, ...Object.values(this.bodies));
    content.onProgress = () => {
      this.search.refresh();
      this.outline.refresh();
      this.summary.refresh();
    };
    this.show(undefined);
  }

  open(pane: Pane): void {
    this.show(pane);
    if (pane === 'search') this.search.focus();
    this.onChange?.();
  }

  close(): void {
    this.show(undefined);
    this.onChange?.();
  }

  toggle(): void {
    if (this.pane) this.close();
    else this.open(this.last);
  }

  /** 저장해 둔 칸을 되살린다. 글자를 치던 자리를 빼앗지 않는다. */
  show(pane: Pane | undefined): void {
    this.pane = pane;
    this.host.hidden = !pane;
    if (!pane) return;
    this.last = pane;
    for (const [name, tab] of this.tabs) {
      tab.ariaSelected = String(name === pane);
      this.bodies[name].hidden = name !== pane;
    }
    this.update();
    if (pane !== 'pages' && pane !== 'lights') void this.content.read();
  }

  /** 페이지가 늘었거나 보는 페이지가 바뀌었을 때 부른다. */
  update(): void {
    if (this.pane === 'pages') this.thumbnails.update();
    if (this.pane === 'lights') this.lights.draw();
    if (this.pane === 'outline') this.outline.markCurrent();
  }

  /** 페이지를 돌렸을 때 부른다. */
  resized(): void {
    this.thumbnails.resized();
  }

  /** 새로 정해진 페이지의 글도 읽는다. 왼쪽 칸을 쓰지 않으면 읽지 않는다. */
  pagesAdded(): void {
    this.update();
    if (this.content.pages.length || (this.pane && this.pane !== 'pages' && this.pane !== 'lights')) void this.content.read();
  }
}

class OutlinePane {
  readonly body = element('div', { className: 'side-body' }, element('p', { className: 'side-note' }, '목차를 찾는 중입니다…'));
  private items: { heading: Heading; item: HTMLButtonElement }[] = [];
  private current: HTMLButtonElement | undefined;
  private asked = false;
  private view: PageView;
  private content: Content;

  constructor(view: PageView, content: Content) {
    this.view = view;
    this.content = content;
  }

  refresh(): void {
    if (this.asked || !this.content.complete) return;
    this.asked = true;
    void this.fill();
  }

  markCurrent(): void {
    const page = this.view.current;
    const now = this.items.findLast(({ heading }) => heading.page <= page)?.item;
    if (now === this.current) return;
    this.current?.classList.remove('current');
    now?.classList.add('current');
    now?.scrollIntoView({ block: 'nearest' });
    this.current = now;
  }

  private async fill(): Promise<void> {
    const { headings, detected } = await this.content.outline();
    if (!headings.length) {
      this.body.replaceChildren(
        element('p', { className: 'side-note' }, this.content.empty ? NO_TEXT : '이 문서에는 목차로 쓸 제목이 없습니다.'),
      );
      return;
    }
    this.items = headings.map((heading) => {
      const item = button(heading.title, () => void this.go(heading), { className: 'side-item', title: heading.title });
      item.style.paddingLeft = `${10 + Math.min(heading.level, 5) * 14}px`;
      item.append(element('span', { className: 'side-page' }, String(heading.page + 1)));
      return { heading, item };
    });
    this.body.replaceChildren(
      ...(detected ? [element('p', { className: 'side-note' }, '자동 인식: 문서의 제목 글에서 찾은 목차입니다.')] : []),
      ...this.items.map(({ item }) => item),
    );
    this.markCurrent();
  }

  private async go({ title, page }: Heading): Promise<void> {
    const text = this.content.pages[page];
    const wanted = fold(title).text;
    // 줄 첫머리에 있는 것을 먼저 고른다. 같은 페이지의 앞 글이 이 제목을 인용할 수 있다.
    const places = [...allIndexes(text?.text ?? '', wanted)].map((at) => text.starts[at]);
    const from = places.find((at) => /(^|\n)\s*$/.test(text.source.slice(0, at))) ?? places[0];
    const box = from === undefined ? undefined : (await this.content.textOf(page)).boxes(from, from + 1)[0];
    this.view.goTo(page);
    if (box) this.view.reveal(page, box);
  }
}

function* allIndexes(text: string, wanted: string): Generator<number> {
  if (!wanted) return;
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + 1)) yield at;
}

class ThumbnailPane {
  readonly body = element('div', { className: 'side-body thumbnails' });
  private items: HTMLButtonElement[] = [];
  private pictures: HTMLElement[] = [];
  private current = -1;
  private noted: (page: number) => boolean = () => false;
  private pages: LazyPages;
  private view: PageView;
  private engine: Engine;

  constructor(view: PageView, engine: Engine) {
    this.view = view;
    this.engine = engine;
    this.pages = new LazyPages(engine, this.body, (page) => THUMBNAIL_WIDTH / engine.pages[page].width);
  }

  markNotes(has: (page: number) => boolean): void {
    this.noted = has;
    this.items.forEach((item, page) => item.classList.toggle('noted', has(page)));
  }

  resized(): void {
    this.pages.releaseAll();
    for (const page of this.pictures.keys()) this.applySize(page);
    this.pages.watch();
  }

  private applySize(page: number): void {
    const { width, height } = this.engine.pages[page];
    this.pictures[page].style.height = `${(THUMBNAIL_WIDTH * height) / width}px`;
  }

  update(): void {
    for (let page = this.items.length; page < this.engine.pages.length; page++) {
      const picture = element('div', { className: 'thumbnail' });
      this.pictures.push(picture);
      this.applySize(page);
      const item = button('', () => this.view.goTo(page), { ariaLabel: `${page + 1}페이지` });
      item.classList.toggle('noted', this.noted(page));
      item.append(picture, String(page + 1));
      this.items.push(item);
      this.body.append(item);
      this.pages.add(picture);
    }
    const { current } = this.view;
    if (current === this.current) return;
    this.items[this.current]?.classList.remove('current');
    this.items[current]?.classList.add('current');
    this.items[current]?.scrollIntoView({ block: 'nearest' });
    this.current = current;
  }
}

export const NO_TEXT = '그림으로 된 문서라 볼 수만 있습니다. 검색, 목차, 요약은 쓸 수 없습니다.';

class SearchPane {
  private input = element('input', { type: 'search', placeholder: '찾을 내용, 또는 15조', ariaLabel: '찾을 내용' });
  private count = element('span', { className: 'search-count' });
  private note = element('p', { className: 'side-note' });
  private list = element('div');
  readonly body: HTMLElement;

  private query = '';
  private matches: Match[] = [];
  private items: HTMLButtonElement[] = [];
  private index = -1;
  private near: number | undefined;
  private timer: number | undefined;
  private view: PageView;
  private content: Content;

  constructor(view: PageView, content: Content) {
    this.view = view;
    this.content = content;
    const box = element(
      'div',
      { className: 'search-box' },
      this.input,
      this.count,
      button('▲', () => this.step(-1), { ariaLabel: '이전 결과', title: '이전 결과 (Shift+F3)' }),
      button('▼', () => this.step(1), { ariaLabel: '다음 결과', title: '다음 결과 (F3)' }),
    );
    this.body = element('div', { className: 'side-body search' }, box, this.note, this.list);
    this.input.oninput = () => {
      this.near = undefined;
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.start(), TYPING_DELAY);
    };
    this.input.onkeydown = (event) => {
      // 한글을 조합하는 중에 누른 Enter 는 글자를 마무리하는 키다.
      if (event.key !== 'Enter' || event.isComposing) return;
      if (this.input.value === this.query) this.step(event.shiftKey ? -1 : 1);
      else this.start();
    };
  }

  focus(): void {
    this.input.focus();
    this.input.select();
  }

  /** near 를 주면 그 페이지에 있는 결과부터 보여 준다. */
  find(query: string, near?: number): void {
    this.input.value = query;
    this.near = near;
    this.start();
  }

  step(by: number): void {
    if (this.matches.length) this.select((this.index + by + this.matches.length) % this.matches.length);
  }

  /** 글을 더 읽었을 때 결과를 다시 센다. */
  refresh(): void {
    if (!this.query) return;
    const kept = this.matches[this.index];
    this.matches = find(this.content.pages, this.query);
    this.index = kept ? this.matches.findIndex((m) => m.page === kept.page && m.from === kept.from) : -1;
    this.draw();
    if (this.index < 0) this.selectFirst();
  }

  private start(): void {
    clearTimeout(this.timer);
    this.query = this.input.value;
    this.matches = [];
    this.index = -1;
    this.refresh();
    if (!this.query) this.draw();
    this.view.refreshMarks();
  }

  /** 지금 보는 페이지부터 가장 가까운 결과로 간다. 조문은 제목으로 간다. */
  private selectFirst(): void {
    const heading = this.near === undefined ? this.matches.findIndex((m) => m.heading) : -1;
    const from = this.near ?? this.view.current;
    const here = this.matches.findIndex((m) => m.page === from && m.heading);
    const near = heading >= 0 ? heading : here >= 0 ? here : this.matches.findIndex((m) => m.page >= from);
    if (near >= 0) this.select(near);
    else if (this.matches.length && this.content.complete) this.select(0);
  }

  private select(index: number): void {
    this.items[this.index]?.classList.remove('current');
    this.index = index;
    const item = this.items[index];
    item?.classList.add('current');
    item?.scrollIntoView({ block: 'nearest' });
    this.showCount();
    void this.reveal(this.matches[index]);
  }

  private async reveal(match: Match): Promise<void> {
    const text = await this.content.textOf(match.page);
    if (this.matches[this.index] !== match) return;
    const box = text.boxes(match.from, match.to)[0];
    if (box) this.view.reveal(match.page, box);
    else this.view.goTo(match.page);
    this.view.refreshMarks();
  }

  async marksOn(page: number): Promise<Mark[]> {
    const here = this.matches.filter((match) => match.page === page);
    if (!here.length) return [];
    const text = await this.content.textOf(page);
    const current = this.matches[this.index];
    return here.flatMap((match) =>
      text.boxes(match.from, match.to).map((box) => ({
        box,
        strong: match.page === current?.page && match.from === current.from,
      })),
    );
  }

  private draw(): void {
    this.items = this.matches.slice(0, MAX_LISTED).map((match, i) => {
      const [before, found, after] = snippet(this.content.pages[match.page].source, match);
      const item = button('', () => this.select(i), { className: 'side-item found' });
      item.classList.toggle('current', i === this.index);
      item.append(
        element('span', { className: 'side-page' }, `${this.content.placeOf(match.page)}${match.heading ? ' · 조문' : ''}`),
        element('span', {}, before, element('b', {}, found), after),
      );
      return item;
    });
    this.list.replaceChildren(...this.items);
    this.note.textContent = this.message();
    this.showCount();
  }

  private showCount(): void {
    this.count.textContent = this.matches.length ? `${this.index + 1} / ${this.matches.length}` : '';
  }

  private message(): string {
    const { content, matches } = this;
    if (!this.query.trim()) return '';
    if (!content.complete) return `아직 읽는 중입니다. ${content.pages.length}페이지까지 찾았습니다.`;
    if (content.empty) return NO_TEXT;
    if (content.unread.length) {
      const missing = `${pageList(content.unread)}의 글을 읽지 못해 결과가 빠졌을 수 있습니다.`;
      return matches.length ? missing : `일치하는 글이 없습니다. ${missing}`;
    }
    if (!matches.length) return '일치하는 글이 없습니다. 더 짧은 낱말로 찾아 보세요.';
    return matches.length > MAX_LISTED ? `앞의 ${MAX_LISTED}개만 목록에 보여 줍니다. 나머지는 F3으로 이동하세요.` : '';
  }
}
