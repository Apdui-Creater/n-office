import type { PDFDocumentProxy } from 'pdfjs-dist';
import { detectFormat, detectImage, isMoving, type Format, type ImageKind } from '../detect.ts';
import { ask, askSecret, dialogOpen } from '../dialog.ts';
import { button, element } from '../dom.ts';
import { DocumentError } from '../errors.ts';
import { drawIcons } from '../icons.ts';
import { check, heading, imagePick, labelled, note, pills as pillRow, slider } from '../fields.ts';
import { bytes, type Rect, type Size } from '../images/edit.ts';
import { Editor } from '../images/worker.ts';
import {
  chooseOutput,
  closeBench,
  endBatch,
  MANY,
  markUnsaved,
  onImagesAdded,
  openBench,
  pickImages,
  removeImage,
  saveImage,
  showSaved,
  startBatch,
  type ImageFile,
} from '../platform.ts';
import type { Heading } from '../outline.ts';
import { restore, stepsPanel, type Task } from '../tasks.ts';
import type { Answers } from './answers.ts';
import type { Loss } from './assemble.ts';
import { Builder } from './builder.ts';
import { convert } from './convert.ts';
import { compare } from './compare.ts';
import { DECORS, decorPanel, decorProblem, decorSummary, markImage, numbersFor, stampOf, startDecor, trimFor, type Decor, type MarkImage } from './decor.ts';
import { Easel, type Sheet } from './easel.ts';
import type { Finish } from './finish.ts';
import { Grid } from './grid.ts';
import { canvasOf, encoded, pictureOf, type Picture } from './export.ts';
import { every, ranges, type Group } from './order.ts';
import { Original } from './original.ts';
import { countMissed, missedNote, poorNote } from '../ocr/scan.ts';
import { turned, type Mark, type MarkKind, type Placed } from './marks.ts';
import { KINDS, type PrivateKind } from './private.ts';
import { hitsIn, isCovered, linesIn, readLeaf, type Hit, type Leaf } from './seek.ts';
import { stampImage } from './stamp.ts';
import type { Paper } from './paper.ts';
import type { PhotoPage } from './photos.ts';
import { formPages } from './sheet.ts';
import { decorate, drawPage, drawPhoto, Thumbs, type Look } from './thumbs.ts';
import { LIGHTS } from '../lights.ts';
import type { Stroke } from '../marker.ts';
import { turnOf, type Turns } from '../turned.ts';

export type PdfTool = 'merge' | 'arrange' | 'split' | 'document' | 'word' | 'album' | 'image' | Decor | 'steps' | 'write' | 'form' | 'hide' | 'secret' | 'scan';

export const PDF_TOOLS: { tool: PdfTool; name: string; what: string }[] = [
  { tool: 'merge', name: '합치기', what: '여러 PDF를 하나로 만듭니다' },
  { tool: 'arrange', name: '페이지 정리', what: '페이지를 옮기고, 돌리고, 지웁니다' },
  { tool: 'split', name: '나누기', what: '여러 파일로 나눕니다' },
  { tool: 'document', name: '문서를 PDF로', what: '한글, Word, PPT, 엑셀을 PDF로 바꿉니다' },
  { tool: 'word', name: 'Word·PPT로', what: 'PDF와 한글을 Word, PPT, Markdown 파일로 바꿉니다' },
  { tool: 'album', name: '사진을 PDF로', what: '사진 여러 장을 한 PDF로 묶습니다' },
  { tool: 'image', name: '그림으로 저장', what: '페이지마다 JPG나 PNG로 저장합니다' },
  { tool: 'scan', name: '글자 인식', what: '스캔한 PDF에서 글을 찾고 복사할 수 있게 합니다' },
  { tool: 'compress', name: '압축', what: '문서 안의 사진을 줄여 용량을 낮춥니다' },
  { tool: 'number', name: '페이지 번호', what: '페이지마다 번호를 적습니다' },
  { tool: 'mark', name: '워터마크', what: '모든 페이지에 글이나 그림을 넣습니다' },
  { tool: 'trim', name: '여백 자르기', what: '페이지 둘레의 여백을 잘라 냅니다' },
  { tool: 'write', name: '표시', what: '형광펜, 글, 메모, 도장을 얹습니다' },
  { tool: 'form', name: '양식 채우기', what: '입력 칸이 있는 PDF를 채웁니다' },
  { tool: 'hide', name: '가리기', what: '보이면 안 되는 곳을 지우고 검게 칠합니다' },
  { tool: 'secret', name: '암호', what: '여는 암호를 걸거나 풉니다' },
  { tool: 'steps', name: '여러 단계', what: '여러 가지를 한 번에 하고, 자주 쓰는 작업으로 저장합니다' },
];

const LOST: Record<Loss, string> = {
  signature: '전자서명은 새 파일에서 효력이 없어 뺐습니다.',
  attachment: '첨부 파일은 옮기지 않았습니다.',
};

/** 목록에 담은 문서나 사진. 열지 못하면 count 가 없고 note 에 까닭이 적힌다. */
interface Entry {
  file: ImageFile;
  original: Original;
  row: HTMLElement;
  note: HTMLElement;
  /** 목록에 적는 페이지 수. 저장하고 나면 뒤에 결과가 붙는다. */
  what: string;
  password: string;
  /** 바꾸면서 원본과 달라졌을 수 있는 데 */
  warnings?: string[];
  /** 페이지 수 */
  count?: number;
  doc?: PDFDocumentProxy;
  /** 양식 칸이 있는 페이지와 적은 값 */
  forms: Set<number>;
  answers: Answers;
  /** 한글, Word, PPT 를 바꾼 PDF. doc 은 이것을 연 것이다. */
  made?: { data: Blob; format: Format; headings: Heading[]; pages: number };
  /** 원래 크기와 화면에 보여 줄 작은 그림. 여러 페이지인 TIFF 는 여러 장이다. */
  photo?: { kind: ImageKind; pages: Small[] };
}

/** 화면의 페이지 하나. 돌리면 새로 만든다. 되돌리기는 예전 것을 다시 보여 주면 된다. */
interface Page {
  readonly entry: Entry;
  /** 0부터 */
  readonly index: number;
  readonly turns: number;
}

/** 문서를 보면서 돌린 것과 칠한 것 */
export interface Seen {
  turns: Turns;
  strokes?: Stroke[];
  /** 문서가 바뀌어 자리를 찾지 못해 넣지 못한 표시의 수 */
  lost?: number;
}

type Small = { size: Size; image: ImageBitmap };
type State = { entries: Entry[]; pages: Page[]; marks: readonly Mark[] };
type SplitBy = 'ranges' | 'every' | 'chosen';

const startPicture = () => ({ kind: 'jpg' as Picture, dpi: 150, chosen: false });
type OfficeKind = 'docx' | 'pptx' | 'md';
const startOffice = () => ({ kind: 'docx' as OfficeKind, dpi: 150, scans: true });
const startSecret = () => ({ by: 'lock' as 'lock' | 'unlock', word: '', again: '', seen: false });
/** 가린 페이지를 그림으로 바꿀 때의 선명도 */
const COVER_DPI = 200;
const startPaper = (): Paper => ({ size: 'a4', way: 'auto', margin: 10 });

/** PDF 도구 화면. 모든 도구가 같은 파일과 페이지를 함께 쓴다. */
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
  /** Word 나 PPT 로 바꿀 때 고른 것 */
  private office = startOffice();
  private secret = startSecret();
  private easel = new Easel();
  /** 표시에서 마지막으로 고른 것 */
  private writing: MarkKind = 'light';
  /** 할 것이 있을 때만 켜는 단추. 글을 적다가 옆 단추를 누를 수 있어, 표시가 바뀔 때마다 칸 전체를 새로 그리지는 않는다. */
  private undoing = button('되돌리기', () => this.undo(), { title: 'Ctrl+Z' });
  private wiping = button('적은 것 모두 지우기', () => this.wipe());
  private zoom = 1;
  /** 민감정보를 찾느라 읽은 페이지. 다시 찾을 때 또 읽지 않는다. */
  private leaves = new Map<string, Leaf[]>();
  private hits: Hit[] = [];
  /** 목록에서 뺀 것과, 처음부터 빼 둔 것 가운데 고른 것 */
  private flipped = new Set<string>();
  /** 주민등록번호는 앞의 생년월일을 남기고 뒷자리만 가릴 수도 있다. */
  private backOnly = false;
  private finds = element('div', { className: 'finds', role: 'group', ariaLabel: '찾은 민감정보' });
  private covering = button('', () => this.coverHits(), { className: 'primary tool-cover' });
  /** 저장하지 않은 표시나 적은 값이 있는 도구 */
  private unsaved = new Set<PdfTool>();
  private stampFile: Blob | undefined;
  private clearWhite = true;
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
  /** 보던 화면에서 넘어오지 못한 표시의 수 */
  private lost = 0;
  private loading = 0;
  private lent: ImageFile[] | undefined;
  onClose?: () => void;

  private tabs = element('div', { className: 'tool-tabs', role: 'tablist', ariaLabel: 'PDF 도구' });
  private list = element('ul', { className: 'tool-files' });
  private middle = element('section', { className: 'tool-middle', ariaLabel: '페이지' });
  private caption = element('p', { className: 'tool-caption', role: 'status' });
  private panel = element('div', { className: 'tool-options' });
  private folder = element('p', { className: 'side-note' });
  private notice = element('p', { className: 'side-note' });
  private save = button('', () => void this.saveAll(), { className: 'primary tool-save' });
  private result = element('p', { className: 'tool-result', role: 'status' });
  private empty = element('div', { className: 'tool-empty' }, element('p', {}, 'PDF, 한글, Word, PPT, 엑셀, 사진을 추가하거나 이 창에 끌어다 놓으세요. 폴더도 됩니다.'));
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

    this.easel.onMarks = (marks) => {
      this.past.push({ entries: this.entries, pages: this.pages, marks });
      this.keepUnsaved((unsaved) => unsaved.add(this.tool));
      this.result.replaceChildren();
      this.refresh();
    };
    this.easel.onAnswer = () => {
      this.keepUnsaved((unsaved) => unsaved.add(this.tool));
      this.result.replaceChildren();
      this.refresh();
    };
    onImagesAdded((files) => this.open && this.add(files));
    window.addEventListener('keydown', this.key);
    const back = button('돌아가기', () => void this.leave(), { className: 'tool-back' });
    back.dataset.icon = 'previous';
    const add = (label: string, folder: boolean, className = '') => button(label, () => void pickImages(folder).catch(console.error), { className });
    this.empty.append(add('파일 추가', false, 'primary'));
    this.middle.append(this.empty, this.files.box, this.sheets.box, this.easel.box, this.caption);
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
            this.covering,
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
   * `seen` 은 보면서 돌리거나 칠한 것이다. 보이던 대로 담고 바로 저장한다. 암호가 걸렸으면 암호가 빠진다는 안내를 보고 직접 저장하게 한다.
   * `lent` 는 묶음 화면이 이미 담아 둔 파일이다. 닫을 때 그대로 돌려준다.
   */
  async show(tool: PdfTool, { own = false, shown, password = '', task, lent, seen }: { own?: boolean; shown?: Blob; seen?: Seen; password?: string | ((file: ImageFile) => string); task?: Task; lent?: ImageFile[] }): Promise<void> {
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
    this.office = startOffice();
    this.decor = startDecor();
    this.secret = startSecret();
    this.keepUnsaved((unsaved) => unsaved.clear());
    this.zoom = 1;
    this.writing = 'light';
    this.easel.pen = { kind: 'light', color: '#ffe14d', size: 12, thick: 1 };
    this.steps.clear();
    this.adding = Promise.resolve();
    this.loading = 0;
    this.lost = seen?.lost ?? 0;
    this.list.replaceChildren();
    this.result.replaceChildren();
    if (task) this.use(task);
    this.choose(tool);
    const { turn } = this;
    this.add(lent ?? (await openBench('pdf', own)), password, seen, shown);
    if (!seen) return;
    await this.adding;
    if (turn === this.turn && !this.pages.some(({ entry }) => entry.password)) await this.saveAll();
  }

  /** 저장해 둔 작업의 단계와 값을 불러온다. */
  private use(task: Task): void {
    this.decor = restore(startDecor(), task.options);
    this.steps = new Set(task.steps);
  }

  private keepUnsaved(change: (unsaved: Set<PdfTool>) => void): void {
    const before = this.unsaved.size > 0;
    change(this.unsaved);
    const now = this.unsaved.size > 0;
    if (before !== now) void markUnsaved('pdf', now).catch(console.error);
  }

  /** 적은 것을 저장하지 않았으면 먼저 묻는다. 닫아도 되면 true */
  async settle(): Promise<boolean> {
    if (!this.open || !this.unsaved.size) return true;
    return (await ask('저장하지 않은 내용이 있습니다', '얹은 표시나 적은 값을 새 파일로 저장하지 않았습니다. 그대로 닫으면 사라집니다.', '계속 하기', '저장하지 않고 닫기')) === 1;
  }

  private async leave(): Promise<void> {
    if (await this.settle()) await this.close();
  }

  async close(): Promise<void> {
    this.turn++;
    this.opening.abort();
    this.opening = new AbortController();
    clearTimeout(this.timer);
    this.stop();
    this.files.show([]);
    this.sheets.show([]);
    this.easel.clear();
    this.leaves.clear();
    this.hits = [];
    this.flipped.clear();
    this.secret = startSecret();
    this.keepUnsaved((unsaved) => unsaved.clear());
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

  /** 일을 하는 동안 다른 것을 만지지 못하게 한다. */
  private hold(): AbortController {
    this.panel.inert = this.list.inert = true;
    this.files.locked = this.sheets.locked = this.easel.locked = this.easel.box.inert = true;
    this.result.replaceChildren();
    return (this.job = new AbortController());
  }

  private stop(): void {
    this.job?.abort();
    this.job = undefined;
    this.panel.inert = this.list.inert = false;
    this.files.locked = this.sheets.locked = this.easel.locked = this.easel.box.inert = false;
  }

  /** 하나씩 차례로 연다. 암호를 묻는 창이 겹치지 않는다. */
  private add(files: ImageFile[], password: string | ((file: ImageFile) => string) = '', seen?: Seen, spare?: Blob): void {
    const { turn } = this;
    for (const file of files) {
      const note = element('span', { className: 'recent-place' }, '여는 중…');
      const entry: Entry = { file, original: new Original(file, spare), note, password: typeof password === 'string' ? password : password(file), what: '', row: element('li'), forms: new Set(), answers: new Map() };
      const name = element('div', { className: 'tool-name', title: `${file.folder}\\${file.name}` }, element('b', {}, file.name), note);
      entry.row.append(name, button('×', () => this.remove(entry), { className: 'tool-remove', ariaLabel: `${file.name} 빼기`, title: '목록에서 빼기' }));
      this.entries.push(entry);
      this.list.append(entry.row);
      this.loading++;
      this.adding = this.adding.then(async () => {
        if (turn !== this.turn) return;
        if (this.entries.includes(entry)) await this.load(entry, turn, seen);
        if (turn !== this.turn) return;
        this.loading--;
        this.draw();
      });
    }
    this.past = [];
    this.draw();
  }

  private async load(entry: Entry, turn: number, seen?: Seen): Promise<void> {
    try {
      const data = await entry.original.read();
      if (entry.original.held) entry.warnings = ['원본을 읽지 못해 열어 둔 내용으로 작업'];
      const kind = detectImage(new Uint8Array(data));
      if (kind) await this.readPhoto(entry, data, kind);
      else entry.doc = await this.readPdf(entry, await this.asPdf(entry, data, !!seen));
      if (turn !== this.turn || !this.entries.includes(entry)) return release(entry);
      if (entry.made && entry.doc!.numPages !== entry.made.pages) throw new DocumentError(`PDF로 바꾸지 못함: ${entry.made.pages}페이지인 문서가 ${entry.doc!.numPages}페이지가 됨`, '');
      if (entry.doc && !entry.made) entry.forms = await formPages(entry.doc);
      const count = (entry.count = entry.doc?.numPages ?? entry.photo!.pages.length);
      const many = count > 1 ? ` ${count}페이지` : '';
      const warnings = (entry.warnings ?? []).map((text) => ` · ${text}`).join('');
      const moving = kind && isMoving(new Uint8Array(data), kind) ? ' · 첫 장면만' : '';
      entry.note.textContent = entry.what = kind ? `사진${many}${moving}` : `${count}페이지${entry.password ? ' · 암호' : ''}${warnings}`;
      const added = Array.from({ length: count }, (_, index): Page => ({ entry, index, turns: seen ? turnOf(seen.turns, index) : 0 }));
      this.pages = [...this.pages, ...added];
      if (seen?.strokes) this.easel.bring(seen.strokes.filter(({ page }) => page < count).map(({ page, rect, color, memo }) => ({ on: nameOf(entry, page), kind: 'light', turns: turnOf(seen.turns, page), rect, color, text: memo, size: 12 })));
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

  private async asPdf(entry: Entry, data: ArrayBuffer, changes: boolean): Promise<ArrayBuffer> {
    const format = detectFormat(new Uint8Array(data))!;
    if (format === 'pdf') return data;
    entry.note.textContent = 'PDF로 바꾸는 중…';
    const { data: made, headings, pages, notes } = await convert(data, this.opening.signal, (text) => (entry.note.textContent = text), {
      changes,
      askPassword: (retry) => this.askFor(entry, retry),
    });
    entry.made = { data: new Blob([made]), format, headings, pages };
    entry.warnings = [...(entry.warnings ?? []), ...notes];
    return made;
  }

  /** 처음에는 문서를 열 때 넣은 암호를 쓰고, 없거나 틀리면 묻는다. */
  private async askFor(entry: Entry, retry: boolean): Promise<string> {
    if (!retry && entry.password) return entry.password;
    const password = await askSecret(entry.file.name, retry ? '암호가 맞지 않습니다. 다시 입력해 주세요.' : '암호가 걸린 문서입니다. 암호를 입력해 주세요.');
    if (password === undefined) throw new DocumentError('암호를 넣지 않아 열지 않음', '');
    return (entry.password = password);
  }

  private async readPdf(entry: Entry, data: ArrayBuffer): Promise<PDFDocumentProxy> {
    const { loadPdf, isRestricted } = await import('../engines/pdf.ts');
    const task = loadPdf(data);
    let tried = false;
    let gaveUp: unknown;
    task.onPassword = async (answer: (password: string) => void) => {
      const retry = tried;
      tried = true;
      await this.askFor(entry, retry).then(answer, (error) => {
        gaveUp = error;
        void task.destroy();
      });
    };
    const doc = await task.promise.catch((error) => {
      throw gaveUp ?? error;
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
    this.easel.marks = this.easel.marks.filter(({ on }) => !on.startsWith(`${entry.file.id}/`));
    for (const on of this.leaves.keys()) if (on.startsWith(`${entry.file.id}/`)) this.leaves.delete(on);
    this.gather();
    this.past = [];
    if (this.lent?.includes(entry.file)) this.setAside(entry);
    else entry.row.remove();
    this.draw();
    release(entry);
    this.forget(entry);
  }

  /** 빌린 파일은 빌려준 화면에 그대로 있어 다시 추가할 수 없다. 빼도 줄을 남겨 두고 되돌릴 수 있게 한다. */
  private setAside({ file, row, password }: Entry): void {
    const back = button('다시 넣기', () => {
      if (this.job) return;
      row.remove();
      this.add([file], password);
    }, { className: 'link' });
    row.replaceChildren(element('div', { className: 'tool-name', title: `${file.folder}\\${file.name}` }, element('b', {}, file.name), element('span', { className: 'recent-place' }, '이번에는 뺐습니다. ', back)));
  }

  private forget({ file }: Entry): void {
    if (!this.lent?.includes(file)) void removeImage(file.id).catch(console.error);
  }

  /** 파일 순서를 바꾸면 페이지도 파일끼리 다시 모인다. */
  private reorderFiles(opened: Entry[]): void {
    this.keep();
    this.entries = [...opened, ...this.entries.filter(({ count }) => !count)];
    this.pages = this.entries.flatMap((entry) => this.pages.filter((page) => page.entry === entry));
    this.list.append(...this.entries.map(({ row }) => row));
    this.draw();
  }

  private keep(): void {
    this.past.push({ entries: this.entries, pages: this.pages, marks: this.easel.marks });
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
    this.easel.marks = last.marks;
    this.list.append(...this.entries.map(({ row }) => row));
    this.result.replaceChildren();
    this.draw();
  }

  /** 고른 페이지. 아무것도 고르지 않았으면 비어 있다. */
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
    this.easel.pen.kind = tool === 'form' ? 'fill' : tool === 'hide' ? 'cover' : this.writing;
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

  /** 파일째로 늘어놓는 도구인가. 나머지는 페이지마다 늘어놓는다. */
  private get merging(): boolean {
    return this.tool === 'merge' || this.tool === 'album';
  }

  private draw(): void {
    const opened = this.entries.filter(({ count }) => count);
    const { merging } = this;
    this.empty.hidden = this.entries.length > 0;
    this.files.box.hidden = !opened.length || !merging;
    this.sheets.box.hidden = !this.pages.length || merging || this.wide;
    this.easel.box.hidden = !this.wide || !this.pages.length;
    // 보이지 않는 판도 맞춰 두어야 뺀 파일의 그림이 남지 않는다.
    this.files.show(opened);
    this.sheets.show(this.pages);
    this.easel.show(this.wide ? this.laid : [], this.zoom);
    for (const entry of opened) this.labelFile(entry);
    const several = opened.length > 1;
    for (const [i, page] of this.pages.entries()) {
      const label = this.sheets.card(page)!.querySelector('.card-label')!;
      const from = several ? page.entry.count === 1 ? page.entry.file.name : `${page.entry.file.name} ${page.index + 1}페이지` : page.index === i ? '' : `원래 ${page.index + 1}페이지`;
      label.replaceChildren(element('b', {}, String(i + 1)), element('small', { title: from }, from));
      const card = this.sheets.card(page)!;
      card.classList.toggle('unused', this.tool === 'document' ? !page.entry.made : this.tool === 'word' ? !this.changes(page.entry) : !!page.entry.photo && (this.each || this.tool === 'image'));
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
      `${page.entry.file.name} ${page.index + 1}페이지`,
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

  /** 파일 카드는 그 파일에서 지금 맨 앞에 있는 페이지를 보여 준다. */
  private labelFile(entry: Entry): void {
    const card = this.files.card(entry)!;
    const own = this.pages.filter((page) => page.entry === entry);
    const all = entry.count!;
    card.querySelector('.card-label')!.replaceChildren(
      element('b', {}, entry.file.name),
      element('small', {}, entry.photo && all === 1 ? '사진' : own.length === all ? `${all}페이지` : `${all}페이지 중 ${own.length}페이지`),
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

  /** 지금 도구가 페이지에 하는 일. 하는 차례대로 */
  private get decors(): Decor[] {
    if (this.tool === 'steps') return DECORS.filter((decor) => this.steps.has(decor));
    return DECORS.filter((decor) => decor === this.tool);
  }

  /** 페이지를 크게 펼쳐 놓고 쓰는 도구인가 */
  private get wide(): boolean {
    return this.tool === 'write' || this.tool === 'form' || this.tool === 'hide';
  }

  /** 크게 펼칠 페이지. 양식은 칸이 있는 페이지만 보여 준다. */
  private get laid(): Sheet[] {
    const pages = this.pages.filter(({ entry, index }) => entry.doc && (this.tool !== 'form' || entry.forms.has(index)));
    const several = new Set(pages.map(({ entry }) => entry)).size > 1;
    return pages.map(({ entry, index, turns }) => ({
      on: nameOf(entry, index),
      doc: entry.doc!,
      index,
      turns,
      title: `${several ? `${entry.file.name} ` : ''}${index + 1}페이지`,
      answers: entry.answers,
    }));
  }

  private marksOn(page: Page): Mark[] {
    const on = nameOf(page.entry, page.index);
    return this.easel.marks.filter((mark) => mark.on === on && (mark.kind === 'cover') === (this.tool === 'hide') && (mark.text.trim() || (mark.kind !== 'text' && mark.kind !== 'memo')));
  }

  /** 그 파일에 지금 도구로 할 일이 있는가 */
  private touched(entry: Entry): boolean {
    if (!entry.doc) return false;
    if (this.tool === 'form') return entry.answers.size > 0;
    if (this.tool === 'secret') return this.secret.by === 'lock' || !!entry.password;
    return this.pages.some((page) => page.entry === entry && this.marksOn(page).length > 0);
  }

  /** Word 를 다시 Word 로, PPT 를 다시 PPT 로 바꾸지는 않는다. 엑셀의 표는 칸을 짐작하면 어긋나므로 그림으로만 옮긴다. */
  private changes(entry: Entry): boolean {
    return !!entry.doc && entry.made?.format !== this.office.kind && (entry.made?.format !== 'xlsx' || this.office.kind === 'pptx');
  }

  /** 파일마다 새 파일을 하나씩 만드는 도구인가 */
  private get each(): boolean {
    return this.tool === 'document' || this.tool === 'word' || this.tool === 'steps' || this.tool === 'secret' || this.tool === 'scan' || this.wide || DECORS.some((decor) => decor === this.tool);
  }

  private decorTrouble(): string {
    if (this.tool === 'secret' && this.secret.by === 'lock') {
      const { word, again } = this.secret;
      if (!word) return '새 파일을 열 때 쓸 암호를 적어 주세요.';
      if (word !== again) return again ? '두 암호가 서로 다릅니다.' : '암호를 한 번 더 적어 주세요.';
    }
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

  /** 작은 그림에 미리 보여 줄 것. own 은 그 파일의 페이지들이다. */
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

  /** 새 PDF 에 할 일. own 은 그 파일의 모든 페이지, chosen 은 그 가운데 만들 페이지다. */
  private async finishOf(chosen: Page[], own: Page[], signal: AbortSignal): Promise<Finish> {
    if (this.tool === 'secret') return this.secret.by === 'lock' ? { secret: this.secret.word } : {};
    if (this.tool === 'form') return { answers: chosen[0].entry.answers };
    if (this.tool === 'write') return { marks: await Promise.all(chosen.map((page) => Promise.all(this.marksOn(page).map((mark) => placed(mark, page.turns))))) };
    if (this.tool === 'scan') return { read: await this.reading(chosen, signal) };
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

  /** 스캔한 페이지의 글자를 읽는다. */
  private async reading(chosen: Page[], signal: AbortSignal): Promise<Finish['read']> {
    const [{ Reader }, { readScan }] = await Promise.all([import('../ocr/reader.ts'), import('../ocr/scan.ts')]);
    const reader = new Reader(signal);
    try {
      const layers: NonNullable<Finish['read']> = [];
      for (const [i, { entry, index, turns }] of chosen.entries()) {
        signal.throwIfAborted();
        entry.note.textContent = `글자를 읽는 중… ${i + 1} / ${chosen.length}페이지`;
        layers.push(await readScan(entry.doc!, index, turns, reader, signal));
      }
      if (!layers.some((layer) => layer)) throw new DocumentError('이미 글이 있는 PDF라 읽을 스캔이 없음', '');
      if (!layers.some((layer) => layer?.readings.length)) throw new DocumentError(layers.some((layer) => layer?.poor) ? '글자를 읽지 못함. 페이지가 눕거나 뒤집혔으면 [페이지 정리]에서 돌린 뒤 다시 하세요' : '읽을 수 있는 글자를 찾지 못함', '');
      return layers;
    } finally {
      reader.close();
    }
  }

  /** 스캔한 자리는 글자 인식으로 읽어 가며 민감정보를 찾는다. 이미 읽은 페이지는 건너뛴다. */
  private async seek(): Promise<void> {
    if (this.job) return;
    const job = this.hold();
    const { signal } = job;
    this.result.textContent = '민감정보를 찾는 중…';
    this.choose(this.tool);
    const left = this.unread;
    let failure = '';
    const { Reader } = await import('../ocr/reader.ts');
    const reader = new Reader(signal);
    try {
      for (const [i, { on, doc, index, turns }] of left.entries()) {
        signal.throwIfAborted();
        this.result.textContent = `민감정보를 찾는 중… ${i + 1} / ${left.length}페이지`;
        const read = await readLeaf(doc, index, turns, on, reader, signal);
        signal.throwIfAborted();
        this.leaves.set(on, read);
      }
    } catch (error) {
      if (!signal.aborted) {
        console.error(error);
        failure = '글자를 읽지 못해 멈췄습니다. 다시 해도 같으면 직접 가려 주세요.';
      }
    } finally {
      reader.close();
    }
    // 그사이 도구를 닫았다.
    if (this.job !== job) return;
    const stopped = signal.aborted;
    this.stop();
    this.gather();
    this.choose(this.tool);
    const found = this.hits.length;
    this.result.classList.toggle('failed', !!failure);
    this.result.replaceChildren(failure || (stopped ? '찾기를 멈췄습니다. 여기까지 찾은 것만 보여 줍니다.' : found ? `${found}곳을 찾았습니다. 가리지 않을 것은 체크를 풀고 [고른 것 모두 가리기]를 누르세요.` : '민감정보로 보이는 것을 찾지 못했습니다. 그래도 한 번 살펴보세요.'));
  }

  /** 아직 찾아보지 않은 페이지 */
  private get unread(): Sheet[] {
    return this.laid.filter(({ on }) => !this.leaves.has(on));
  }

  private gather(): void {
    const order = this.pages.flatMap(({ entry, index }) => this.leaves.get(nameOf(entry, index)) ?? []);
    this.hits = hitsIn(order);
    this.easel.scanned = new Map(order.flatMap((leaf) => (leaf.scanned.length ? [[leaf.page, { turns: leaf.turns, lines: linesIn(leaf) }] as const] : [])));
  }

  private wanted({ id, kind }: Hit): boolean {
    return !KINDS.find((each) => each.kind === kind)!.off !== this.flipped.has(id);
  }

  /** 지금 고른 범위로 가릴 자리 */
  private rectsOf({ rects, back }: Hit): Hit['rects'] {
    return (this.backOnly && back) || rects;
  }

  /** 가리는 범위를 바꾸면 이미 가린 번호도 새 범위로 바꾼다. */
  private coverBack(backOnly: boolean): void {
    if (this.job || backOnly === this.backOnly) return;
    const hits = this.standing().flatMap(({ hit, done }) => (done && hit.back ? [hit] : []));
    // 되돌리기로 앞 범위의 자리가 남았을 수 있어 둘 다 걷는다.
    const old = new Set(hits.flatMap(({ rects, back = [] }) => [...rects, ...back]));
    this.backOnly = backOnly;
    if (hits.length) this.easel.cover(hits.flatMap((hit) => this.rectsOf(hit).map((rect) => ({ on: hit.page, turns: hit.turns, rect }))), old);
  }

  /** 찾은 것마다 이미 가렸는지 */
  private standing(): { hit: Hit; done: boolean }[] {
    const covers = new Map<string, Mark[]>();
    for (const mark of this.easel.marks) if (mark.kind === 'cover') covers.set(mark.on, [...(covers.get(mark.on) ?? []), mark]);
    return this.hits.map((hit) => ({ hit, done: isCovered({ turns: hit.turns, rects: this.rectsOf(hit) }, covers.get(hit.page) ?? []) }));
  }

  private get coveredCount(): number {
    const found = new Set(this.hits.flatMap(({ rects, back = [] }) => [...rects, ...back]));
    const byHand = this.easel.marks.filter(({ kind, rect }) => kind === 'cover' && !found.has(rect)).length;
    return byHand + this.standing().filter(({ done }) => done).length;
  }

  /** 목록에서 가린 것을 걷는다. 손으로 그어 덮은 것은 그대로 둔다. */
  private uncover(hits: Hit[]): void {
    this.easel.cover([], new Set(hits.flatMap(({ rects, back = [] }) => [...rects, ...back])));
  }

  private coverHits(): void {
    this.easel.cover(this.standing().flatMap(({ hit, done }) => (done || !this.wanted(hit) ? [] : this.rectsOf(hit).map((rect) => ({ on: hit.page, turns: hit.turns, rect })))));
  }

  /** 찾은 것의 목록과 페이지 위의 테두리를 지금에 맞춘다. 보던 자리와 고르던 칸은 지킨다. */
  private drawFinds(): void {
    const all = this.standing();
    const { finds, easel } = this;
    const top = this.panel.scrollTop;
    const focus = finds.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
    const titles = new Map(this.laid.map(({ on, title }) => [on, title]));
    const tick = (key: string, label: string, checked: boolean, disabled: boolean, set: (value: boolean) => void) => {
      const input = element('input', { type: 'checkbox', checked, disabled, ariaLabel: label });
      input.dataset.key = key;
      input.onchange = () => (set(input.checked), this.result.replaceChildren(), this.refresh());
      return input;
    };
    const flip = (hits: Hit[], value: boolean) => {
      for (const hit of hits) if (this.wanted(hit) !== value) this.flipped.has(hit.id) ? this.flipped.delete(hit.id) : this.flipped.add(hit.id);
    };
    const turn = (hits: Hit[], value: boolean) => {
      flip(hits, value);
      if (!value) this.uncover(hits);
    };
    const laid = new Set(easel.marks.map(({ rect }) => rect));
    const laidOut = (hit: Hit) => this.rectsOf(hit).some((rect) => laid.has(rect));
    finds.replaceChildren(
      ...KINDS.flatMap(({ kind, name }: { kind: PrivateKind; name: string }) => {
        const own = all.filter(({ hit }) => hit.kind === kind);
        if (!own.length) return [];
        const whole = tick(kind, `${name} 모두`, own.every(({ hit, done }) => done || this.wanted(hit)), false, (value) => turn(own.map(({ hit }) => hit), value));
        whole.indeterminate = !whole.checked && own.some(({ hit, done }) => done || this.wanted(hit));
        return [
          element('label', { className: 'find-kind' }, whole, `${name} ${own.length}곳`),
          ...own.map(({ hit, done }) => {
            const go = button('', () => easel.reveal({ on: hit.page, turns: hit.turns, rects: hit.rects }), { title: `${hit.text}\n누르면 그 자리를 보여 줍니다` });
            go.dataset.key = `go ${hit.id}`;
            go.append(element('span', {}, hit.text), element('small', {}, done ? '가림' : (titles.get(hit.page) ?? '')));
            const line = element('div', { className: 'find' }, tick(hit.id, hit.text, done || this.wanted(hit), done && !laidOut(hit), (value) => turn([hit], value)), go);
            line.classList.toggle('done', done);
            return line;
          }),
        ];
      }),
    );
    this.panel.scrollTop = top;
    if (focus) [...finds.querySelectorAll<HTMLElement>('[data-key]')].find(({ dataset }) => dataset.key === focus)?.focus({ preventScroll: true });
    const open = all.filter(({ done }) => !done);
    const chosen = open.filter(({ hit }) => this.wanted(hit)).length;
    this.covering.textContent = `고른 ${chosen}곳 모두 가리기`;
    this.covering.hidden = !chosen;
    easel.hints = open.map(({ hit }) => ({ id: hit.id, on: hit.page, turns: hit.turns, rects: this.rectsOf(hit), chosen: this.wanted(hit) }));
    easel.showHints();
  }

  /** 읽지 못해 찾아보지 못한 곳 */
  private blind(): string {
    const at = (test: (leaf: Leaf) => boolean) => this.laid.filter(({ on }) => this.leaves.get(on)?.some(test)).map(({ title }) => title);
    const list = (titles: string[]) => `${titles.slice(0, 6).join(', ')}${titles.length > 6 ? ` 등 ${titles.length}페이지` : ''}`;
    const poor = at(({ poor }) => poor);
    const missed = at(({ missed }) => missed > 0);
    return [poor.length && `${list(poor)}는 글자를 읽지 못했습니다.`, missed.length && `${list(missed)}에는 흐려서 읽지 못한 글자가 있습니다.`, (poor.length || missed.length) && '손글씨도 못 읽을 때가 많으니 직접 살펴보고 가려 주세요.'].filter(Boolean).join(' ');
  }

  /** 그림으로 저장할 페이지. 사진은 이미 그림이므로 뺀다. */
  private get pictured(): number[] {
    const { chosen } = this.sheets;
    return [...this.pages.keys()].filter((i) => this.pages[i].entry.doc && (!this.picture.chosen || chosen.has(this.pages[i])));
  }

  private groups(): Group[] | string {
    if (this.tool === 'hide') {
      // 고르기만 하고 저장하면 가린 줄 알기 쉽다.
      const left = this.standing().filter(({ hit, done }) => !done && this.wanted(hit)).length;
      if (left) return `고른 ${left}곳을 아직 가리지 않았습니다. [고른 ${left}곳 모두 가리기]를 누르거나 체크를 푸세요.`;
    }
    const total = this.pages.length;
    if (this.tool === 'image') {
      const at = this.pictured;
      return at.length ? at.map((i) => ({ at: [i], range: [this.pages[i].index + 1, this.pages[i].index + 1] })) : this.picture.chosen ? '저장할 페이지를 눌러 고르세요.' : 'PDF를 추가하세요. 사진은 [사진 도구]에서 바꿀 수 있습니다.';
    }
    if (this.each) {
      const trouble = this.decorTrouble();
      if (trouble) return trouble;
      const changing = this.tool === 'document';
      const made = this.entries.filter((entry) => (changing ? entry.made : this.tool === 'word' ? this.changes(entry) : this.wide || this.tool === 'secret' ? this.touched(entry) : entry.doc)).map((entry) => ({ at: [...this.pages.keys()].filter((i) => this.pages[i].entry === entry) }));
      const kept = made.filter(({ at }) => at.length);
      if (kept.length) return kept;
      if (this.tool === 'word' && this.entries.some(({ made }) => made?.format === 'xlsx')) return '엑셀은 PPT나 PDF로만 바꿀 수 있습니다. 표를 고치려면 엑셀에서 복사해 붙이세요.';
      if (this.tool === 'word') return this.entries.some(({ doc }) => doc) ? `이미 ${this.office.kind === 'docx' ? 'Word' : 'PPT'} 파일입니다.` : 'PDF나 한글 문서를 추가하세요.';
      if (this.entries.some(({ doc }) => doc)) {
        if (this.tool === 'write') return '도구를 고르고 페이지 위에 얹어 보세요.';
        if (this.tool === 'hide') return this.hits.length ? '가릴 것을 고르거나, 페이지 위를 그어 직접 가리세요.' : '[민감정보 찾기]를 누르거나, 페이지 위를 그어 직접 가리세요.';
        if (this.tool === 'form') return this.entries.some(({ forms }) => forms.size) ? '칸을 눌러 채우세요.' : '입력 칸이 없는 PDF입니다. 글을 얹으려면 위의 [표시]를 누르세요.';
        if (this.tool === 'secret') return '암호가 걸린 PDF가 없습니다.';
      }
      if (this.tool === 'scan') return '스캔한 PDF를 추가하세요. 사진은 먼저 위의 [사진을 PDF로]를 눌러 묶으세요.';
      return changing ? 'PDF로 바꿀 한글, Word, PPT, 엑셀 문서를 추가하세요.' : 'PDF를 추가하세요. 사진은 [사진 도구]에서 고칠 수 있습니다.';
    }
    if (this.tool !== 'split') return total ? [{ at: [...this.pages.keys()] }] : '남은 페이지가 없습니다.';
    if (this.by === 'ranges') return ranges(this.rangeText, total);
    if (this.by === 'every') {
      const size = Number(this.size);
      if (!size) return '몇 페이지씩 나눌지 적어 주세요.';
      return size < total ? every(size, total) : `모두 ${total}페이지라 나뉘지 않습니다.`;
    }
    const at = [...this.pages.keys()].filter((i) => this.sheets.chosen.has(this.pages[i]));
    return at.length ? [{ at }] : '저장할 페이지를 눌러 고르세요.';
  }

  /** 저장할 수 없는 까닭. 없으면 빈 글 */
  private problem(): string {
    if (this.loading) return '파일을 여는 중입니다.';
    if (!this.pages.length) return this.entries.some(({ count }) => count) ? '남은 페이지가 없습니다.' : '';
    const used = new Set(this.pages.map(({ entry }) => entry)).size;
    if (this.tool === 'merge' && used < 2) return '합칠 파일을 두 개 이상 추가하세요.';
    if (this.tool === 'album' && !this.pages.some(({ entry }) => entry.photo)) return 'PDF로 만들 사진을 추가하세요.';
    if (this.tool === 'arrange' && used < 2) {
      const [{ entry }] = this.pages;
      if (entry.doc && !entry.made && this.pages.length === entry.count && this.pages.every(({ index, turns }, i) => index === i && !turns)) return '페이지를 옮기거나 돌리거나 지워 보세요.';
    }
    const groups = this.groups();
    return typeof groups === 'string' ? groups : '';
  }

  private wipe(): void {
    for (const { answers } of this.entries) answers.clear();
    this.easel.reset();
    this.keepUnsaved((unsaved) => unsaved.delete('form'));
    this.refresh();
  }

  private refresh(): void {
    this.undoing.disabled = !this.past.length;
    this.wiping.disabled = !this.entries.some(({ answers }) => answers.size);
    this.folder.textContent = `저장할 곳: ${this.output || '원본과 같은 폴더'}`;
    const locked = this.tool !== 'secret' && this.pages.some(({ entry }) => entry.password);
    this.notice.textContent = locked ? '암호가 걸린 파일이 있습니다. 새 파일은 암호 없이 저장됩니다.' : '';
    if (this.tool === 'hide') this.drawFinds();
    else this.covering.hidden = true;
    const problem = this.problem();
    const made = problem ? [] : this.groups();
    const groups = typeof made === 'string' ? [] : made;
    if (this.job) this.save.textContent = '그만하기';
    else if (this.tool === 'image') this.save.textContent = `그림 ${groups.length}장 저장`;
    else if (this.tool === 'split' || this.each) this.save.textContent = groups.length > 1 ? `파일 ${groups.length}개로 저장` : '저장';
    else this.save.textContent = '한 PDF로 저장';
    this.save.disabled = !this.job && !groups.length;
    const hidden = this.tool === 'hide' && this.unsaved.has('hide') && !problem && groups.length ? this.coveredCount : 0;
    const pages = this.tool === 'split' || this.tool === 'image' || this.each ? groups.reduce((sum, { at }) => sum + at.length, 0) : this.pages.length;
    const folder = groups.length > MANY && !this.each ? ' 새 폴더에' : '';
    this.caption.textContent = problem || (hidden ? `${hidden}곳을 가렸습니다. [${this.save.textContent}]을 눌러야 새 파일이 만들어집니다.` : groups.length ? `${pages}페이지를${groups.length > 1 ? `${folder} 파일 ${groups.length}개로` : ''} 저장합니다.` : '');
    // 나눌 때는 어느 페이지가 어느 파일로 가는지 색 띠로 보여 준다.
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
    const job = this.hold();
    const { signal } = job;
    this.choose(this.tool);
    const { pages } = this;
    const losses = new Set<Loss>();
    const names: string[] = [];
    let failure = '';
    let folder = '';
    // 나눌 때의 페이지 번호는 화면의 순서로 세므로, 이름은 맨 앞에 놓인 파일 것 하나만 쓴다. 그림은 제 파일의 이름과 페이지 번호를 쓴다.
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
    if (names.length && !failure && !skipped && !stopped) this.keepUnsaved((unsaved) => unsaved.delete(this.tool));
    this.stop();
    this.choose(this.tool);
    const parts = [names.length > 1 ? `${folder ? `새 폴더 ${folder}에 ` : ''}파일 ${names.length}개를 저장했습니다.` : names.length ? `${names[0]}로 저장했습니다.` : '저장하지 않았습니다.'];
    if (skipped) parts.push(`${skipped}개는 저장하지 않았습니다. 까닭은 목록에 적었습니다.`);
    if (failure) parts.push(`${failure}.`);
    if (stopped && names.length) parts.push('나머지는 그만두었습니다.');
    for (const loss of losses) parts.push(LOST[loss]);
    if (names.length && this.lost) parts.push(`문서가 바뀌어 자리를 찾지 못한 표시 ${this.lost}개는 넣지 못했습니다.`);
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
      const make = this.tool === 'word' ? this.converting(signal) : this.assembling(signal, losses);
      try {
        const finish = this.tool === 'word' ? undefined : await this.finishOf(own, own, signal);
        const { data, kind, notes = [] } = await make(own, finish);
        const poor = own.flatMap(({ index }, i) => (finish?.read?.[i]?.poor ? [index + 1] : []));
        if (poor.length) notes.push(poorNote(poor));
        const missed = own.flatMap(({ index }, i) => {
          const layer = finish?.read?.[i];
          const count = layer ? countMissed(layer) : 0;
          return count ? [{ page: index + 1, count }] : [];
        });
        if (missed.length) notes.push(missedNote(missed, '검색에 나오지 않음'));
        signal.throwIfAborted();
        // 거의 줄지 않은 새 파일은 남길 까닭이 없다.
        if (this.tool === 'compress' && data.byteLength > entry.file.size * 0.97) throw new DocumentError('이미 충분히 작아 저장하지 않음', '');
        const name = await saveImage(entry.file.id, this.tool === 'secret' ? this.secret.by : this.tool, kind, data).catch((error) => {
          console.error(error);
          throw new DocumentError('이 폴더에 저장할 수 없음', '');
        });
        names.push(name);
        entry.note.textContent = [`${bytes(entry.file.size)} → ${bytes(data.byteLength)}`, ...notes].join(' · ');
        entry.note.classList.add('done');
      } catch (error) {
        if (signal.aborted) {
          entry.note.textContent = entry.what;
          throw error;
        }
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

  /** 고른 페이지 하나만 실제로 만들어 처리 전과 나란히 견준다. */
  private preview(): void {
    const page = this.picked.find(({ entry }) => entry.doc) ?? this.pages.find(({ entry }) => entry.doc);
    if (!page || this.decorTrouble()) return;
    const { entry, index, turns } = page;
    const own = this.pages.filter((each) => each.entry === entry);
    void compare(`${entry.file.name} ${index + 1}페이지`, entry.doc!, index, turns, async (signal) => {
      const make = this.assembling(signal, new Set());
      try {
        return (await make([page], await this.finishOf([page], own, signal))).data;
      } finally {
        make.end();
      }
    });
  }

  /** 한글은 문서에 적힌 대로, 나머지는 PDF 의 페이지를 읽어 Word 로 옮긴다. */
  private converting(signal: AbortSignal): Maker {
    const { kind, dpi, scans } = this.office;
    const make = async (chosen: Page[]) => {
      const { entry } = chosen[0];
      const { hwpToWord, pdfToWord, toSlides } = await import('../word/convert.ts');
      const step = (text: string) => (entry.note.textContent = text);
      if (kind === 'pptx') return { ...(await toSlides(entry.doc!, chosen, dpi, signal, step)), kind, tool: 'word' };
      const { made, password } = entry;
      const untouched = chosen.length === entry.count && chosen.every(({ index, turns }, i) => index === i && !turns);
      const data = made && !(untouched && isHwp(made.format)) ? await made.data.arrayBuffer() : await entry.original.again();
      signal.throwIfAborted();
      if (made && untouched && isHwp(made.format)) {
        step('글과 표를 옮기는 중…');
        return { ...(await hwpToWord(data, made.format === 'hwpx', kind, signal, password)), kind, tool: 'word' };
      }
      const { loadPdf } = await import('../engines/pdf.ts');
      const task = loadPdf(data, true);
      task.onPassword = (answer: (password: string) => void) => (password ? answer(password) : void task.destroy());
      try {
        return { ...(await pdfToWord(await task.promise, chosen, scans || kind === 'md', kind, signal, step)), kind, tool: 'word' };
      } finally {
        void task.destroy();
      }
    };
    return Object.assign(make, { end: () => undefined });
  }

  /** 고른 페이지를 새 PDF 하나로 모은다. 원본은 처음 쓸 때 한 번만 읽는다. */
  private assembling(signal: AbortSignal, losses: Set<Loss>): Maker {
    const builder = new Builder(signal);
    const opened = new Map<Entry, number>();
    const paper = { ...this.paper };
    const make = async (chosen: Page[], finish?: Finish) => {
      for (const { entry } of chosen) {
        if (opened.has(entry)) continue;
        const { file, password, count, photo } = entry;
        const read = await entry.original.again();
        signal.throwIfAborted();
        const { made } = entry;
        const data = photo ? await this.photoPages(entry, read, signal) : made ? await made.data.arrayBuffer() : read;
        await builder.open({ id: opened.size, name: file.name, password: made ? '' : password, pages: count!, data, paper, headings: made?.headings });
        opened.set(entry, opened.size);
      }
      const refs = chosen.map(({ entry, index, turns }) => ({ source: opened.get(entry)!, index, turns }));
      if (this.tool === 'hide') {
        // 가린 페이지는 그림으로 바꿔 넣고, 원래 페이지는 새 파일로 가져가지 않는다.
        const covers: PhotoPage[] = [];
        for (const [i, page] of chosen.entries()) {
          const marks = this.marksOn(page);
          if (!marks.length) continue;
          refs[i] = { source: opened.size, index: covers.length, turns: 0 };
          covers.push(await covered(page, marks, signal));
        }
        await builder.open({ id: opened.size, name: '', password: '', pages: covers.length, data: covers, paper, cover: true });
      }
      const made = await builder.make(refs, finish);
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
    if (this.panel.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement && document.activeElement.type !== 'checkbox') return;
    const redraw = () => (this.result.replaceChildren(), this.draw());
    const { name, what } = PDF_TOOLS.find(({ tool }) => tool === this.tool)!;
    const row = (...inside: Node[]) => element('div', { className: 'tool-pills' }, ...inside);
    const act = (label: string, run: () => void, enabled = true) => button(label, run, { disabled: !enabled });
    const undo = this.undoing;
    const pills = <T>(name: string, items: [string, T][], now: T, set: (value: T) => void) => pillRow(name, items, now, (value) => (set(value), redraw()));
    const { picked, paper, picture } = this;
    const parts: Node[] = [];
    switch (this.tool) {
      case 'merge':
      case 'album': {
        const some = this.files.chosen.size > 0;
        parts.push(
          note(this.tool === 'merge' ? '파일을 끌어 순서를 바꾸세요. 사진도 함께 묶을 수 있습니다. 페이지마다 고르려면 위의 [페이지 정리]를 누르세요.' : '사진을 끌어 순서를 바꾸세요. PDF도 함께 묶을 수 있습니다.'),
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
          note('엑셀은 시트를 화면에 맞는 크기의 페이지로 나눕니다. 인쇄 영역과 페이지 나누기를 정해 두었으면 따릅니다.'),
          note('Word와 PPT는 원래 프로그램과 페이지 나눔이나 글꼴이 다를 수 있습니다. 중요한 문서는 페이지를 넘겨 보고 저장하세요.'),
          note('여러 문서를 한 PDF로 묶으려면 위의 [합치기]를 누르세요.'),
        );
        break;
      case 'word': {
        const { office } = this;
        const what: Record<OfficeKind, string> = {
          docx: '글과 표를 고칠 수 있는 Word 파일을 문서마다 하나씩 만듭니다.',
          pptx: '페이지마다 그림 한 장을 넣은 PPT를 만듭니다. 모양은 똑같지만 글은 고칠 수 없습니다.',
          md: '제목, 목록, 표를 기호로 적은 글 파일을 만듭니다. 메모장에서도 열리고, 메모 프로그램이나 AI에 넣기 좋습니다. 그림은 넣지 않고 자리만 표시합니다.',
        };
        parts.push(
          heading('무엇으로'),
          pills<OfficeKind>('무엇으로', [['Word', 'docx'], ['PPT', 'pptx'], ['Markdown', 'md']], office.kind, (value) => (this.resetNotes(), (office.kind = value))),
          note(what[office.kind]),
        );
        if (office.kind === 'md') {
          parts.push(note('한글 문서는 글과 표, 각주를 문서에 적힌 대로 옮깁니다. PDF는 글자의 자리만 들어 있어 제목, 문단, 표를 짐작합니다. 스캔한 페이지는 글자를 읽어 넣고, 한 페이지에 몇 초씩 걸립니다. 중요한 문서는 원본과 견주어 보세요.'));
        } else if (office.kind === 'docx') {
          parts.push(
            note('한글 문서는 글, 표, 그림, 각주를 그대로 옮깁니다. PDF는 글자의 자리만 들어 있어 문단과 표를 짐작해 다시 짭니다. 중요한 문서는 원본과 견주어 보세요.'),
            heading('스캔한 페이지'),
            pills('스캔한 페이지', [['글자를 읽어서', true], ['그림 그대로', false]], office.scans, (value) => (office.scans = value)),
            note(office.scans ? '한 페이지에 몇 초씩 걸리고, 틀리게 읽은 글자가 있을 수 있습니다. 도장과 사진은 빠집니다.' : '페이지 전체를 그림으로 넣습니다. 글은 고칠 수 없습니다.'),
          );
        } else parts.push(heading('선명도'), pills('선명도', [['화면용', 96], ['보통', 150], ['인쇄용', 300]], office.dpi, (value) => (office.dpi = value)));
        break;
      }
      case 'scan':
        parts.push(
          note('보이는 모양은 그대로 두고, 스캔한 그림 위에 읽어 낸 글자를 보이지 않게 얹습니다. 새 파일에서는 글을 찾고 복사할 수 있습니다.'),
          note('한 페이지에 몇 초씩 걸립니다. 이미 글이 있는 페이지는 그대로 두고, 글과 스캔한 그림이 섞인 페이지는 그림 속 글자만 읽습니다. 모두 이 컴퓨터 안에서 읽고, 밖으로 보내지 않습니다.'),
          note('흐리거나 손으로 쓴 글은 틀리게 읽을 수 있습니다. 숫자와 이름은 원본과 견주어 보세요.'),
        );
        break;
      case 'arrange': {
        const some = picked.length > 0;
        parts.push(
          note('페이지를 끌어 옮기세요. 여러 페이지를 눌러 고르면 함께 움직입니다. Shift를 누르고 누르면 그 사이가 모두 골라집니다.'),
          heading(some ? `고른 페이지 ${picked.length}개` : '고른 페이지 없음'),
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
          heading('저장할 페이지'),
          pills('저장할 페이지', [['모든 페이지', false], ['고른 페이지만', true]], picture.chosen, (value) => (picture.chosen = value)),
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
      case 'write':
      case 'hide':
      case 'form':
        parts.push(...this.easelPanel(undo, redraw));
        break;
      case 'secret':
        parts.push(...this.secretPanel(redraw));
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
        const ways: [string, SplitBy][] = [['범위로', 'ranges'], ['몇 페이지씩', 'every'], ['고른 페이지만', 'chosen']];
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
            input('페이지 범위', this.rangeText, '예: 1-3, 4-10', (value) => (this.rangeText = value)),
            note('쉼표로 나눈 것마다 파일이 하나씩 만들어집니다. 끝까지는 "11-"처럼 적습니다.'),
          );
        } else if (this.by === 'every') {
          parts.push(
            input('나눌 크기', this.size, '1', (value) => (this.size = value.replace(/\D/g, '').slice(0, 5)), '페이지씩'),
            note('1을 적으면 한 페이지마다 파일이 하나씩 만들어집니다.'),
          );
        } else {
          parts.push(
            note('저장할 페이지를 누르세요. 고른 페이지를 모아 한 파일로 만듭니다.'),
            row(
              act('모두 고르기', () => this.sheets.choose(this.pages), this.pages.length > 0),
              act('고른 것 풀기', () => this.sheets.choose([]), picked.length > 0),
            ),
          );
        }
        break;
      }
    }
    if (this.tool === 'steps' || this.decors.length) parts.push(heading('처리 전후 비교'), row(act('한 페이지 크게 보기', () => this.preview(), this.pages.some(({ entry }) => entry.doc))), note('페이지를 눌러 고르면 그 페이지를 보여 줍니다.'));
    this.panel.replaceChildren(element('h2', {}, name), note(`${what}. 원본은 그대로 두고 새 파일을 만듭니다.`), ...parts);
  }

  private easelPanel(undo: HTMLElement, redraw: () => void): Node[] {
    const { pen, chosen } = this.easel;
    const row = (...inside: Node[]) => element('div', { className: 'tool-pills' }, ...inside);
    const zoom = pillRow('보기 크기', [['맞춤', 1], ['크게', 1.5], ['더 크게', 2]], this.zoom, (value) => ((this.zoom = value), redraw()));
    const view = [heading('보기 크기'), zoom];
    if (this.tool === 'form') {
      return [
        note('칸을 눌러 채우세요. 저장한 뒤에도 다른 프로그램에서 고칠 수 있습니다.'),
        note('다른 칸의 값을 스스로 계산하는 칸은 직접 적어야 합니다.'),
        row(this.wiping),
        ...view,
      ];
    }
    if (this.tool === 'hide') {
      const left = this.unread.length;
      const blind = this.blind();
      return [
        ...(this.leaves.size ? [] : [note('이름, 번호, 주소처럼 가려야 할 듯한 것을 찾아 목록으로 보여 줍니다. 그림으로 된 PDF도 글자를 읽어 찾습니다. 문서는 이 PC 밖으로 나가지 않습니다.')]),
        row(...(left ? [button(this.leaves.size ? `나머지 ${left}페이지에서 찾기` : '민감정보 찾기', () => void this.seek(), { className: this.leaves.size ? '' : 'primary' })] : [])),
        ...(blind ? [note(blind)] : []),
        ...(this.hits.some(({ back }) => back)
          ? [
              heading('주민등록번호 가리는 범위'),
              pillRow('주민등록번호 가리는 범위', [['전체', false], ['뒷자리만', true]], this.backOnly, (value) => (this.coverBack(value), redraw())),
              ...(this.backOnly ? [note('앞의 생년월일 6자리는 남습니다. 양식 칸이나 메모에 적힌 번호는 나눌 수 없어 모두 가립니다.')] : []),
            ]
          : []),
        this.finds,
        ...(this.hits.length ? [note('빠뜨리거나 잘못 찾은 것이 있을 수 있으니 저장하기 전에 꼭 살펴보세요. 사업자·법인등록번호는 체크하면 함께 가립니다.')] : []),
        heading('직접 가리기'),
        note('형광펜처럼 누른 채 그으면 지나간 자리가 가려집니다. 글줄을 따라 곧게 그어집니다.'),
        pillRow('글이 없는 곳에 긋는 굵기', [['보통', 1], ['굵게', 2.5], ['아주 굵게', 6]], pen.thick, (value) => ((pen.thick = value), redraw())),
        note('굵기는 도장이나 사진처럼 글이 없는 곳에만 쓰입니다. 가린 곳은 눌러서 고른 뒤 옮기거나, 모서리로 크기를 바꾸거나, Delete로 지웁니다.'),
        heading('저장하면'),
        note('가린 페이지는 그림으로 바뀌어 밑에 있던 글이 파일에 남지 않습니다. 대신 그 페이지에서는 글을 찾거나 복사할 수 없습니다. 파일 이름은 그대로이니 이름에 든 것은 직접 바꾸세요.'),
        row(undo),
        ...view,
      ];
    }
    const kind = this.writing;
    const set = (change: Partial<Mark>) => {
      Object.assign(pen, change);
      this.easel.restyle(change);
      redraw();
    };
    const colors = kind === 'light' ? LIGHTS : INKS;
    const swatches = element(
      'div',
      { className: 'swatches', role: 'group', ariaLabel: '색' },
      ...colors.map(([name, color]) => {
        const made = button('', () => set({ color }), { ariaLabel: name, title: name, ariaPressed: String((chosen?.color ?? pen.color) === color) });
        made.style.setProperty('--swatch', color);
        return made;
      }),
    );
    // 단추를 누르는 동안에도 고른 표시가 풀리지 않게 한다.
    swatches.onpointerdown = (event) => event.preventDefault();
    return [
      pillRow<MarkKind>('얹을 것', [['형광펜', 'light'], ['글', 'text'], ['메모', 'memo'], ['도장·그림', 'image']], kind, (value) => {
        pen.kind = this.writing = value;
        if (value === 'light' || value === 'text') pen.color = (value === 'light' ? LIGHTS : INKS)[0][1];
        redraw();
      }),
      note(HOW[kind]),
      ...((kind === 'text' || kind === 'image') && this.entries.some(({ forms }) => forms.size) ? [note('이 PDF에는 입력 칸이 있습니다. 칸에 겹쳐 얹은 것은 가려질 수 있으니, 칸은 위의 [양식 채우기]로 채우세요.')] : []),
      ...(kind === 'light' || kind === 'text' ? [heading('색'), swatches] : []),
      ...(kind === 'text' ? [slider('글자 크기', pen.size, 6, 40, (size) => ((pen.size = size), this.easel.restyle({ size })), 'pt')] : []),
      ...(kind === 'image' ? this.stampPanel(redraw) : []),
      note(kind === 'light' ? '칠한 곳은 눌러서 고른 뒤 끌어서 옮기거나 Delete로 지웁니다.' : '얹은 것은 끌어서 옮기고 Delete로 지웁니다.'),
      row(undo),
      ...view,
    ];
  }

  /** 종이에 찍은 도장을 사진으로 찍은 것은 흰 바탕을 빼야 밑의 글이 보인다. */
  private stampPanel(redraw: () => void): Node[] {
    const { pen } = this.easel;
    const use = async () => {
      if (this.stampFile) pen.image = await stampImage(this.stampFile, this.clearWhite);
    };
    const pick = (image: Blob) => {
      this.stampFile = image;
      use().then(redraw, (error) => {
        console.error(error);
        this.stampFile = pen.image = undefined;
        this.result.textContent = '그림을 읽을 수 없습니다.';
      });
    };
    const shown = element('p', { className: 'stamp-shown' });
    if (pen.image) {
      const url = URL.createObjectURL(pen.image);
      const picture = element('img', { src: url, alt: '고른 그림' });
      picture.onload = () => URL.revokeObjectURL(url);
      shown.append(picture);
    }
    return [
      element('div', { className: 'tool-pills' }, ...imagePick(pen.image ? '다른 그림 고르기' : '그림 고르기', pick)),
      ...(pen.image ? [shown] : []),
      check('흰 바탕 빼기', this.clearWhite, (value) => {
        this.clearWhite = value;
        void use().then(redraw, console.error);
      }),
    ];
  }

  private secretPanel(redraw: () => void): Node[] {
    const { secret } = this;
    const by = pillRow<'lock' | 'unlock'>('할 일', [['암호 걸기', 'lock'], ['암호 풀기', 'unlock']], secret.by, (value) => ((secret.by = value), redraw()));
    if (secret.by === 'unlock') return [by, note('암호가 걸린 PDF를 추가하고 암호를 넣으면, 암호 없이 열리는 새 파일로 저장합니다.'), note('모르는 암호를 찾아 주지는 않습니다.')];
    const field = (label: string, key: 'word' | 'again') => {
      const input = element('input', { type: secret.seen ? 'text' : 'password', value: secret[key], autocomplete: 'off', maxLength: 100 });
      input.oninput = () => {
        secret[key] = input.value;
        this.result.replaceChildren();
        this.refresh();
      };
      return labelled(label, input);
    };
    return [
      by,
      field('암호', 'word'),
      field('한 번 더', 'again'),
      check('암호 보기', secret.seen, (value) => ((secret.seen = value), redraw())),
      note('새 파일은 이 암호를 넣어야 열립니다. 길고 짐작하기 어려운 암호일수록 안전합니다.'),
      note('암호는 어디에도 저장하지 않습니다. 잊어버리면 새 파일을 열 방법이 없습니다.'),
    ];
  }

  private key = (event: KeyboardEvent) => {
    if (!this.open || dialogOpen() || this.job || typing(event.target)) return;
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

/** 글을 적는 중에는 그 칸이 글쇠를 쓴다. */
const typing = (target: EventTarget | null) =>
  target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || (target instanceof HTMLElement && target.isContentEditable);

const nameOf = (entry: Entry, index: number) => `${entry.file.id}/${index}`;

const INKS: [string, string][] = [['검정', '#111111'], ['빨강', '#d12828'], ['파랑', '#1a52c4'], ['초록', '#00836d']];
const HOW: Record<MarkKind, string> = {
  light: '펜을 대고 그으면 지나간 자리에 칠해집니다. 손이 흔들려도 글줄을 따라 곧게 그어집니다.',
  text: '페이지를 누르고 글을 적으세요. 적은 글은 두 번 눌러 고칩니다.',
  memo: '페이지를 누르고 메모를 적으세요. 다른 PDF 프로그램에서도 메모로 보입니다.',
  image: '그림을 고른 뒤 페이지를 누르면 놓입니다. 모서리를 끌면 크기가 바뀝니다. 도장과 서명은 그림일 뿐 전자서명이 아닙니다.',
  cover: '',
};

async function placed({ kind, rect, text, color, size, image, turns }: Mark, now: number): Promise<Placed> {
  return { kind, rect, text, color, size, away: (now - turns + 4) % 4, png: await image?.arrayBuffer() };
}

/** 가린 페이지를 그림으로 만든다. 칠한 뒤에 그림 파일로 담으므로 밑에 있던 것은 남지 않는다. */
async function covered({ entry, index, turns }: Page, marks: Mark[], signal: AbortSignal): Promise<PhotoPage> {
  const page = await entry.doc!.getPage(index + 1);
  const { width, height } = page.getViewport({ scale: 1, rotation: (page.rotate + turns * 90) % 360 });
  const canvas = await canvasOf(entry.doc!, index, turns, COVER_DPI, signal);
  try {
    const pen = canvas.getContext('2d')!;
    const { width: w, height: h } = canvas;
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.fillStyle = '#000';
    for (const mark of marks) {
      const rect = turned(mark.rect, (turns - mark.turns + 4) % 4);
      const [left, top] = [Math.floor(rect.x * w), Math.floor(rect.y * h)];
      pen.fillRect(left, top, Math.ceil((rect.x + rect.w) * w) - left, Math.ceil((rect.y + rect.h) * h) - top);
    }
    // 검게 칠한 뒤에 그림 파일로 만드므로, 어느 형식이든 가린 글자의 점은 들어가지 않는다.
    const [png, jpg] = [await encoded(canvas, 'png'), await encoded(canvas, 'jpg')];
    const small = png.byteLength <= jpg.byteLength * 1.5; // 글이 많은 페이지는 PNG 가 또렷하다
    return { data: small ? png : jpg, kind: small ? 'png' : 'jpg', size: { width, height }, sheet: { width, height } };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

const thumbOf = (card: HTMLElement) => card.querySelector<HTMLElement>('.card-thumb')!;

const isHwp = (format: Format): boolean => format === 'hwp' || format === 'hwpx';

type Maker = ((chosen: Page[], finish?: Finish) => Promise<{ data: ArrayBuffer; kind: string; tool: string; notes?: string[] }>) & { end: () => void };

function release({ doc, photo }: Entry): void {
  void doc?.loadingTask.destroy();
  for (const { image } of photo?.pages ?? []) image.close();
}
