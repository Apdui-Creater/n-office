import { detectFormat } from '../detect.ts';
import { dialogOpen } from '../dialog.ts';
import { button, element } from '../dom.ts';
import type { Engine } from '../engines/types.ts';
import { DocumentError } from '../errors.ts';
import { heading, note, pills, textField } from '../fields.ts';
import { drawIcons } from '../icons.ts';
import { Grid } from '../pdf/grid.ts';
import { every, ranges, type Group } from '../pdf/order.ts';
import { Thumbs, type Drawn } from '../pdf/thumbs.ts';
import {
  CHANGED, chooseOutput, closeBench, endBatch, MANY, onImagesAdded, openBench, pickImages, readImage, removeImage, saveImage, showSaved, startBatch, type ImageFile,
} from '../platform.ts';
import type { Change, Pick } from './build.ts';
import type { DeckAnswer, DeckJob } from './work.ts';

export type DeckTool = 'arrange' | 'merge' | 'split';

export const DECK_TOOLS: { tool: DeckTool; name: string; what: string }[] = [
  { tool: 'arrange', name: '슬라이드 정리', what: '슬라이드의 순서를 바꾸고, 복제하고, 지웁니다' },
  { tool: 'merge', name: '합치기', what: '발표 파일 여러 개를 한 파일로 잇습니다' },
  { tool: 'split', name: '나누기', what: '슬라이드를 골라내거나 여러 파일로 나눕니다' },
];

/** 발표 파일을 PDF 도구로 넘겨서 하는 일 */
export type DeckExit = 'document' | 'image';
export const DECK_EXITS: { tool: DeckExit; name: string; what: string }[] = [
  { tool: 'document', name: 'PDF로 바꾸기', what: '슬라이드를 보이는 모양대로 PDF로 만듭니다' },
  { tool: 'image', name: '그림으로 저장', what: '슬라이드마다 JPG나 PNG로 저장합니다' },
];

const CHANGES: Record<Change, string> = {
  size: '슬라이드 크기가 다른 파일이 섞여 있어, 그 슬라이드는 내용이 한쪽으로 치우치거나 잘려 보일 수 있습니다.',
  sections: '슬라이드를 묶어 둔 구역 이름은 옮기지 않았습니다.',
  shows: '일부 슬라이드만 골라 둔 쇼 재구성은 옮기지 않았습니다.',
  comments: '뒤에 붙이거나 복제한 슬라이드의 메모는 옮기지 않았습니다.',
  links: '빠진 슬라이드로 가는 단추는 눌러도 움직이지 않게 했습니다.',
  missing: '원본에서 찾지 못한 그림이나 부품은 뺐습니다.',
};

interface Entry {
  file: ImageFile;
  row: HTMLElement;
  note: HTMLElement;
  /** 열지 못했으면 없다. */
  engine?: Engine;
}

/** 화면의 슬라이드 한 장. 복제하면 새로 만든다. */
interface Slide {
  readonly entry: Entry;
  /** 원본에서의 자리. 0부터 */
  readonly index: number;
}

type SplitBy = 'chosen' | 'ranges' | 'every';

/** 작은 그림의 크기. style.css 의 .deck-tools .card-thumb 와 같다. */
const THUMB = { width: 144, height: 108 };

/** 발표 파일을 풀고 묶는 일꾼. 큰 파일도 화면을 멈추지 않는다. */
class DeckWorker {
  private worker = new Worker(new URL('./deck.worker.ts', import.meta.url), { type: 'module' });
  private signal: AbortSignal;

  constructor(signal: AbortSignal) {
    this.signal = signal;
  }

  private ask(job: DeckJob, transfer: Transferable[] = []): Promise<DeckAnswer> {
    return new Promise((resolve, reject) => {
      this.signal.throwIfAborted();
      this.signal.addEventListener('abort', () => reject(this.signal.reason), { once: true });
      this.worker.onmessage = ({ data }: MessageEvent<DeckAnswer>) => ('problem' in data ? reject(new DocumentError(data.problem, '')) : resolve(data));
      this.worker.onerror = (event) => reject(new Error(event.message));
      this.worker.postMessage(job, transfer);
    });
  }

  /** 슬라이드 수를 돌려준다. */
  async open(sources: ArrayBuffer[]): Promise<number[]> {
    return ((await this.ask({ op: 'open', sources }, sources)) as { counts: number[] }).counts;
  }

  async make(picks: Pick[]): Promise<{ data: Uint8Array<ArrayBuffer>; changes: Change[] }> {
    return (await this.ask({ op: 'make', picks })) as { data: Uint8Array<ArrayBuffer>; changes: Change[] };
  }

  close(): void {
    this.worker.terminate();
  }
}

/** 한쇼와 PPT 도구. 원본은 두고 언제나 새 파일을 만든다. */
export class DeckBench {
  private host: HTMLElement;
  private tool: DeckTool = 'arrange';
  private entries: Entry[] = [];
  private slides: Slide[] = [];
  private past: Slide[][] = [];
  private by: SplitBy = 'chosen';
  private rangeText = '';
  private size = '1';
  private output: string | null = null;
  private job: AbortController | undefined;
  /** 도구를 닫으면 함께 그만둔다. */
  private life = new AbortController();
  private adding: Promise<void> = Promise.resolve();
  private loading = 0;
  onClose?: () => void;
  /** 담아 둔 파일을 그대로 넘긴다. */
  onExit?: (to: DeckExit, files: ImageFile[]) => void;

  private tabs = element('div', { className: 'tool-tabs', role: 'tablist', ariaLabel: '한쇼·PPT 도구' });
  private list = element('ul', { className: 'tool-files' });
  private caption = element('p', { className: 'tool-caption', role: 'status' });
  private panel = element('div', { className: 'tool-options' });
  private place = element('p', { className: 'side-note' });
  private save = button('', () => void this.run(), { className: 'primary tool-save' });
  private result = element('p', { className: 'tool-result', role: 'status' });
  private empty = element('div', { className: 'tool-empty' }, element('p', {}, '한쇼(.show)나 PowerPoint(.pptx) 파일을 추가하거나 이 창에 끌어다 놓으세요.'));
  /** 작은 그림은 화면에 붙어 있어야 글의 폭을 잴 수 있어, 보이지 않는 여기서 그린 뒤 옮긴다. */
  private stage = element('div', { className: 'deck-stage', ariaHidden: 'true' });
  private grid = new Grid<Slide>((slide) => this.card(slide), (card) => this.thumbs.forget(thumbOf(card)));
  private thumbs = new Thumbs(this.grid.box);

  constructor(host: HTMLElement) {
    this.host = host;
    this.grid.onMove = (slides) => this.change(slides);
    this.grid.onChoose = () => (this.drawPanel(), this.refresh());
    onImagesAdded((files) => this.open && this.add(files));
    window.addEventListener('keydown', this.key);
    const back = button('돌아가기', () => void this.close(), { className: 'tool-back' });
    back.dataset.icon = 'previous';
    const add = (label: string, folder: boolean, className = '') => button(label, () => void pickImages(folder).catch(console.error), { className });
    this.empty.append(add('파일 추가', false, 'primary'));
    this.tabs.append(
      ...DECK_TOOLS.map(({ tool, name, what }) => {
        const tab = button('', () => this.choose(tool), { title: what, role: 'tab' });
        tab.dataset.icon = tab.dataset.tool = tool;
        tab.append(element('span', {}, name));
        return tab;
      }),
      ...DECK_EXITS.map(({ tool, name, what }) => {
        const exit = button('', () => this.exit(tool), { title: what });
        exit.dataset.icon = tool;
        exit.append(element('span', {}, name));
        return exit;
      }),
    );
    host.append(
      element('header', {}, back, this.tabs),
      element(
        'div',
        { className: 'tool-body' },
        element('section', { ariaLabel: '파일 목록' }, element('div', { className: 'buttons' }, add('파일 추가', false), add('폴더 추가', true)), this.list),
        element('section', { className: 'tool-middle', ariaLabel: '슬라이드' }, this.empty, this.grid.box, this.caption),
        element('section', { ariaLabel: '방법' }, this.panel, element('div', { className: 'tool-finish' }, this.place, this.save, this.result)),
      ),
      this.stage,
    );
    drawIcons(host);
  }

  get open(): boolean {
    return !this.host.hidden;
  }

  /** `own` 이면 이 창에 떠 있는 문서를 담고 시작한다. */
  async show(tool: DeckTool, own = false): Promise<void> {
    this.life = new AbortController();
    this.host.hidden = false;
    this.output = null;
    this.by = 'chosen';
    this.rangeText = '';
    this.size = '1';
    this.adding = Promise.resolve();
    this.loading = 0;
    this.choose(tool);
    this.add(await openBench('deck', own));
  }

  async close(): Promise<void> {
    this.life.abort();
    this.stop();
    this.grid.show([]);
    for (const { engine } of this.entries) engine?.close();
    this.entries = [];
    this.slides = [];
    this.past = [];
    this.list.replaceChildren();
    this.result.replaceChildren();
    this.host.hidden = true;
    this.onClose?.();
    await closeBench();
  }

  private stop(): void {
    this.job?.abort();
    this.job = undefined;
    this.panel.inert = this.tabs.inert = this.list.inert = this.grid.locked = false;
  }

  private exit(to: DeckExit): void {
    if (!this.job) this.onExit?.(to, this.entries.map(({ file }) => file));
  }

  private choose(tool: DeckTool): void {
    if (this.job) return;
    this.tool = tool;
    for (const tab of this.tabs.querySelectorAll<HTMLElement>('button')) tab.ariaSelected = String(tab.dataset.tool === tool);
    this.result.replaceChildren();
    this.draw();
  }

  /** 하나씩 차례로 열어 목록의 차례대로 슬라이드를 잇는다. */
  private add(files: ImageFile[]): void {
    const { signal } = this.life;
    for (const file of files) {
      const said = element('span', { className: 'recent-place' }, '여는 중…');
      const entry: Entry = { file, note: said, row: element('li') };
      const name = element('div', { className: 'tool-name', title: `${file.folder}\\${file.name}` }, element('b', {}, file.name), said);
      entry.row.append(name, button('×', () => this.remove(entry), { className: 'tool-remove', ariaLabel: `${file.name} 빼기`, title: '목록에서 빼기' }));
      this.entries.push(entry);
      this.list.append(entry.row);
      this.loading++;
      this.adding = this.adding.then(async () => {
        if (signal.aborted) return;
        if (this.entries.includes(entry)) await this.load(entry, signal);
        if (signal.aborted) return;
        this.loading--;
        this.draw();
      });
    }
    this.draw();
  }

  private async load(entry: Entry, signal: AbortSignal): Promise<void> {
    let engine: Engine | undefined;
    const worker = new DeckWorker(signal);
    try {
      const data = await readImage(entry.file.id).catch(() => {
        throw new DocumentError('파일이 옮겨졌거나 읽을 수 없음', '');
      });
      if (detectFormat(new Uint8Array(data)) !== 'pptx') throw new DocumentError('한쇼나 PowerPoint 파일이 아님', '');
      const [count] = await worker.open([data.slice(0)]);
      const { openPptx } = await import('../engines/pptx.ts');
      engine = await openPptx(data);
      if (!count || count !== engine.pages.length) throw new DocumentError('슬라이드를 모두 읽지 못해 다루지 않음', '');
      if (signal.aborted || !this.entries.includes(entry)) return engine.close();
      entry.engine = engine;
      entry.note.textContent = `슬라이드 ${count}장`;
      this.slides = [...this.slides, ...engine.pages.map((_, index) => ({ entry, index }))];
      this.past = [];
    } catch (error) {
      engine?.close();
      if (signal.aborted) return;
      if (!(error instanceof DocumentError)) console.error(error);
      entry.note.textContent = error instanceof DocumentError ? error.title : '손상된 파일이라 열 수 없음';
      entry.note.className = 'recent-place failed';
    } finally {
      worker.close();
    }
  }

  private remove(entry: Entry): void {
    if (this.job) return;
    this.entries = this.entries.filter((each) => each !== entry);
    this.slides = this.slides.filter((slide) => slide.entry !== entry);
    this.past = [];
    entry.row.remove();
    this.draw();
    entry.engine?.close();
    void removeImage(entry.file.id).catch(console.error);
  }

  private get picked(): Slide[] {
    return this.slides.filter((slide) => this.grid.chosen.has(slide));
  }

  private change(slides: Slide[], chosen: Iterable<Slide> = this.grid.chosen): void {
    if (this.job) return;
    this.past.push(this.slides);
    this.slides = slides;
    this.result.replaceChildren();
    const kept = [...chosen].filter((slide) => slides.includes(slide));
    this.draw();
    this.grid.choose(kept);
  }

  private undo(): void {
    const last = this.past.pop();
    if (!last || this.job) return;
    this.slides = last;
    this.result.replaceChildren();
    this.draw();
  }

  private erase(targets: Slide[]): void {
    this.change(this.slides.filter((slide) => !targets.includes(slide)));
  }

  private copy(targets: Slide[]): void {
    const copies = new Map(targets.map((slide) => [slide, { ...slide }]));
    this.change(this.slides.flatMap((slide) => (copies.has(slide) ? [slide, copies.get(slide)!] : [slide])), copies.values());
  }

  /** 고른 슬라이드를 한 자리 앞이나 뒤로. 마우스 없이도 순서를 바꿀 수 있다. */
  private step(by: -1 | 1): void {
    const next = [...this.slides];
    const { chosen } = this.grid;
    const order = by < 0 ? [...next.keys()] : [...next.keys()].reverse();
    for (const i of order) {
      const j = i + by;
      if (chosen.has(next[i]) && next[j] && !chosen.has(next[j])) [next[i], next[j]] = [next[j], next[i]];
    }
    this.change(next);
  }

  private card(slide: Slide): HTMLElement {
    const tool = (label: string, icon: string, act: () => void) => {
      const made = button('', () => !this.job && act(), { className: 'card-tool', ariaLabel: label, title: label });
      made.dataset.icon = icon;
      return made;
    };
    const name = `${slide.entry.file.name} ${slide.index + 1}번 슬라이드`;
    const thumb = element('div', { className: 'card-thumb' });
    const card = element(
      'div',
      { className: 'card', role: 'button', tabIndex: 0, title: name },
      thumb,
      element('div', { className: 'card-tools' }, tool('복제', 'copy', () => this.copy([slide])), tool('지우기', 'erase', () => this.erase([slide]))),
      element('div', { className: 'card-label' }),
    );
    card.onkeydown = (event) => {
      if (event.target !== card || (event.key !== ' ' && event.key !== 'Enter')) return;
      event.preventDefault();
      card.click();
    };
    drawIcons(card);
    this.thumbs.show(thumb, () => this.drawSlide(slide));
    return card;
  }

  private async drawSlide({ entry, index }: Slide): Promise<Drawn> {
    const { width, height } = entry.engine!.pages[index];
    const scale = Math.min(THUMB.width / width, THUMB.height / height);
    const host = element('div', { className: 'deck-slide' });
    host.style.cssText = `width:${width * scale}px;height:${height * scale}px`;
    this.stage.append(host);
    try {
      return { element: host, dispose: await entry.engine!.render(index, host, scale) };
    } catch (error) {
      host.remove();
      throw error;
    }
  }

  private draw(): void {
    this.empty.hidden = this.entries.length > 0;
    this.grid.box.hidden = !this.slides.length;
    this.grid.show(this.slides);
    const several = new Set(this.slides.map(({ entry }) => entry)).size > 1;
    for (const [i, slide] of this.slides.entries()) {
      const { entry, index } = slide;
      const from = [several ? `${entry.file.name} ${index + 1}번` : index === i ? '' : `원래 ${index + 1}번`, entry.engine!.hidden?.has(index) ? '숨김' : ''].filter(Boolean).join(' · ');
      this.grid.card(slide)!.querySelector('.card-label')!.replaceChildren(element('b', {}, String(i + 1)), element('small', { title: from }, from));
    }
    this.drawPanel();
    this.refresh();
  }

  private drawPanel(): void {
    // 숫자를 적는 동안 다시 그리면 커서가 사라진다.
    if (this.panel.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement) return;
    const { name, what } = DECK_TOOLS.find(({ tool }) => tool === this.tool)!;
    const { picked } = this;
    const act = (label: string, run: () => void, enabled: boolean, title = '') => button(label, run, { disabled: !enabled, title });
    const order = element(
      'div',
      { className: 'tool-pills' },
      act('앞으로', () => this.step(-1), picked.length > 0),
      act('뒤로', () => this.step(1), picked.length > 0),
      act('복제', () => this.copy(picked), picked.length > 0),
      act('지우기', () => this.erase(picked), picked.length > 0, 'Delete'),
      act('되돌리기', () => this.undo(), this.past.length > 0, 'Ctrl+Z'),
    );
    const typed = (value: string) => (this.result.replaceChildren(), this.refresh(), value);
    const parts: Record<DeckTool, () => Node[]> = {
      arrange: () => [note('슬라이드를 끌어 순서를 바꾸세요. 눌러서 여러 장을 고를 수 있고, Shift를 누른 채 누르면 그 사이를 모두 고릅니다.'), order],
      merge: () => [
        note('파일을 추가한 차례대로 잇습니다. 슬라이드를 끌어 섞어도 됩니다.'),
        order,
        note('슬라이드마다 원래 디자인을 그대로 가져옵니다. 크기는 첫 슬라이드가 든 파일을 따릅니다.'),
        ...(this.sizes > 1 ? [note(`지금 담은 파일은 슬라이드 크기가 서로 다릅니다. ${CHANGES.size}`)] : []),
      ],
      split: () => [
        heading('나누는 기준'),
        pills<SplitBy>('나누는 기준', [['고른 것만', 'chosen'], ['범위 적기', 'ranges'], ['몇 장마다', 'every']], this.by, (value) => ((this.by = value), this.result.replaceChildren(), this.draw())),
        ...(this.by === 'chosen' ? [note('새 파일에 담을 슬라이드를 눌러 고르세요. 고른 것을 한 파일로 저장합니다.')] : []),
        ...(this.by === 'ranges' ? [textField('슬라이드', this.rangeText, (value) => ((this.rangeText = value), typed(value)), { placeholder: '예: 1-3, 4-10, 11-' }), note('쉼표로 나눈 것마다 파일 하나가 됩니다.')] : []),
        ...(this.by === 'every' ? [textField('한 파일에', this.size, (value) => ((this.size = value.replace(/\D/g, '').slice(0, 4)), typed(this.size)), { unit: '장' })] : []),
      ],
    };
    this.panel.replaceChildren(element('h2', {}, name), note(`${what}.`), ...parts[this.tool](), note('애니메이션, 화면 전환, 발표노트도 함께 옮깁니다.'));
  }

  /** 담은 파일의 슬라이드 크기가 몇 가지인가 */
  private get sizes(): number {
    return new Set(this.slides.map(({ entry }) => `${Math.round(entry.engine!.pages[0].width)}x${Math.round(entry.engine!.pages[0].height)}`)).size;
  }

  /** 저장할 묶음. 아직 저장할 수 없으면 그 까닭 */
  private groups(): Group[] | string {
    const { slides } = this;
    if (this.loading) return '파일을 여는 중입니다.';
    if (!slides.length) return this.entries.some(({ engine }) => engine) ? '남은 슬라이드가 없습니다.' : '';
    const all = [{ at: [...slides.keys()] }];
    const used = new Set(slides.map(({ entry }) => entry)).size;
    if (this.tool === 'merge') return used < 2 ? '합칠 파일을 두 개 이상 추가하세요.' : all;
    if (this.tool === 'arrange') {
      const same = used === 1 && slides.length === slides[0].entry.engine!.pages.length && slides.every(({ index }, i) => index === i);
      return same ? '슬라이드를 옮기거나 복제하거나 지워 보세요.' : all;
    }
    if (this.by === 'ranges') return ranges(this.rangeText, slides.length);
    if (this.by === 'every') {
      const size = Number(this.size);
      if (!size) return '몇 장씩 나눌지 적어 주세요.';
      return size < slides.length ? every(size, slides.length) : `모두 ${slides.length}장이라 나뉘지 않습니다.`;
    }
    const at = [...slides.keys()].filter((i) => this.grid.chosen.has(slides[i]));
    return at.length ? [{ at }] : '저장할 슬라이드를 눌러 고르세요.';
  }

  private refresh(): void {
    const made = this.groups();
    const groups = typeof made === 'string' ? [] : made;
    this.save.textContent = this.job ? '그만하기' : groups.length > 1 ? `파일 ${groups.length}개로 저장` : '저장';
    this.save.disabled = !this.job && !groups.length;
    const count = groups.reduce((sum, { at }) => sum + at.length, 0);
    this.caption.textContent = typeof made === 'string' ? made : `슬라이드 ${count}장을${groups.length > 1 ? `${groups.length > MANY ? ' 새 폴더에' : ''} 파일 ${groups.length}개로` : ''} 저장합니다.`;
    this.place.replaceChildren(this.output ? `저장할 곳: ${this.output} ` : '원본은 그대로 두고, 같은 폴더에 새 파일로 저장합니다. ', button('바꾸기', () => void this.pickOutput(), { className: 'link', disabled: !!this.job }));
    // 나눌 때는 어느 슬라이드가 어느 파일로 가는지 색 띠로 보여 준다.
    const striped = this.tool === 'split' && this.by !== 'chosen' && groups.length > 0;
    for (const slide of this.slides) delete this.grid.card(slide)!.dataset.group;
    if (striped) for (const [n, { at }] of groups.entries()) for (const i of at) this.grid.card(this.slides[i])!.dataset.group = String(n % 2);
    this.grid.box.classList.toggle('grouped', striped);
  }

  private async pickOutput(): Promise<void> {
    this.output = (await chooseOutput().catch((error) => (console.error(error), null))) ?? this.output;
    this.refresh();
  }

  private async run(): Promise<void> {
    if (this.job) return this.job.abort();
    const groups = this.groups();
    if (typeof groups === 'string' || !groups.length) return;
    const job = (this.job = new AbortController());
    const { signal } = job;
    this.panel.inert = this.tabs.inert = this.list.inert = this.grid.locked = true;
    this.result.classList.remove('failed');
    this.refresh();
    const { slides, tool } = this;
    const used = [...new Set(groups.flatMap(({ at }) => at.map((i) => slides[i].entry)))];
    const names: string[] = [];
    const changes = new Set<Change>();
    let failure = '';
    let folder = '';
    const worker = new DeckWorker(signal);
    try {
      this.result.textContent = '파일을 읽는 중…';
      const sources: ArrayBuffer[] = [];
      for (const { file } of used) {
        sources.push(
          await readImage(file.id, true).catch((error) => {
            throw new DocumentError(`${file.name}: ${error === CHANGED ? '고른 뒤에 내용이 바뀌었습니다. 빼고 다시 추가해 주세요' : '파일이 옮겨졌거나 읽을 수 없습니다'}`, '');
          }),
        );
        signal.throwIfAborted();
      }
      await worker.open(sources);
      const first = slides[groups[0].at[0]].entry.file;
      if (groups.length > MANY) folder = await startBatch(first.id, tool);
      for (const [n, { at, range }] of groups.entries()) {
        this.result.textContent = groups.length > 1 ? `${groups.length}개 중 ${n + 1}번째를 만드는 중…` : '새 파일을 만드는 중…';
        const made = await worker.make(at.map((i) => ({ source: used.indexOf(slides[i].entry), index: slides[i].index })));
        signal.throwIfAborted();
        // 새 파일은 맨 앞 슬라이드가 든 파일을 틀로 쓰므로 형식도 그것을 따른다.
        const { file } = slides[at[0]].entry;
        const kind = /\.show$/i.test(file.name) ? 'show' : 'pptx';
        const name = await saveImage(first.id, tool === 'split' ? 'pick-slides' : tool, kind, made.data.buffer, range && { from: String(range[0]), to: String(range[1]) }).catch((error) => {
          console.error(error);
          throw new DocumentError('이 폴더에 저장할 수 없습니다', '');
        });
        names.push(name);
        for (const change of made.changes) changes.add(change);
      }
    } catch (error) {
      if (!signal.aborted) {
        if (!(error instanceof DocumentError)) console.error(error);
        failure = error instanceof DocumentError ? error.title : '새 파일을 만들지 못했습니다';
      }
    }
    worker.close();
    if (folder) await endBatch().catch(console.error);
    // 그사이 도구를 닫았다.
    if (this.job !== job) return;
    const stopped = signal.aborted;
    this.stop();
    this.draw();
    const parts = [names.length > 1 ? `${folder ? `새 폴더 ${folder}에 ` : ''}파일 ${names.length}개를 저장했습니다.` : names.length ? `${names[0]}로 저장했습니다.` : '저장하지 않았습니다.'];
    if (failure) parts.push(`${failure}.`);
    if (stopped && names.length) parts.push('나머지는 그만두었습니다.');
    for (const change of changes) parts.push(CHANGES[change]);
    this.result.replaceChildren(parts.join(' '));
    this.result.classList.toggle('failed', !!failure);
    if (names.length) this.result.append(' ', button('폴더에서 보기', () => void showSaved().catch(console.error)));
  }

  private key = (event: KeyboardEvent) => {
    if (!this.open || dialogOpen() || this.job || event.target instanceof HTMLInputElement) return;
    const key = event.key.toLowerCase();
    if (key === 'escape') {
      if (!this.grid.cancel()) this.grid.choose([]);
    } else if (event.ctrlKey && key === 'z') this.undo();
    else if (event.ctrlKey && key === 'a') this.grid.choose(this.slides);
    else if (key === 'delete' && this.picked.length) this.erase(this.picked);
    else return;
    event.preventDefault();
  };
}

const thumbOf = (card: HTMLElement) => card.querySelector<HTMLElement>('.card-thumb')!;
