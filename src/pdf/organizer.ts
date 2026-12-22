import type { PDFDocumentProxy } from 'pdfjs-dist';
import { detectFormat } from '../detect.ts';
import { askSecret, dialogOpen } from '../dialog.ts';
import { button, element } from '../dom.ts';
import { DocumentError } from '../errors.ts';
import { drawIcons } from '../icons.ts';
import {
  chooseOutput,
  closeBench,
  onImagesAdded,
  openBench,
  pickImages,
  readImage,
  removeImage,
  savePdf,
  showSaved,
  type ImageFile,
} from '../platform.ts';
import type { Loss } from './assemble.ts';
import { Builder } from './builder.ts';
import { Grid } from './grid.ts';
import { every, ranges, type Group } from './order.ts';
import { Thumbs } from './thumbs.ts';

export type PdfTool = 'merge' | 'arrange' | 'split';

export const PDF_TOOLS: { tool: PdfTool; name: string; what: string }[] = [
  { tool: 'merge', name: '합치기', what: '여러 PDF를 하나로 만듭니다' },
  { tool: 'arrange', name: '쪽 정리', what: '쪽을 옮기고, 돌리고, 지웁니다' },
  { tool: 'split', name: '나누기', what: '여러 파일로 나눕니다' },
];

const LOST: Record<Loss, string> = {
  signature: '전자서명은 새 파일에서 효력이 없어 뺐습니다.',
  attachment: '첨부 파일은 옮기지 않았습니다.',
};

/** 목록에 담은 PDF. 열지 못하면 doc 이 없고 note 에 까닭이 적힌다. */
interface Entry {
  file: ImageFile;
  row: HTMLElement;
  note: HTMLElement;
  password: string;
  doc?: PDFDocumentProxy;
}

/** 화면의 쪽 하나. 돌리면 새로 만든다. 되돌리기는 예전 것을 다시 보여 주면 된다. */
interface Page {
  readonly entry: Entry;
  /** 0부터 */
  readonly index: number;
  readonly turns: number;
}

type State = { entries: Entry[]; pages: Page[] };
type SplitBy = 'ranges' | 'every' | 'chosen';

/** PDF 도구 화면. 세 도구가 같은 파일과 쪽을 함께 쓴다. */
export class Organizer {
  private host: HTMLElement;
  private tool: PdfTool = 'merge';
  private entries: Entry[] = [];
  private pages: Page[] = [];
  private past: State[] = [];
  private by: SplitBy = 'ranges';
  private rangeText = '';
  private size = '1';
  private output = '';
  private job: AbortController | undefined;
  /** 열 때마다 는다. 닫은 뒤에 끝난 읽기를 버리는 데 쓴다. */
  private turn = 0;
  private adding: Promise<void> = Promise.resolve();
  private loading = 0;
  onClose?: () => void;

  private tabs = element('div', { className: 'tool-tabs', role: 'tablist', ariaLabel: 'PDF 도구' });
  private list = element('ul', { className: 'tool-files' });
  private middle = element('section', { className: 'tool-middle', ariaLabel: '쪽' });
  private caption = element('p', { className: 'tool-caption', role: 'status' });
  private panel = element('div', { className: 'tool-options' });
  private folder = element('p', { className: 'side-note' });
  private notice = element('p', { className: 'side-note' });
  private save = button('', () => void this.saveAll(), { className: 'primary tool-save' });
  private result = element('p', { className: 'tool-result', role: 'status' });
  private empty = element('div', { className: 'tool-empty' }, element('p', {}, 'PDF를 추가하거나 이 창에 끌어다 놓으세요. 폴더도 됩니다.'));
  private files: Grid<Entry>;
  private sheets: Grid<Page>;
  private fileThumbs: Thumbs;
  private thumbs: Thumbs;

  constructor(host: HTMLElement) {
    this.host = host;
    this.files = new Grid<Entry>((entry) => this.fileCard(entry), (card) => this.fileThumbs.forget(thumbOf(card)));
    this.sheets = new Grid<Page>((page) => this.pageCard(page), (card) => this.thumbs.forget(thumbOf(card)));
    this.fileThumbs = new Thumbs(this.files.box);
    this.thumbs = new Thumbs(this.sheets.box);
    this.files.onMove = (entries) => this.reorderFiles(entries);
    this.sheets.onMove = (pages) => this.change(pages);
    this.files.onChoose = this.sheets.onChoose = () => (this.drawPanel(), this.refresh());

    onImagesAdded((files) => this.open && this.add(files));
    window.addEventListener('keydown', this.key);
    const back = button('돌아가기', () => void this.close(), { className: 'tool-back' });
    back.dataset.icon = 'previous';
    const add = (label: string, folder: boolean, className = '') => button(label, () => void pickImages(folder).catch(console.error), { className });
    this.empty.append(add('PDF 추가', false, 'primary'));
    this.middle.append(this.empty, this.files.box, this.sheets.box, this.caption);
    host.append(
      element('header', {}, back, this.tabs),
      element(
        'div',
        { className: 'tool-body' },
        element('section', { ariaLabel: '파일 목록' }, element('div', { className: 'buttons' }, add('PDF 추가', false), add('폴더 추가', true)), this.list),
        this.middle,
        element(
          'section',
          { ariaLabel: '고르기' },
          this.panel,
          element(
            'div',
            { className: 'tool-finish' },
            this.notice,
            this.folder,
            element('div', { className: 'buttons' }, button('저장할 폴더 바꾸기', () => void this.pickOutput())),
            this.save,
            this.result,
          ),
        ),
      ),
    );
    drawIcons(host);
  }

  get open(): boolean {
    return !this.host.hidden;
  }

  /** `own` 이면 이 창에서 보던 PDF 부터 담는다. 그 문서를 연 암호를 다시 묻지 않는다. */
  async show(tool: PdfTool, own: boolean, password = ''): Promise<void> {
    this.host.hidden = false;
    this.turn++;
    this.entries = [];
    this.pages = [];
    this.past = [];
    this.output = this.rangeText = '';
    this.size = '1';
    this.by = 'ranges';
    this.adding = Promise.resolve();
    this.loading = 0;
    this.list.replaceChildren();
    this.result.replaceChildren();
    this.choose(tool);
    this.add(await openBench('pdf', own), password);
  }

  async close(): Promise<void> {
    this.turn++;
    this.stop();
    this.files.show([]);
    this.sheets.show([]);
    for (const { doc } of this.entries) void doc?.loadingTask.destroy();
    this.entries = [];
    this.pages = [];
    this.past = [];
    this.host.hidden = true;
    this.onClose?.();
    await closeBench();
  }

  private stop(): void {
    this.job?.abort();
    this.job = undefined;
    this.panel.inert = this.list.inert = false;
    this.files.locked = this.sheets.locked = false;
  }

  /** 하나씩 차례로 연다. 암호를 묻는 창이 겹치지 않는다. */
  private add(files: ImageFile[], password = ''): void {
    const { turn } = this;
    for (const file of files) {
      const note = element('span', { className: 'recent-place' }, '여는 중…');
      const entry: Entry = { file, note, password, row: element('li') };
      const name = element('div', { className: 'tool-name', title: `${file.folder}\\${file.name}` }, element('b', {}, file.name), note);
      entry.row.append(name, button('×', () => this.remove(entry), { className: 'tool-remove', ariaLabel: `${file.name} 빼기`, title: '목록에서 빼기' }));
      this.entries.push(entry);
      this.list.append(entry.row);
      this.loading++;
      this.adding = this.adding.then(async () => {
        if (turn !== this.turn) return;
        if (this.entries.includes(entry)) await this.load(entry, turn);
        if (turn !== this.turn) return;
        this.loading--;
        this.draw();
      });
    }
    this.past = [];
    this.draw();
  }

  private async load(entry: Entry, turn: number): Promise<void> {
    try {
      const doc = await this.read(entry);
      if (turn !== this.turn || !this.entries.includes(entry)) return void doc.loadingTask.destroy();
      entry.doc = doc;
      entry.note.textContent = `${doc.numPages}쪽${entry.password ? ' · 암호' : ''}`;
      const added = Array.from({ length: doc.numPages }, (_, index): Page => ({ entry, index, turns: 0 }));
      this.pages = [...this.pages, ...added];
      this.past = [];
    } catch (error) {
      if (!(error instanceof DocumentError)) console.error(error);
      entry.note.textContent = error instanceof DocumentError ? error.title : '손상된 PDF라 열 수 없음';
      entry.note.className = 'recent-place failed';
    }
  }

  private async read(entry: Entry): Promise<PDFDocumentProxy> {
    const data = await readImage(entry.file.id).catch((error) => {
      console.error(error);
      throw new DocumentError('파일을 읽을 수 없음', '');
    });
    if (detectFormat(new Uint8Array(data)) !== 'pdf') throw new DocumentError('PDF가 아님', '');
    const { loadPdf, isRestricted } = await import('../engines/pdf.ts');
    const task = loadPdf(data);
    let tried = false;
    let gaveUp = false;
    task.onPassword = async (answer: (password: string) => void) => {
      let password: string | undefined = tried ? undefined : entry.password;
      if (!password) password = await askSecret(entry.file.name, tried ? '암호가 맞지 않습니다. 다시 입력해 주세요.' : '암호가 걸린 PDF입니다. 암호를 입력해 주세요.');
      tried = true;
      if (password === undefined) {
        gaveUp = true;
        return void task.destroy();
      }
      entry.password = password;
      answer(password);
    };
    const doc = await task.promise.catch((error) => {
      throw gaveUp ? new DocumentError('암호를 넣지 않아 열지 않음', '') : error;
    });
    // 새 파일에는 제한이 남지 않으므로, 하나라도 막아 둔 문서는 다루지 않는다.
    if (await isRestricted(doc)) {
      void task.destroy();
      throw new DocumentError('편집이 제한된 PDF라 다루지 않음', '');
    }
    return doc;
  }

  private remove(entry: Entry): void {
    if (this.job) return;
    this.entries = this.entries.filter((each) => each !== entry);
    this.pages = this.pages.filter((page) => page.entry !== entry);
    this.past = [];
    entry.row.remove();
    this.draw();
    void entry.doc?.loadingTask.destroy();
    void removeImage(entry.file.id).catch(console.error);
  }

  /** 파일 순서를 바꾸면 쪽도 파일끼리 다시 모인다. */
  private reorderFiles(opened: Entry[]): void {
    this.keep();
    this.entries = [...opened, ...this.entries.filter(({ doc }) => !doc)];
    this.pages = this.entries.flatMap((entry) => this.pages.filter((page) => page.entry === entry));
    this.list.append(...this.entries.map(({ row }) => row));
    this.draw();
  }

  private keep(): void {
    this.past.push({ entries: this.entries, pages: this.pages });
    this.result.replaceChildren();
  }

  private change(pages: Page[], chosen: Iterable<Page> = this.sheets.chosen): void {
    this.keep();
    this.pages = pages;
    const kept = new Set(chosen);
    this.draw();
    this.sheets.choose(kept);
  }

  private undo(): void {
    const last = this.past.pop();
    if (!last || this.job) return;
    this.entries = last.entries;
    this.pages = last.pages;
    this.list.append(...this.entries.map(({ row }) => row));
    this.result.replaceChildren();
    this.draw();
  }

  /** 고른 쪽. 아무것도 고르지 않았으면 비어 있다. */
  private get picked(): Page[] {
    return this.pages.filter((page) => this.sheets.chosen.has(page));
  }

  private rotate(targets: Page[], by: number): void {
    const made = new Map(targets.map((page) => [page, { ...page, turns: (page.turns + by) % 4 }]));
    const chosen = targets.filter((page) => this.sheets.chosen.has(page)).map((page) => made.get(page)!);
    this.change(this.pages.map((page) => made.get(page) ?? page), [...[...this.sheets.chosen].filter((page) => !made.has(page)), ...chosen]);
  }

  private erase(targets: Page[]): void {
    const gone = new Set(targets);
    this.change(this.pages.filter((page) => !gone.has(page)));
  }

  /** 고른 것을 한 자리 앞이나 뒤로. 마우스 없이도 순서를 바꿀 수 있다. */
  private step(by: -1 | 1): void {
    const shift = <T>(items: readonly T[], chosen: ReadonlySet<T>): T[] => {
      const next = [...items];
      const order = by < 0 ? [...next.keys()] : [...next.keys()].reverse();
      for (const i of order) {
        const j = i + by;
        if (chosen.has(next[i]) && next[j] !== undefined && !chosen.has(next[j])) [next[i], next[j]] = [next[j], next[i]];
      }
      return next;
    };
    if (this.tool === 'merge') this.reorderFiles(shift(this.files.items, this.files.chosen));
    else this.change(shift(this.pages, this.sheets.chosen));
  }

  private choose(tool: PdfTool): void {
    this.tool = tool;
    this.tabs.replaceChildren(
      ...PDF_TOOLS.map((each) => {
        const tab = button(each.name, () => (this.result.replaceChildren(), this.choose(each.tool)), {
          role: 'tab',
          ariaSelected: String(each.tool === tool),
          disabled: !!this.job,
        });
        tab.dataset.icon = each.tool;
        return tab;
      }),
    );
    drawIcons(this.tabs);
    this.draw();
  }

  private draw(): void {
    const opened = this.entries.filter(({ doc }) => doc);
    const merging = this.tool === 'merge';
    this.empty.hidden = this.entries.length > 0;
    this.files.box.hidden = !opened.length || !merging;
    this.sheets.box.hidden = !this.pages.length || merging;
    // 보이지 않는 판도 맞춰 두어야 뺀 파일의 그림이 남지 않는다.
    this.files.show(opened);
    this.sheets.show(this.pages);
    for (const entry of opened) this.labelFile(entry);
    const several = opened.length > 1;
    for (const [i, page] of this.pages.entries()) {
      const label = this.sheets.card(page)!.querySelector('.card-label')!;
      const from = several ? `${page.entry.file.name} ${page.index + 1}쪽` : page.index === i ? '' : `원래 ${page.index + 1}쪽`;
      label.replaceChildren(element('b', {}, String(i + 1)), element('small', { title: from }, from));
    }
    this.drawPanel();
    this.refresh();
  }

  private card(name: string, ...tools: HTMLElement[]): HTMLElement {
    const card = element('div', { className: 'card', role: 'button', tabIndex: 0, title: name });
    card.append(element('div', { className: 'card-thumb' }), element('div', { className: 'card-tools' }, ...tools), element('div', { className: 'card-label' }));
    card.onkeydown = (event) => {
      if (event.target !== card || (event.key !== ' ' && event.key !== 'Enter')) return;
      event.preventDefault();
      card.click();
    };
    return card;
  }

  private cardTool(label: string, icon: string, act: () => void): HTMLElement {
    const made = button('', () => !this.job && act(), { className: 'card-tool', ariaLabel: label, title: label });
    made.dataset.icon = icon;
    return made;
  }

  private pageCard(page: Page): HTMLElement {
    const card = this.card(
      `${page.entry.file.name} ${page.index + 1}쪽`,
      this.cardTool('오른쪽으로 돌리기', 'turn', () => this.rotate([page], 1)),
      this.cardTool('지우기', 'erase', () => this.erase([page])),
    );
    drawIcons(card);
    this.thumbs.show(thumbOf(card), { doc: page.entry.doc!, index: page.index, turns: page.turns });
    return card;
  }

  private fileCard(entry: Entry): HTMLElement {
    const card = this.card(entry.file.name, this.cardTool('목록에서 빼기', 'erase', () => this.remove(entry)));
    drawIcons(card);
    return card;
  }

  /** 파일 카드는 그 파일에서 지금 맨 앞에 있는 쪽을 보여 준다. */
  private labelFile(entry: Entry): void {
    const card = this.files.card(entry)!;
    const own = this.pages.filter((page) => page.entry === entry);
    const all = entry.doc!.numPages;
    card.querySelector('.card-label')!.replaceChildren(
      element('b', {}, entry.file.name),
      element('small', {}, own.length === all ? `${all}쪽` : `${all}쪽 중 ${own.length}쪽`),
    );
    const [first] = own;
    const key = first ? `${first.index}/${first.turns}` : '';
    if (card.dataset.first === key) return;
    card.dataset.first = key;
    thumbOf(card).replaceChildren();
    if (first) this.fileThumbs.show(thumbOf(card), { doc: entry.doc!, index: first.index, turns: first.turns });
    else this.fileThumbs.forget(thumbOf(card));
  }

  private groups(): Group[] | string {
    const total = this.pages.length;
    if (this.tool !== 'split') return total ? [{ at: [...this.pages.keys()] }] : '남은 쪽이 없습니다.';
    if (this.by === 'ranges') return ranges(this.rangeText, total);
    if (this.by === 'every') {
      const size = Number(this.size);
      if (!size) return '몇 쪽씩 나눌지 적어 주세요.';
      return size < total ? every(size, total) : `모두 ${total}쪽이라 나뉘지 않습니다.`;
    }
    const at = [...this.pages.keys()].filter((i) => this.sheets.chosen.has(this.pages[i]));
    return at.length ? [{ at }] : '저장할 쪽을 눌러 고르세요.';
  }

  /** 저장할 수 없는 까닭. 없으면 빈 글 */
  private problem(): string {
    if (this.loading) return 'PDF를 여는 중입니다.';
    if (!this.pages.length) return this.entries.some(({ doc }) => doc) ? '남은 쪽이 없습니다.' : '';
    const used = new Set(this.pages.map(({ entry }) => entry)).size;
    if (this.tool === 'merge' && used < 2) return '합칠 PDF를 두 개 이상 추가하세요.';
    if (this.tool === 'arrange' && used < 2) {
      const [{ entry }] = this.pages;
      if (this.pages.length === entry.doc!.numPages && this.pages.every(({ index, turns }, i) => index === i && !turns)) return '쪽을 옮기거나 돌리거나 지워 보세요.';
    }
    const groups = this.groups();
    return typeof groups === 'string' ? groups : '';
  }

  private refresh(): void {
    this.folder.textContent = `저장할 곳: ${this.output || '원본과 같은 폴더'}`;
    const locked = this.pages.some(({ entry }) => entry.password);
    this.notice.textContent = locked ? '암호가 걸린 파일이 있습니다. 새 파일은 암호 없이 저장됩니다.' : '';
    const problem = this.problem();
    const made = problem ? [] : this.groups();
    const groups = typeof made === 'string' ? [] : made;
    if (this.job) this.save.textContent = '그만하기';
    else if (this.tool === 'split') this.save.textContent = groups.length > 1 ? `파일 ${groups.length}개로 저장` : '저장';
    else this.save.textContent = '한 PDF로 저장';
    this.save.disabled = !this.job && !groups.length;
    const pages = this.tool === 'split' ? groups.reduce((sum, { at }) => sum + at.length, 0) : this.pages.length;
    this.caption.textContent = problem || (groups.length ? `${pages}쪽${groups.length > 1 ? `을 파일 ${groups.length}개로` : ''} 저장합니다.` : '');
    // 나눌 때는 어느 쪽이 어느 파일로 가는지 색 띠로 보여 준다.
    for (const page of this.pages) delete this.sheets.card(page)!.dataset.group;
    if (this.tool === 'split' && this.by !== 'chosen') {
      for (const [n, { at }] of groups.entries()) for (const i of at) this.sheets.card(this.pages[i])!.dataset.group = String(n % 2);
    }
    this.sheets.box.classList.toggle('grouped', this.tool === 'split' && this.by !== 'chosen' && groups.length > 0);
  }

  private async pickOutput(): Promise<void> {
    this.output = (await chooseOutput().catch((error) => (console.error(error), null))) ?? this.output;
    this.refresh();
  }

  private async saveAll(): Promise<void> {
    if (this.job) return this.job.abort();
    const groups = this.groups();
    if (typeof groups === 'string' || this.problem()) return;
    const job = (this.job = new AbortController());
    const { signal } = job;
    this.panel.inert = this.list.inert = true;
    this.files.locked = this.sheets.locked = true;
    this.result.replaceChildren();
    this.choose(this.tool);
    const { pages } = this;
    const builder = new Builder(signal);
    const opened = new Map<Entry, number>();
    const losses = new Set<Loss>();
    const names: string[] = [];
    let failure = '';
    try {
      for (const [n, { at, range }] of groups.entries()) {
        signal.throwIfAborted(); // 닫고 다시 연 화면에 글을 남기지 않는다
        this.result.textContent = groups.length > 1 ? `${groups.length}개 중 ${n + 1}번째를 만드는 중…` : '새 PDF를 만드는 중…';
        const chosen = at.map((i) => pages[i]);
        for (const { entry } of chosen) {
          if (opened.has(entry)) continue;
          const { file, password, doc } = entry;
          const data = await readImage(file.id).catch((error) => {
            console.error(error);
            throw new Error(`${file.name}: 파일이 옮겨졌거나 읽을 수 없습니다`);
          });
          signal.throwIfAborted();
          await builder.open({ id: opened.size, name: file.name, password, pages: doc!.numPages, data });
          opened.set(entry, opened.size);
        }
        const made = await builder.make(chosen.map(({ entry, index, turns }) => ({ source: opened.get(entry)!, index, turns })));
        signal.throwIfAborted();
        const several = new Set(chosen.map(({ entry }) => entry)).size > 1;
        const tool = this.tool === 'split' ? 'pick' : several ? 'merge' : 'arrange';
        // 쪽 번호는 화면의 순서로 세므로, 이름은 맨 앞에 놓인 파일 것 하나만 쓴다.
        names.push(
          await savePdf(pages[0].entry.file.id, tool, made.data, range).catch((error) => {
            console.error(error);
            throw new Error('이 폴더에 저장할 수 없습니다');
          }),
        );
        for (const loss of made.losses) losses.add(loss);
      }
    } catch (error) {
      if (!signal.aborted) failure = (error as Error).message;
    }
    builder.close();
    // 그사이 도구를 닫았다.
    if (this.job !== job) return;
    const stopped = signal.aborted;
    this.stop();
    this.choose(this.tool);
    const parts = [names.length > 1 ? `파일 ${names.length}개를 저장했습니다.` : names.length ? `${names[0]}로 저장했습니다.` : '저장하지 않았습니다.'];
    if (failure) parts.push(`${failure}.`);
    if (stopped && names.length) parts.push('나머지는 그만두었습니다.');
    for (const loss of losses) parts.push(LOST[loss]);
    this.result.replaceChildren(parts.join(' '));
    this.result.classList.toggle('failed', !!failure);
    if (names.length) this.result.append(' ', button('폴더에서 보기', () => void showSaved().catch(console.error)));
  }

  private drawPanel(): void {
    // 숫자를 적는 동안 다시 그리면 커서가 사라진다.
    if (this.panel.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement) return;
    const { name, what } = PDF_TOOLS.find(({ tool }) => tool === this.tool)!;
    const note = (text: string) => element('p', { className: 'side-note' }, text);
    const row = (...inside: Node[]) => element('div', { className: 'tool-pills' }, ...inside);
    const act = (label: string, run: () => void, enabled = true) => button(label, run, { disabled: !enabled });
    const undo = act('되돌리기', () => this.undo(), this.past.length > 0);
    undo.title = 'Ctrl+Z';
    const { picked } = this;
    const parts: Node[] = [];
    switch (this.tool) {
      case 'merge': {
        const some = this.files.chosen.size > 0;
        parts.push(
          note('파일을 끌어 순서를 바꾸세요. 쪽마다 고르려면 위의 [쪽 정리]를 누르세요.'),
          row(act('앞으로', () => this.step(-1), some), act('뒤로', () => this.step(1), some), undo),
          note(some ? '' : '파일을 누르고 [앞으로], [뒤로]로 옮길 수도 있습니다.'),
        );
        break;
      }
      case 'arrange': {
        const some = picked.length > 0;
        parts.push(
          note('쪽을 끌어 옮기세요. 여러 쪽을 눌러 고르면 함께 움직입니다. Shift를 누르고 누르면 그 사이가 모두 골라집니다.'),
          element('h3', {}, some ? `고른 쪽 ${picked.length}개` : '고른 쪽 없음'),
          row(act('왼쪽으로 돌리기', () => this.rotate(picked, 3), some), act('오른쪽으로 돌리기', () => this.rotate(picked, 1), some)),
          row(act('앞으로', () => this.step(-1), some), act('뒤로', () => this.step(1), some), act('지우기', () => this.erase(picked), some)),
          row(act('모두 고르기', () => this.sheets.choose(this.pages), this.pages.length > 0), act('고른 것 풀기', () => this.sheets.choose([]), some), undo),
        );
        break;
      }
      case 'split': {
        const ways: [string, SplitBy][] = [['범위로', 'ranges'], ['몇 쪽씩', 'every'], ['고른 쪽만', 'chosen']];
        parts.push(
          element(
            'div',
            { className: 'tool-pills', role: 'group', ariaLabel: '나누는 방법' },
            ...ways.map(([text, by]) => button(text, () => ((this.by = by), this.drawPanel(), this.refresh()), { ariaPressed: String(by === this.by) })),
          ),
        );
        const input = (label: string, value: string, placeholder: string, set: (value: string) => string, unit = '') => {
          const field = element('input', { type: 'text', value, placeholder });
          field.oninput = () => {
            const clean = set(field.value);
            if (clean !== field.value) field.value = clean;
            this.result.replaceChildren();
            this.refresh();
          };
          return element('label', { className: 'tool-field' }, element('span', {}, label), field, element('small', {}, unit));
        };
        if (this.by === 'ranges') {
          parts.push(
            input('쪽 범위', this.rangeText, '예: 1-3, 4-10', (value) => (this.rangeText = value)),
            note('쉼표로 나눈 것마다 파일이 하나씩 만들어집니다. 끝까지는 "11-"처럼 적습니다.'),
          );
        } else if (this.by === 'every') {
          parts.push(
            input('나눌 크기', this.size, '1', (value) => (this.size = value.replace(/\D/g, '').slice(0, 5)), '쪽씩'),
            note('1을 적으면 한 쪽마다 파일이 하나씩 만들어집니다.'),
          );
        } else {
          parts.push(
            note('저장할 쪽을 누르세요. 고른 쪽을 모아 한 파일로 만듭니다.'),
            row(
              act('모두 고르기', () => this.sheets.choose(this.pages), this.pages.length > 0),
              act('고른 것 풀기', () => this.sheets.choose([]), picked.length > 0),
            ),
          );
        }
        break;
      }
    }
    this.panel.replaceChildren(element('h2', {}, name), note(`${what}. 원본은 그대로 두고 새 파일을 만듭니다.`), ...parts);
  }

  private key = (event: KeyboardEvent) => {
    if (!this.open || dialogOpen() || this.job || event.target instanceof HTMLInputElement) return;
    const key = event.key.toLowerCase();
    if (key === 'escape') {
      if (!this.files.cancel() && !this.sheets.cancel()) this.board.choose([]);
    } else if (event.ctrlKey && key === 'z') this.undo();
    else if (event.ctrlKey && key === 'a') this.selectAll();
    else if (key === 'delete' && this.tool === 'arrange' && this.picked.length) this.erase(this.picked);
    else return;
    event.preventDefault();
  };

  private get board(): { choose(items: never[]): void } {
    return this.tool === 'merge' ? this.files : this.sheets;
  }

  private selectAll(): void {
    if (this.tool === 'merge') this.files.choose(this.files.items);
    else this.sheets.choose(this.pages);
  }
}

const thumbOf = (card: HTMLElement) => card.querySelector<HTMLElement>('.card-thumb')!;
