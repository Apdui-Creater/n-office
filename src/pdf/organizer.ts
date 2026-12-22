import type { PDFDocumentProxy } from 'pdfjs-dist';
import { detectFormat, detectImage, isMoving, type ImageKind } from '../detect.ts';
import { askSecret, dialogOpen } from '../dialog.ts';
import { button, element } from '../dom.ts';
import { DocumentError } from '../errors.ts';
import { drawIcons } from '../icons.ts';
import { heading, note, pills as pillRow } from '../fields.ts';
import { bytes, type Rect, type Size } from '../images/edit.ts';
import { Editor } from '../images/worker.ts';
import {
  CHANGED,
  chooseOutput,
  closeBench,
  endBatch,
  MANY,
  onImagesAdded,
  openBench,
  pickImages,
  readImage,
  removeImage,
  saveImage,
  showSaved,
  startBatch,
  type ImageFile,
} from '../platform.ts';
import type { Heading } from '../outline.ts';
import { restore, stepsPanel, type Task } from '../tasks.ts';
import type { Loss } from './assemble.ts';
import { Builder } from './builder.ts';
import { convert } from './convert.ts';
import { compare } from './compare.ts';
import { DECORS, decorPanel, decorProblem, decorSummary, markImage, numbersFor, stampOf, startDecor, trimFor, type Decor, type MarkImage } from './decor.ts';
import type { Finish } from './finish.ts';
import { Grid } from './grid.ts';
import { pictureOf, type Picture } from './export.ts';
import { every, ranges, type Group } from './order.ts';
import type { Paper } from './paper.ts';
import type { PhotoPage } from './photos.ts';
import { decorate, drawPage, drawPhoto, Thumbs, type Look } from './thumbs.ts';

export type PdfTool = 'merge' | 'arrange' | 'split' | 'document' | 'album' | 'image' | Decor | 'steps';

export const PDF_TOOLS: { tool: PdfTool; name: string; what: string }[] = [
  { tool: 'merge', name: '합치기', what: '여러 PDF를 하나로 만듭니다' },
  { tool: 'arrange', name: '쪽 정리', what: '쪽을 옮기고, 돌리고, 지웁니다' },
  { tool: 'split', name: '나누기', what: '여러 파일로 나눕니다' },
  { tool: 'document', name: '문서를 PDF로', what: '한글, Word, PPT를 PDF로 바꿉니다' },
  { tool: 'album', name: '사진을 PDF로', what: '사진 여러 장을 한 PDF로 묶습니다' },
  { tool: 'image', name: '그림으로 저장', what: '쪽마다 JPG나 PNG로 저장합니다' },
  { tool: 'compress', name: '압축', what: '문서 안의 사진을 줄여 용량을 낮춥니다' },
  { tool: 'number', name: '쪽 번호', what: '쪽마다 번호를 적습니다' },
  { tool: 'mark', name: '워터마크', what: '모든 쪽에 글이나 그림을 넣습니다' },
  { tool: 'trim', name: '여백 자르기', what: '쪽 둘레의 여백을 잘라 냅니다' },
  { tool: 'steps', name: '여러 단계', what: '여러 가지를 한 번에 하고, 자주 쓰는 작업으로 저장합니다' },
];

const LOST: Record<Loss, string> = {
  signature: '전자서명은 새 파일에서 효력이 없어 뺐습니다.',
  attachment: '첨부 파일은 옮기지 않았습니다.',
};

/** 목록에 담은 문서나 사진. 열지 못하면 count 가 없고 note 에 까닭이 적힌다. */
interface Entry {
  file: ImageFile;
  row: HTMLElement;
  note: HTMLElement;
  /** 목록에 적는 쪽 수. 저장하고 나면 뒤에 결과가 붙는다. */
  what: string;
  password: string;
  /** 바꾸면서 원본과 달라졌을 수 있는 데 */
  warnings?: string[];
  /** 쪽 수 */
  count?: number;
  doc?: PDFDocumentProxy;
  /** 한글, Word, PPT 를 바꾼 PDF. doc 은 이것을 연 것이다. */
  made?: { data: Blob; headings: Heading[]; pages: number };
  /** 원래 크기와 화면에 보여 줄 작은 그림. 여러 쪽인 TIFF 는 여러 장이다. */
  photo?: { kind: ImageKind; pages: Small[] };
}

/** 화면의 쪽 하나. 돌리면 새로 만든다. 되돌리기는 예전 것을 다시 보여 주면 된다. */
interface Page {
  readonly entry: Entry;
  /** 0부터 */
  readonly index: number;
  readonly turns: number;
}

type Small = { size: Size; image: ImageBitmap };
type State = { entries: Entry[]; pages: Page[] };
type SplitBy = 'ranges' | 'every' | 'chosen';

const startPicture = () => ({ kind: 'jpg' as Picture, dpi: 150, chosen: false });
const startPaper = (): Paper => ({ size: 'a4', way: 'auto', margin: 10 });

/** PDF 도구 화면. 모든 도구가 같은 파일과 쪽을 함께 쓴다. */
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
  private paper = startPaper();
  private picture = startPicture();
  private decor = startDecor();
  /** '여러 단계'에서 고른 것 */
  private steps = new Set<string>();
  private stamp: { key: string; image?: Blob; made: Promise<MarkImage> } | undefined;
  private trims = new WeakMap<Page, { key: string; made: Promise<Rect> }>();
  private timer: number | undefined;
  /** 사진을 읽어 작은 그림을 만들고, 저장할 때 넣을 그림으로 바꾼다. */
  private editor = new Editor();
  private job: AbortController | undefined;
  /** 열 때마다 는다. 닫은 뒤에 끝난 읽기를 버리는 데 쓴다. */
  private turn = 0;
  /** 문서를 PDF 로 바꾸는 중에 도구를 닫으면 멈춘다. */
  private opening = new AbortController();
  private adding: Promise<void> = Promise.resolve();
  private loading = 0;
  private lent: ImageFile[] | undefined;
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
  private empty = element('div', { className: 'tool-empty' }, element('p', {}, 'PDF, 한글, Word, PPT, 사진을 추가하거나 이 창에 끌어다 놓으세요. 폴더도 됩니다.'));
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
    this.empty.append(add('파일 추가', false, 'primary'));
    this.middle.append(this.empty, this.files.box, this.sheets.box, this.caption);
    host.append(
      element('header', {}, back, this.tabs),
      element(
        'div',
        { className: 'tool-body' },
        element('section', { ariaLabel: '파일 목록' }, element('div', { className: 'buttons' }, add('파일 추가', false), add('폴더 추가', true)), this.list),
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

  /**
   * `own` 이면 이 창에서 보던 문서부터 담는다. 그 문서를 연 암호를 다시 묻지 않는다.
   * `lent` 는 묶음 화면이 이미 담아 둔 파일이다. 닫을 때 그대로 돌려준다.
   */
  async show(tool: PdfTool, { own = false, password = '', task, lent }: { own?: boolean; password?: string; task?: Task; lent?: ImageFile[] }): Promise<void> {
    this.lent = lent;
    this.host.hidden = false;
    this.turn++;
    this.entries = [];
    this.pages = [];
    this.past = [];
    this.output = this.rangeText = '';
    this.size = '1';
    this.by = 'ranges';
    this.paper = startPaper();
    this.picture = startPicture();
    this.decor = startDecor();
    this.steps.clear();
    this.adding = Promise.resolve();
    this.loading = 0;
    this.list.replaceChildren();
    this.result.replaceChildren();
    if (task) this.use(task);
    this.choose(tool);
    this.add(lent ?? (await openBench('pdf', own)), password);
  }

  /** 저장해 둔 작업의 단계와 값을 불러온다. */
  private use(task: Task): void {
    this.decor = restore(startDecor(), task.options);
    this.steps = new Set(task.steps);
  }

  async close(): Promise<void> {
    this.turn++;
    this.opening.abort();
    this.opening = new AbortController();
    clearTimeout(this.timer);
    this.stop();
    this.files.show([]);
    this.sheets.show([]);
    for (const entry of this.entries) {
      release(entry);
      if (this.lent) this.forget(entry);
    }
    this.editor.stop();
    this.entries = [];
    this.pages = [];
    this.past = [];
    this.host.hidden = true;
    this.onClose?.();
    if (!this.lent) await closeBench();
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
      const entry: Entry = { file, note, password, what: '', row: element('li') };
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
      const data = await readFile(entry);
      const kind = detectImage(new Uint8Array(data));
      if (kind) await this.readPhoto(entry, data, kind);
      else entry.doc = await this.readPdf(entry, await this.asPdf(entry, data));
      if (turn !== this.turn || !this.entries.includes(entry)) return release(entry);
      if (entry.made && entry.doc!.numPages !== entry.made.pages) throw new DocumentError(`PDF로 바꾸지 못함: ${entry.made.pages}쪽인 문서가 ${entry.doc!.numPages}쪽이 됨`, '');
      const count = (entry.count = entry.doc?.numPages ?? entry.photo!.pages.length);
      const many = count > 1 ? ` ${count}쪽` : '';
      const warnings = (entry.warnings ?? []).map((text) => ` · ${text}`).join('');
      const moving = kind && isMoving(new Uint8Array(data), kind) ? ' · 첫 장면만' : '';
      entry.note.textContent = entry.what = kind ? `사진${many}${moving}` : `${count}쪽${entry.password ? ' · 암호' : ''}${warnings}`;
      const added = Array.from({ length: count }, (_, index): Page => ({ entry, index, turns: 0 }));
      this.pages = [...this.pages, ...added];
      this.past = [];
    } catch (error) {
      if (turn !== this.turn) return;
      if (!(error instanceof DocumentError)) console.error(error);
      entry.note.textContent = error instanceof DocumentError ? error.title : '손상된 파일이라 열 수 없음';
      entry.note.className = 'recent-place failed';
    }
  }

  /** 화면에는 작은 그림만 들고 있는다. 저장할 때 원본을 다시 읽는다. */
  private async readPhoto(entry: Entry, data: ArrayBuffer, kind: ImageKind): Promise<void> {
    const blob = new Blob([data]);
    const pages: Small[] = [];
    entry.photo = { kind, pages };
    for (let page = 0, count = 1; page < count; page++) {
      const made = await this.editor.run(blob, kind, { resize: { by: 'box', width: 400, height: 400, keep: true } }, { kind: 'jpg', quality: 0.85 }, page);
      if ('problem' in made) throw new DocumentError(made.problem, '');
      count = made.pages;
      pages.push({ size: made.natural, image: await createImageBitmap(made.blob) });
    }
  }

  private async asPdf(entry: Entry, data: ArrayBuffer): Promise<ArrayBuffer> {
    if (detectFormat(new Uint8Array(data)) === 'pdf') return data;
    entry.note.textContent = 'PDF로 바꾸는 중…';
    const { data: made, headings, pages, notes } = await convert(data, this.opening.signal, (text) => (entry.note.textContent = text));
    entry.made = { data: new Blob([made]), headings, pages };
    entry.warnings = notes;
    return made;
  }

  private async readPdf(entry: Entry, data: ArrayBuffer): Promise<PDFDocumentProxy> {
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
    release(entry);
    this.forget(entry);
  }

  /** 파일 순서를 바꾸면 쪽도 파일끼리 다시 모인다. */
  private forget({ file }: Entry): void {
    if (!this.lent?.includes(file)) void removeImage(file.id).catch(console.error);
  }

  private reorderFiles(opened: Entry[]): void {
    this.keep();
    this.entries = [...opened, ...this.entries.filter(({ count }) => !count)];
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
    if (this.merging) this.reorderFiles(shift(this.files.items, this.files.chosen));
    else this.change(shift(this.pages, this.sheets.chosen));
  }

  private choose(tool: PdfTool): void {
    this.tool = tool;
    this.tabs.replaceChildren(
      ...PDF_TOOLS.map((each) => {
        const tab = button(each.name, () => (this.result.replaceChildren(), this.resetNotes(), this.choose(each.tool)), {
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

  /** 파일째로 늘어놓는 도구인가. 나머지는 쪽마다 늘어놓는다. */
  private get merging(): boolean {
    return this.tool === 'merge' || this.tool === 'album';
  }

  private draw(): void {
    const opened = this.entries.filter(({ count }) => count);
    const { merging } = this;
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
      const from = several ? page.entry.count === 1 ? page.entry.file.name : `${page.entry.file.name} ${page.index + 1}쪽` : page.index === i ? '' : `원래 ${page.index + 1}쪽`;
      label.replaceChildren(element('b', {}, String(i + 1)), element('small', { title: from }, from));
      const card = this.sheets.card(page)!;
      card.classList.toggle('unused', this.tool === 'document' ? !page.entry.made : !!page.entry.photo && (this.each || this.tool === 'image'));
      this.showThumb(card, this.thumbs, page, this.each ? this.lookOf(page, this.pages.filter(({ entry }) => entry === page.entry)) : undefined);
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
    const all = entry.count!;
    card.querySelector('.card-label')!.replaceChildren(
      element('b', {}, entry.file.name),
      element('small', {}, entry.photo && all === 1 ? '사진' : own.length === all ? `${all}쪽` : `${all}쪽 중 ${own.length}쪽`),
    );
    this.showThumb(card, this.fileThumbs, own[0]);
  }

  /** 보여 주던 것과 같으면 다시 그리지 않는다. */
  private showThumb(card: HTMLElement, thumbs: Thumbs, page: Page | undefined, look?: Look): void {
    const paper = { ...this.paper };
    const own = page ? [page.index, page.turns, ...(page.entry.photo ? Object.values(paper) : [])].join('/') : '';
    const key = look ? `${own} ${look.key}` : own;
    if (card.dataset.shown === key) return;
    const host = thumbOf(card);
    // 꾸미는 값만 바뀌었으면 새로 그릴 때까지 보여 주던 것을 둔다.
    if (card.dataset.page !== own) host.replaceChildren();
    card.dataset.shown = key;
    card.dataset.page = own;
    if (!page) return thumbs.forget(host);
    const { entry, index, turns } = page;
    thumbs.show(host, () => (entry.photo ? drawPhoto(entry.photo.pages[index], paper, turns) : drawPage(entry.doc!, index, turns, look && ((pen, size) => decorate(pen, size, look)))));
  }

  /** 지금 도구가 쪽에 하는 일. 하는 차례대로 */
  private get decors(): Decor[] {
    if (this.tool === 'steps') return DECORS.filter((decor) => this.steps.has(decor));
    return DECORS.filter((decor) => decor === this.tool);
  }

  /** 파일마다 새 파일을 하나씩 만드는 도구인가 */
  private get each(): boolean {
    return this.tool === 'document' || this.tool === 'steps' || DECORS.some((decor) => decor === this.tool);
  }

  private decorTrouble(): string {
    if (this.tool === 'steps' && !this.steps.size) return '할 단계를 고르세요.';
    return this.decors.map((decor) => decorProblem(decor, this.decor)).find(Boolean) ?? '';
  }

  /** 작은 그림마다 다시 만들지 않는다. */
  private markMade(): Promise<MarkImage> {
    const { mark } = this.decor;
    const key = JSON.stringify(mark);
    if (this.stamp?.key !== key || this.stamp.image !== mark.image) this.stamp = { key, image: mark.image, made: markImage(mark) };
    return this.stamp.made;
  }

  private trimOf(page: Page): Promise<Rect> {
    const key = JSON.stringify(this.decor.trim);
    let known = this.trims.get(page);
    if (known?.key !== key) this.trims.set(page, (known = { key, made: trimFor(page.entry.doc!, page.index, page.turns, this.decor.trim) }));
    return known.made;
  }

  /** 작은 그림에 미리 보여 줄 것. own 은 그 파일의 쪽들이다. */
  private lookOf(page: Page, own: Page[]): Look | undefined {
    const does = this.decors.filter((decor) => decor !== 'compress' && !decorProblem(decor, this.decor));
    if (!does.length || !page.entry.doc) return undefined;
    const { trim, mark, number } = this.decor;
    const text = does.includes('number') ? numbersFor(number, own.length)[own.indexOf(page)] : '';
    return {
      key: JSON.stringify([does, does.includes('trim') && trim, does.includes('mark') && [mark, mark.image?.size], text, number.place, number.size]),
      trim: does.includes('trim') ? () => this.trimOf(page) : undefined,
      mark: does.includes('mark') ? this.markMade() : undefined,
      number: text ? { text, place: number.place, size: number.size } : undefined,
    };
  }

  /** 새 PDF 에 할 일. own 은 그 파일의 모든 쪽, chosen 은 그 가운데 만들 쪽이다. */
  private async finishOf(chosen: Page[], own: Page[], signal: AbortSignal): Promise<Finish> {
    const does = new Set(this.decors);
    const { number, compress } = this.decor;
    const finish: Finish = {};
    if (does.has('compress')) finish.compress = compress.level;
    if (does.has('trim')) {
      finish.trims = [];
      for (const page of chosen) {
        signal.throwIfAborted();
        finish.trims.push(await this.trimOf(page));
      }
    }
    if (does.has('mark')) finish.stamp = await stampOf(await this.markMade());
    if (does.has('number')) {
      const texts = numbersFor(number, own.length);
      finish.numbers = { texts: chosen.map((page) => texts[own.indexOf(page)]), place: number.place, size: number.size };
    }
    return finish;
  }

  /** 그림으로 저장할 쪽. 사진은 이미 그림이므로 뺀다. */
  private get pictured(): number[] {
    const { chosen } = this.sheets;
    return [...this.pages.keys()].filter((i) => this.pages[i].entry.doc && (!this.picture.chosen || chosen.has(this.pages[i])));
  }

  private groups(): Group[] | string {
    const total = this.pages.length;
    if (this.tool === 'image') {
      const at = this.pictured;
      return at.length ? at.map((i) => ({ at: [i], range: [this.pages[i].index + 1, this.pages[i].index + 1] })) : this.picture.chosen ? '저장할 쪽을 눌러 고르세요.' : 'PDF를 추가하세요. 사진은 [사진 도구]에서 바꿀 수 있습니다.';
    }
    if (this.each) {
      const trouble = this.decorTrouble();
      if (trouble) return trouble;
      const changing = this.tool === 'document';
      const made = this.entries.filter(({ doc, made }) => (changing ? made : doc)).map((entry) => ({ at: [...this.pages.keys()].filter((i) => this.pages[i].entry === entry) }));
      const kept = made.filter(({ at }) => at.length);
      if (kept.length) return kept;
      return changing ? 'PDF로 바꿀 한글, Word, PPT 문서를 추가하세요.' : 'PDF를 추가하세요. 사진은 [사진 도구]에서 고칠 수 있습니다.';
    }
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
    if (this.loading) return '파일을 여는 중입니다.';
    if (!this.pages.length) return this.entries.some(({ count }) => count) ? '남은 쪽이 없습니다.' : '';
    const used = new Set(this.pages.map(({ entry }) => entry)).size;
    if (this.tool === 'merge' && used < 2) return '합칠 파일을 두 개 이상 추가하세요.';
    if (this.tool === 'album' && !this.pages.some(({ entry }) => entry.photo)) return 'PDF로 만들 사진을 추가하세요.';
    if (this.tool === 'arrange' && used < 2) {
      const [{ entry }] = this.pages;
      if (entry.doc && !entry.made && this.pages.length === entry.count && this.pages.every(({ index, turns }, i) => index === i && !turns)) return '쪽을 옮기거나 돌리거나 지워 보세요.';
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
    else if (this.tool === 'image') this.save.textContent = `그림 ${groups.length}장 저장`;
    else if (this.tool === 'split' || this.each) this.save.textContent = groups.length > 1 ? `파일 ${groups.length}개로 저장` : '저장';
    else this.save.textContent = '한 PDF로 저장';
    this.save.disabled = !this.job && !groups.length;
    const pages = this.tool === 'split' || this.tool === 'image' || this.each ? groups.reduce((sum, { at }) => sum + at.length, 0) : this.pages.length;
    const folder = groups.length > MANY && !this.each ? ' 새 폴더에' : '';
    this.caption.textContent = problem || (groups.length ? `${pages}쪽${groups.length > 1 ? `을${folder} 파일 ${groups.length}개로` : ''} 저장합니다.` : '');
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
    const losses = new Set<Loss>();
    const names: string[] = [];
    let failure = '';
    let folder = '';
    // 나눌 때의 쪽 번호는 화면의 순서로 세므로, 이름은 맨 앞에 놓인 파일 것 하나만 쓴다. 그림은 제 파일의 이름과 쪽 번호를 쓴다.
    const { id } = pages[groups[0].at[0]].entry.file;
    const make = this.tool === 'image' ? this.picturing(signal) : this.assembling(signal, losses);
    let skipped = 0;
    try {
      if (this.each) skipped = await this.saveEach(groups, signal, losses, names);
      else if (groups.length > MANY) folder = await startBatch(id, this.tool);
      for (const [n, { at, range }] of this.each ? [] : groups.entries()) {
        signal.throwIfAborted(); // 닫고 다시 연 화면에 글을 남기지 않는다
        this.result.textContent = groups.length > 1 ? `${groups.length}개 중 ${n + 1}번째를 만드는 중…` : '새 파일을 만드는 중…';
        const { data, kind, tool } = await make(at.map((i) => pages[i]));
        signal.throwIfAborted();
        names.push(
          await saveImage(this.tool === 'image' ? pages[at[0]].entry.file.id : id, tool, kind, data, range && { from: String(range[0]), to: String(range[1]) }).catch((error) => {
            console.error(error);
            throw new Error('이 폴더에 저장할 수 없습니다');
          }),
        );
      }
    } catch (error) {
      if (!signal.aborted) failure = (error as Error).message;
    }
    make.end();
    if (folder) await endBatch().catch(console.error);
    // 그사이 도구를 닫았다.
    if (this.job !== job) return;
    const stopped = signal.aborted;
    this.stop();
    this.choose(this.tool);
    const parts = [names.length > 1 ? `${folder ? `새 폴더 ${folder}에 ` : ''}파일 ${names.length}개를 저장했습니다.` : names.length ? `${names[0]}로 저장했습니다.` : '저장하지 않았습니다.'];
    if (skipped) parts.push(`${skipped}개는 저장하지 않았습니다. 까닭은 목록에 적었습니다.`);
    if (failure) parts.push(`${failure}.`);
    if (stopped && names.length) parts.push('나머지는 그만두었습니다.');
    for (const loss of losses) parts.push(LOST[loss]);
    this.result.replaceChildren(parts.join(' '));
    this.result.classList.toggle('failed', !!failure);
    if (names.length) this.result.append(' ', button('폴더에서 보기', () => void showSaved().catch(console.error)));
  }

  /** 앞서 저장한 결과를 목록에서 지운다. */
  private resetNotes(): void {
    for (const { note, what, count } of this.entries) if (count) [note.textContent, note.className] = [what, 'recent-place'];
  }

  /** 파일마다 따로 만든다. 하나가 실패해도 나머지는 이어서 하고, 까닭은 목록에 적는다. */
  private async saveEach(groups: Group[], signal: AbortSignal, losses: Set<Loss>, names: string[]): Promise<number> {
    let skipped = 0;
    this.resetNotes();
    for (const [n, { at }] of groups.entries()) {
      signal.throwIfAborted();
      this.result.textContent = groups.length > 1 ? `${groups.length}개 중 ${n + 1}번째를 만드는 중…` : '새 파일을 만드는 중…';
      const own = at.map((i) => this.pages[i]);
      const [{ entry }] = own;
      const make = this.assembling(signal, losses);
      try {
        const { data } = await make(own, await this.finishOf(own, own, signal));
        signal.throwIfAborted();
        // 거의 줄지 않은 새 파일은 남길 까닭이 없다.
        if (this.tool === 'compress' && data.byteLength > entry.file.size * 0.97) throw new DocumentError('이미 충분히 작아 저장하지 않음', '');
        const name = await saveImage(entry.file.id, this.tool, 'pdf', data).catch((error) => {
          console.error(error);
          throw new DocumentError('이 폴더에 저장할 수 없음', '');
        });
        names.push(name);
        entry.note.textContent = `${bytes(entry.file.size)} → ${bytes(data.byteLength)}`;
        entry.note.classList.add('done');
      } catch (error) {
        if (signal.aborted) throw error;
        if (!(error instanceof DocumentError)) console.error(error);
        entry.note.textContent = error instanceof DocumentError ? error.title : (error as Error).message;
        entry.note.classList.add('failed');
        skipped++;
      } finally {
        make.end();
      }
    }
    return skipped;
  }

  /** 고른 쪽 하나만 실제로 만들어 처리 전과 나란히 견준다. */
  private preview(): void {
    const page = this.picked.find(({ entry }) => entry.doc) ?? this.pages.find(({ entry }) => entry.doc);
    if (!page || this.decorTrouble()) return;
    const { entry, index, turns } = page;
    const own = this.pages.filter((each) => each.entry === entry);
    void compare(`${entry.file.name} ${index + 1}쪽`, entry.doc!, index, turns, async (signal) => {
      const make = this.assembling(signal, new Set());
      try {
        return (await make([page], await this.finishOf([page], own, signal))).data;
      } finally {
        make.end();
      }
    });
  }

  /** 고른 쪽을 새 PDF 하나로 모은다. 원본은 처음 쓸 때 한 번만 읽는다. */
  private assembling(signal: AbortSignal, losses: Set<Loss>): Maker {
    const builder = new Builder(signal);
    const opened = new Map<Entry, number>();
    const paper = { ...this.paper };
    const make = async (chosen: Page[], finish?: Finish) => {
      for (const { entry } of chosen) {
        if (opened.has(entry)) continue;
        const { file, password, count, photo } = entry;
        const read = await readImage(file.id, true).catch((error) => {
          throw new Error(`${file.name}: ${error === CHANGED ? '목록에 담은 뒤 내용이 바뀌었습니다. 파일을 빼고 다시 추가해 확인해 주세요' : '파일이 옮겨졌거나 읽을 수 없습니다'}`);
        });
        signal.throwIfAborted();
        const { made } = entry;
        const data = photo ? await this.photoPages(entry, read, signal) : made ? await made.data.arrayBuffer() : read;
        await builder.open({ id: opened.size, name: file.name, password, pages: count!, data, paper, headings: made?.headings });
        opened.set(entry, opened.size);
      }
      const made = await builder.make(chosen.map(({ entry, index, turns }) => ({ source: opened.get(entry)!, index, turns })), finish);
      for (const loss of made.losses) losses.add(loss);
      const several = new Set(chosen.map(({ entry }) => entry)).size > 1;
      const tool = this.tool === 'split' ? 'pick' : chosen.every(({ entry }) => entry.photo) ? (several ? 'album' : 'convert') : several ? 'merge' : 'arrange';
      return { data: made.data, kind: 'pdf', tool };
    };
    return Object.assign(make, { end: () => builder.close() });
  }

  /** PDF 에 넣을 수 있는 그림으로 바꾼다. JPG 와 PNG 는 손대지 않는다. */
  private async photoPages({ file, photo, count }: Entry, data: ArrayBuffer, signal: AbortSignal): Promise<PhotoPage[]> {
    const { kind } = photo!;
    const [{ size }] = photo!.pages;
    if (kind === 'jpg' || kind === 'png') return [{ data, kind, size }];
    const pages: PhotoPage[] = [];
    const as = kind === 'webp' || kind === 'avif' ? 'jpg' : 'png';
    // 그림을 선으로 적은 SVG 는 크게 그려 두어야 인쇄해도 뭉개지지 않는다.
    const edit = kind === 'svg' ? { resize: { by: 'percent', percent: Math.max(100, Math.min(400, 600000 / Math.max(size.width, size.height))) } as const } : {};
    for (let page = 0; page < count!; page++) {
      const made = await this.editor.run(new Blob([data]), kind, edit, { kind: as, quality: 0.95 }, page);
      signal.throwIfAborted();
      if ('problem' in made) throw new Error(`${file.name}: ${made.problem}`);
      pages.push({ data: await made.blob.arrayBuffer(), kind: as, size: made.natural });
    }
    return pages;
  }

  private picturing(signal: AbortSignal): Maker {
    const { kind, dpi } = this.picture;
    const make = async ([{ entry, index, turns }]: Page[]) => ({ data: await pictureOf(entry.doc!, index, turns, kind, dpi, signal), kind, tool: 'image' });
    return Object.assign(make, { end: () => undefined });
  }

  private drawPanel(): void {
    // 숫자를 적는 동안 다시 그리면 커서가 사라진다.
    if (this.panel.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement) return;
    const redraw = () => (this.result.replaceChildren(), this.draw());
    const { name, what } = PDF_TOOLS.find(({ tool }) => tool === this.tool)!;
    const row = (...inside: Node[]) => element('div', { className: 'tool-pills' }, ...inside);
    const act = (label: string, run: () => void, enabled = true) => button(label, run, { disabled: !enabled });
    const undo = act('되돌리기', () => this.undo(), this.past.length > 0);
    undo.title = 'Ctrl+Z';
    const pills = <T>(name: string, items: [string, T][], now: T, set: (value: T) => void) => pillRow(name, items, now, (value) => (set(value), redraw()));
    const { picked, paper, picture } = this;
    const parts: Node[] = [];
    switch (this.tool) {
      case 'merge':
      case 'album': {
        const some = this.files.chosen.size > 0;
        parts.push(
          note(this.tool === 'merge' ? '파일을 끌어 순서를 바꾸세요. 사진도 함께 묶을 수 있습니다. 쪽마다 고르려면 위의 [쪽 정리]를 누르세요.' : '사진을 끌어 순서를 바꾸세요. PDF도 함께 묶을 수 있습니다.'),
          row(act('앞으로', () => this.step(-1), some), act('뒤로', () => this.step(1), some), undo),
          note(some ? '' : '파일을 누르고 [앞으로], [뒤로]로 옮길 수도 있습니다.'),
        );
        if (this.tool === 'merge' && !this.entries.some(({ photo }) => photo)) break;
        parts.push(
          heading('사진을 올릴 용지'),
          pills<Paper['size']>('용지', [['A4', 'a4'], ['사진 크기대로', 'photo']], paper.size, (value) => (paper.size = value)),
          ...(paper.size === 'a4' ? [pills<Paper['way']>('방향', [['사진에 맞게', 'auto'], ['세로', 'tall'], ['가로', 'wide']], paper.way, (value) => (paper.way = value))] : []),
          heading('여백'),
          pills('여백', [['없음', 0], ['보통', 10], ['넓게', 20]], paper.margin, (value) => (paper.margin = value)),
        );
        break;
      }
      case 'document':
        parts.push(
          note('문서마다 PDF를 하나씩 만듭니다. 화면에 보이는 모양대로 바꾸고, 글은 그대로 찾고 복사할 수 있습니다. 목차는 책갈피가 됩니다.'),
          note('Word와 PPT는 원래 프로그램과 쪽 나눔이나 글꼴이 다를 수 있습니다. 중요한 문서는 쪽을 넘겨 보고 저장하세요.'),
          note('여러 문서를 한 PDF로 묶으려면 위의 [합치기]를 누르세요.'),
        );
        break;
      case 'arrange': {
        const some = picked.length > 0;
        parts.push(
          note('쪽을 끌어 옮기세요. 여러 쪽을 눌러 고르면 함께 움직입니다. Shift를 누르고 누르면 그 사이가 모두 골라집니다.'),
          heading(some ? `고른 쪽 ${picked.length}개` : '고른 쪽 없음'),
          row(act('왼쪽으로 돌리기', () => this.rotate(picked, 3), some), act('오른쪽으로 돌리기', () => this.rotate(picked, 1), some)),
          row(act('앞으로', () => this.step(-1), some), act('뒤로', () => this.step(1), some), act('지우기', () => this.erase(picked), some)),
          row(act('모두 고르기', () => this.sheets.choose(this.pages), this.pages.length > 0), act('고른 것 풀기', () => this.sheets.choose([]), some), undo),
        );
        break;
      }
      case 'image':
        parts.push(
          heading('형식'),
          pills<Picture>('형식', [['JPG', 'jpg'], ['PNG', 'png']], picture.kind, (value) => (picture.kind = value)),
          note(picture.kind === 'jpg' ? '용량이 작고 어디서나 열립니다.' : '글씨가 또렷하지만 용량이 큽니다.'),
          heading('선명도'),
          pills('선명도', [['화면용', 96], ['보통', 150], ['인쇄용', 300]], picture.dpi, (value) => (picture.dpi = value)),
          heading('저장할 쪽'),
          pills('저장할 쪽', [['모든 쪽', false], ['고른 쪽만', true]], picture.chosen, (value) => (picture.chosen = value)),
        );
        break;
      case 'steps':
        parts.push(
          ...stepsPanel({
            kind: 'pdf',
            steps: DECORS.map((key) => {
              const problem = decorProblem(key, this.decor);
              return { key, name: PDF_TOOLS.find(({ tool }) => tool === key)!.name, problem, what: problem ? '' : decorSummary(key, this.decor) };
            }),
            chosen: this.steps,
            options: this.decor,
            changed: redraw,
            edit: (key) => (this.resetNotes(), this.choose(key as Decor)),
            use: (task) => (this.use(task), redraw()),
          }),
        );
        break;
      case 'compress':
      case 'number':
      case 'mark':
      case 'trim': {
        const later = () => {
          this.result.replaceChildren();
          clearTimeout(this.timer);
          this.timer = window.setTimeout(() => this.draw(), 150);
        };
        parts.push(...decorPanel(this.tool, this.decor, later, redraw));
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
    if (this.each && this.tool !== 'document') parts.push(heading('처리 전후 비교'), row(act('한 쪽 크게 보기', () => this.preview(), this.pages.some(({ entry }) => entry.doc))), note('쪽을 눌러 고르면 그 쪽을 보여 줍니다.'));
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
    return this.merging ? this.files : this.sheets;
  }

  private selectAll(): void {
    if (this.merging) this.files.choose(this.files.items);
    else this.sheets.choose(this.pages);
  }
}

const thumbOf = (card: HTMLElement) => card.querySelector<HTMLElement>('.card-thumb')!;

type Maker = ((chosen: Page[], finish?: Finish) => Promise<{ data: ArrayBuffer; kind: string; tool: string }>) & { end: () => void };

const readFile = ({ file }: Entry): Promise<ArrayBuffer> =>
  readImage(file.id).catch((error) => {
    console.error(error);
    throw new DocumentError('파일을 읽을 수 없음', '');
  });

function release({ doc, photo }: Entry): void {
  void doc?.loadingTask.destroy();
  for (const { image } of photo?.pages ?? []) image.close();
}
