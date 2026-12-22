import { detectImage, isMoving, type ImageKind } from '../detect.ts';
import { button, element } from '../dom.ts';
import { DocumentError } from '../errors.ts';
import { drawIcons } from '../icons.ts';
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
import { Areas } from './areas.ts';
import { bytes, centered, kindFor, type Edit, type Kind, type Output, type Rect, type Size, type Tool } from './edit.ts';
import type { Answer } from './edit.worker.ts';
import { Tiff } from './tiff.ts';
import { Editor } from './worker.ts';

export const TOOLS: { tool: Tool; name: string; what: string }[] = [
  { tool: 'resize', name: '크기 조절', what: '가로세로를 줄이거나 늘립니다' },
  { tool: 'compress', name: '압축', what: '용량을 줄입니다' },
  { tool: 'convert', name: '형식 변환', what: 'JPG, PNG, WebP로 바꿉니다' },
  { tool: 'crop', name: '자르기', what: '필요한 부분만 남깁니다' },
  { tool: 'turn', name: '돌리기', what: '돌리거나 뒤집습니다' },
  { tool: 'mark', name: '워터마크', what: '글이나 그림을 넣습니다' },
  { tool: 'tone', name: '사진 보정', what: '밝기와 색을 고칩니다' },
  { tool: 'hide', name: '가리기', what: '얼굴이나 번호를 가립니다' },
];

const RATIOS: [name: string, ratio: number | undefined][] = [
  ['자유롭게', undefined],
  ['1:1', 1],
  ['4:3', 4 / 3],
  ['3:4', 3 / 4],
  ['16:9', 16 / 9],
  ['9:16', 9 / 16],
];
const PLACES = ['왼쪽 위', '위', '오른쪽 위', '왼쪽', '가운데', '오른쪽', '왼쪽 아래', '아래', '오른쪽 아래'];
const LEVELS: [name: string, quality: number][] = [
  ['화질 우선', 0.85],
  ['보통', 0.7],
  ['용량 우선', 0.45],
];

/** 도구마다 고른 값. 도구를 바꿔도 남아 있다. */
const start = () => ({
  percent: 50,
  width: '',
  height: '',
  by: 'percent' as 'percent' | 'box',
  keep: true,
  level: 0.7,
  maxKb: '',
  kind: '' as Kind | '',
  convert: 'jpg' as Kind,
  ratio: undefined as number | undefined,
  turns: 0,
  flipX: false,
  flipY: false,
  text: '',
  image: undefined as Blob | undefined,
  size: 8,
  color: '#ffffff',
  opacity: 60,
  place: 8 as number | 'tile',
  brightness: 100,
  contrast: 100,
  saturation: 100,
  how: 'blur' as 'blur' | 'fill',
});

interface Entry {
  file: ImageFile;
  row: HTMLElement;
  note: HTMLElement;
  crop?: Rect;
  hidden: Rect[];
  /** 움직이는 사진이라 첫 장면만 저장된다. */
  moving?: boolean;
  /** 여러 쪽인 TIFF 의 쪽 수. 읽기 전에는 모른다. */
  pages?: number;
  /** 자를 자리를 정하는 데 쓴다. 한 번이라도 보여 준 사진에만 있다. */
  size?: Size;
}

/** 여러 쪽인 사진을 앞의 몇 쪽만 저장하고 끝났다. */
class PartSaved extends DocumentError {}

const failSaving = (): never => {
  throw new DocumentError('이 폴더에 저장할 수 없음', '');
};

/** 사진 도구 화면. 왼쪽에 사진 목록, 가운데에 미리보기, 오른쪽에 고를 것이 있다. */
export class Tools {
  private host: HTMLElement;
  private tool: Tool = 'resize';
  private options = start();
  private entries: Entry[] = [];
  private chosen: Entry | undefined;
  /** 미리보기와 저장은 일꾼을 따로 둔다. 값을 바꿀 때마다 앞 미리보기는 그만둔다. */
  private preview = new Editor();
  private saver = new Editor();
  /** 하고 있는 저장. 그만두거나 도구를 닫으면 끊는다. */
  private job: AbortController | undefined;
  /** 새 미리보기를 시작할 때마다 는다. 앞서 시작한 것은 버린다. */
  private turn = 0;
  private timer: number | undefined;
  private output = '';
  private urls: string[] = [];
  private areas: Areas | undefined;
  onClose?: () => void;

  private tabs = element('div', { className: 'tool-tabs', role: 'tablist', ariaLabel: '사진 도구' });
  private list = element('ul', { className: 'tool-files' });
  private stage = element('div', { className: 'tool-stage' });
  private caption = element('p', { className: 'tool-caption', role: 'status' });
  private panel = element('div', { className: 'tool-options' });
  private result = element('p', { className: 'tool-result', role: 'status' });
  private save = button('', () => void this.saveAll(), { className: 'primary tool-save' });
  private folder = element('p', { className: 'side-note' });

  constructor(host: HTMLElement) {
    this.host = host;
    onImagesAdded((files) => this.open && this.add(files));
    const back = button('돌아가기', () => void this.close(), { className: 'tool-back' });
    back.dataset.icon = 'previous';
    const add = (label: string, folder: boolean) => button(label, () => void pickImages(folder).catch(console.error));
    host.append(
      element('header', {}, back, this.tabs),
      element(
        'div',
        { className: 'tool-body' },
        element('section', { ariaLabel: '사진 목록' }, element('div', { className: 'buttons' }, add('사진 추가', false), add('폴더 추가', true)), this.list),
        element('section', { className: 'tool-middle', ariaLabel: '미리보기' }, this.stage, this.caption),
        element(
          'section',
          { ariaLabel: '고르기' },
          this.panel,
          element(
            'div',
            { className: 'tool-finish' },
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

  private get saving(): boolean {
    return !!this.job;
  }

  get open(): boolean {
    return !this.host.hidden;
  }

  async show(tool: Tool, own: boolean): Promise<void> {
    this.host.hidden = false;
    this.entries = [];
    this.chosen = undefined;
    this.output = '';
    this.options = start();
    this.list.replaceChildren();
    this.result.replaceChildren();
    this.choose(tool);
    this.add(await openBench('photo', own));
  }

  async close(): Promise<void> {
    clearTimeout(this.timer);
    this.turn++;
    this.preview.stop();
    this.stopSaving();
    this.clearStage();
    this.host.hidden = true;
    this.onClose?.();
    await closeBench();
  }

  /** 파일을 읽거나 쓰기를 기다리는 중이어도 다음 사진으로 넘어가지 않는다. */
  private stopSaving(): void {
    this.job?.abort();
    this.job = undefined;
    this.saver.stop();
    this.panel.inert = false;
  }

  private add(files: ImageFile[]): void {
    for (const file of files) {
      const note = element('span', { className: 'recent-place' });
      const entry: Entry = { file, note, hidden: [], row: element('li') };
      note.textContent = this.noteFor(entry);
      const pick = button('', () => this.pick(entry), { title: `${file.folder}\\${file.name}` });
      pick.append(element('b', {}, file.name), note);
      entry.row.append(
        pick,
        button('×', () => this.remove(entry), { className: 'tool-remove', ariaLabel: `${file.name} 빼기`, title: '목록에서 빼기' }),
      );
      this.entries.push(entry);
      this.list.append(entry.row);
    }
    if (!this.chosen && this.entries.length) this.pick(this.entries[0]);
    else this.refresh();
  }

  private remove(entry: Entry): void {
    if (this.saving) return;
    const index = this.entries.indexOf(entry);
    this.entries.splice(index, 1);
    entry.row.remove();
    void removeImage(entry.file.id).catch(console.error);
    if (this.chosen === entry) {
      this.chosen = undefined;
      const next = this.entries[Math.min(index, this.entries.length - 1)];
      if (next) return this.pick(next);
    }
    this.refresh();
  }

  private pick(entry: Entry): void {
    this.chosen = entry;
    for (const { row } of this.entries) row.classList.toggle('current', row === entry.row);
    this.refresh();
  }

  private choose(tool: Tool): void {
    this.tool = tool;
    this.tabs.replaceChildren(
      ...TOOLS.map((each) => {
        const tab = button(each.name, () => (this.result.replaceChildren(), this.choose(each.tool), this.labelNotes()), { role: 'tab', ariaSelected: String(each.tool === tool), disabled: this.saving });
        tab.dataset.icon = each.tool;
        return tab;
      }),
    );
    drawIcons(this.tabs);
    this.drawPanel();
    this.refresh();
  }

  private async pickOutput(): Promise<void> {
    this.output = (await chooseOutput().catch((error) => (console.error(error), null))) ?? this.output;
    this.refresh();
  }

  /** 고른 값이 바뀌면 미리보기를 새로 만든다. 끌고 있는 동안에는 기다린다. */
  private refresh(): void {
    this.folder.textContent = `저장할 곳: ${this.output || '원본과 같은 폴더'}`;
    this.labelSave();
    this.preview.stop();
    this.turn++;
    clearTimeout(this.timer);
    if (!this.chosen) {
      this.clearStage();
      const empty = element('div', { className: 'tool-empty' }, element('p', {}, '사진을 추가하거나 이 창에 끌어다 놓으세요. 폴더도 됩니다.'));
      empty.append(button('사진 추가', () => void pickImages(false).catch(console.error), { className: 'primary' }));
      this.stage.append(empty);
      this.caption.textContent = '';
      return;
    }
    this.timer = window.setTimeout(() => void this.drawPreview(this.chosen!), 200);
  }

  /** 원본 형식으로 저장할 수 없는 사진은 무엇으로 저장되는지 목록에서 미리 알려 준다. */
  private noteFor(entry: Entry): string {
    const { file } = entry;
    const own = file.name.split('.').pop()!.toLowerCase().replace(/^(jpeg|jfif)$/, 'jpg');
    const made = kindFor(own, this.outputFor().kind);
    return [bytes(file.size), own === made ? '' : `${made === 'webp' ? 'WebP' : made.toUpperCase()}로 저장`, this.partNote(entry)].filter(Boolean).join(' · ');
  }

  /** 여러 쪽인 사진은 쪽마다 저장한다. 자리를 정하는 도구는 첫 쪽만 보고 정하므로 첫 쪽만 저장한다. */
  private partNote({ moving, pages = 1 }: Entry): string {
    if (moving) return '첫 장면만 저장';
    if (pages < 2) return '';
    return this.pagesOf(pages) > 1 ? `${pages}쪽 모두 저장` : `${pages}쪽 중 첫 쪽만 저장`;
  }

  private pagesOf(pages = 1): number {
    return this.tool === 'crop' || this.tool === 'hide' ? 1 : pages;
  }

  private labelNotes(): void {
    for (const entry of this.entries) {
      entry.note.className = 'recent-place';
      entry.note.textContent = this.noteFor(entry);
    }
  }

  private labelSave(): void {
    const { length } = this.ready;
    this.save.textContent = this.saving ? '그만하기' : length > 1 ? `사진 ${length}장 저장` : '저장';
    this.save.disabled = !this.saving && (!length || !!this.problem());
  }

  /** 저장할 사진. 자를 곳이나 가릴 곳을 정하지 않은 사진은 뺀다. */
  private get ready(): Entry[] {
    if (this.tool === 'hide') return this.entries.filter(({ hidden }) => hidden.length);
    if (this.tool === 'crop' && !this.options.ratio) return this.entries.filter(({ crop }) => crop);
    return this.entries;
  }

  /** 저장할 수 없는 까닭. 없으면 빈 글 */
  private problem(): string {
    const o = this.options;
    if (this.tool === 'resize' && o.by === 'box' && !Number(o.width) && !Number(o.height)) return '가로나 세로를 적어 주세요.';
    if (this.tool === 'turn' && !o.turns && !o.flipX && !o.flipY) return '돌리거나 뒤집을 방향을 고르세요.';
    if (this.tool === 'mark' && !o.text.trim() && !o.image) return '넣을 글을 적거나 그림을 고르세요.';
    if (this.tool === 'tone' && o.brightness === 100 && o.contrast === 100 && o.saturation === 100) return '밝기나 색을 바꿔 보세요.';
    return '';
  }

  /** 사진마다 다르게 정한 자리까지 더한 할 일. 할 것이 없으면 까닭을 돌려준다. */
  private editFor(entry: Entry): Edit | string {
    const o = this.options;
    switch (this.tool) {
      case 'resize':
        return {
          resize:
            o.by === 'percent'
              ? { by: 'percent', percent: o.percent }
              : { by: 'box', width: Number(o.width) || undefined, height: Number(o.height) || undefined, keep: o.keep },
        };
      case 'crop': {
        const crop = entry.crop ?? (o.ratio && entry.size ? centered(o.ratio, entry.size) : undefined);
        return crop ? { crop } : '자를 곳을 정하지 않음';
      }
      case 'turn':
        return { turns: o.turns, flipX: o.flipX, flipY: o.flipY };
      case 'mark':
        return { mark: { text: o.text.trim(), image: o.image, size: o.size, color: o.color, opacity: o.opacity / 100, place: o.place } };
      case 'tone':
        return { tone: { brightness: o.brightness, contrast: o.contrast, saturation: o.saturation } };
      case 'hide':
        return entry.hidden.length ? { hide: { areas: entry.hidden, how: o.how } } : '가릴 곳을 정하지 않음';
      default:
        return {};
    }
  }

  private outputFor(): Output {
    const o = this.options;
    if (this.tool === 'convert') return { kind: o.convert, quality: 0.92 };
    const kind = o.kind || undefined;
    if (this.tool !== 'compress') return { kind, quality: 0.92 };
    const kb = Number(o.maxKb);
    return { kind, quality: o.level, squeeze: true, maxBytes: kb > 0 ? kb * 1024 : undefined };
  }

  private async load(entry: Entry, same = false): Promise<{ blob: Blob; kind: ImageKind }> {
    const data = await readImage(entry.file.id, same).catch((error) => {
      if (error === CHANGED) throw new DocumentError('미리 본 뒤 내용이 바뀜. 눌러서 다시 확인해 주세요', '');
      console.error(error);
      throw new DocumentError('사진을 읽을 수 없습니다', '파일이 옮겨졌거나 읽을 권한이 없습니다.');
    });
    const seen = new Uint8Array(data);
    const kind = detectImage(seen);
    if (!kind) throw new DocumentError('사진이 아닙니다', '');
    entry.moving = isMoving(seen, kind);
    entry.pages = kind === 'tiff' ? tiffPages(data) : 1;
    return { blob: new Blob([data]), kind };
  }

  private clearStage(): void {
    for (const url of this.urls) URL.revokeObjectURL(url);
    this.urls = [];
    this.stage.replaceChildren();
  }

  private picture(blob: Blob): HTMLImageElement {
    const url = URL.createObjectURL(blob);
    this.urls.push(url);
    return element('img', { src: url, alt: '', draggable: false });
  }

  private async drawPreview(entry: Entry): Promise<void> {
    const { tool, turn } = this;
    this.caption.textContent = '미리보기를 만드는 중…';
    try {
      const { blob, kind } = await this.load(entry);
      if (turn !== this.turn) return;
      if (entry.note.className === 'recent-place') entry.note.textContent = this.noteFor(entry);
      const placing = tool === 'crop' || tool === 'hide';
      const problem = this.problem();
      const edit = placing || problem ? {} : this.editFor(entry);
      if (typeof edit === 'string') return;
      // 자리를 정하는 도구는 원본을 보여 주고 그 위에 네모를 그린다.
      const output = placing || problem ? { kind: 'webp' as const, quality: 0.85 } : this.outputFor();
      const made = await this.preview.run(blob, kind, edit, output);
      if (turn !== this.turn) return;
      if ('problem' in made) throw new DocumentError(made.problem, '');
      const image = this.picture(made.blob);
      await image.decode();
      if (turn !== this.turn) return URL.revokeObjectURL(image.src);
      this.clearStageBut(image);
      if (placing) {
        entry.size = { width: made.width, height: made.height };
        this.stage.replaceChildren(this.frame(image, entry));
        this.captionAreas(entry);
      } else {
        this.stage.replaceChildren(image);
        this.caption.textContent = problem || this.describe(entry, made);
      }
    } catch (error) {
      if (turn !== this.turn) return;
      if (!(error instanceof DocumentError)) console.error(error);
      this.clearStage();
      this.caption.textContent = error instanceof DocumentError ? [error.title, error.message].filter(Boolean).join('. ') : '미리보기를 만들지 못했습니다.';
    }
  }

  private clearStageBut(image: HTMLImageElement): void {
    for (const url of this.urls) if (url !== image.src) URL.revokeObjectURL(url);
    this.urls = [image.src];
  }

  private describe(entry: Entry, made: Extract<Answer, { blob: Blob }>): string {
    const { size } = entry.file;
    const less = this.tool === 'compress' ? (made.blob.size < size ? ` (${Math.round((1 - made.blob.size / size) * 100)}% 줄어듦)` : ' (더 줄지 않음)') : '';
    return `${made.width} × ${made.height} · ${made.kind.toUpperCase()} · ${bytes(size)} → ${bytes(made.blob.size)}${less}${this.partNote(entry) && ` · ${this.partNote(entry)}`}`;
  }

  /** 그림과 똑같은 크기의 틀에 네모 그리는 판을 덮는다. */
  private frame(image: HTMLImageElement, entry: Entry): HTMLElement {
    const areas = (this.areas = new Areas(this.tool === 'hide'));
    areas.box.dataset.look = this.tool === 'crop' ? 'crop' : this.options.how;
    this.applyRatio(entry);
    areas.onChange = () => {
      if (this.tool === 'crop') entry.crop = areas.rects[0];
      else entry.hidden = areas.rects;
      this.captionAreas(entry);
    };
    return element('div', { className: 'tool-frame' }, image, areas.box);
  }

  /** 비율은 픽셀로 정하지만 네모는 사진에 대한 비율로 적으므로 바꿔 준다. */
  private applyRatio(entry: Entry): void {
    if (!this.areas || !entry.size) return;
    const { ratio } = this.options;
    if (this.tool === 'hide') return this.areas.set(entry.hidden);
    this.areas.ratio = ratio && (ratio * entry.size.height) / entry.size.width;
    const crop = entry.crop ?? (ratio && centered(ratio, entry.size));
    this.areas.set(crop ? [crop] : []);
  }

  private captionAreas(entry: Entry): void {
    this.labelSave();
    if (this.tool === 'hide') {
      const { length } = entry.hidden;
      this.caption.textContent = length ? `가릴 곳 ${length}곳. 네모를 고르고 Delete를 누르면 지워집니다.` : '사진 위를 끌어 가릴 곳을 그리세요.';
      return;
    }
    const [crop] = this.areas?.rects ?? [];
    this.caption.textContent =
      crop && entry.size
        ? `남길 크기 ${Math.round(crop.w * entry.size.width)} × ${Math.round(crop.h * entry.size.height)}`
        : '사진 위를 끌어 남길 곳을 그리세요.';
  }

  /** 한 장이 실패해도 나머지는 이어서 하고, 실패한 사진에는 까닭을 남긴다. */
  private async saveAll(): Promise<void> {
    if (this.job) return this.job.abort(), this.saver.stop();
    const job = (this.job = new AbortController());
    this.panel.inert = true;
    this.choose(this.tool);
    const output = this.outputFor();
    let saved = 0;
    let partly = 0;
    let skipped = 0;
    let firstOnly = 0;
    const entries = this.ready;
    const { length } = entries;
    this.labelNotes();
    for (const [i, entry] of entries.entries()) {
      if (job.signal.aborted) break;
      this.result.textContent = `${length}장 중 ${i + 1}번째를 처리하는 중…`;
      try {
        entry.note.textContent = await this.saveOne(entry, output, job.signal);
        entry.note.classList.add('done');
        saved++;
        if (entry.moving || this.pagesOf(entry.pages) < (entry.pages ?? 1)) firstOnly++;
      } catch (error) {
        const part = error instanceof PartSaved;
        if (part) partly++;
        else if (job.signal.aborted) break;
        if (!(error instanceof DocumentError)) console.error(error);
        entry.note.textContent = error instanceof DocumentError ? error.title : '저장하지 못함';
        entry.note.classList.add('failed');
        if (!part) skipped++;
      }
    }
    // 그사이 도구를 닫았다. 다시 열려 있더라도 그 화면은 이 저장과 상관없다.
    if (this.job !== job) return;
    const stopped = job.signal.aborted;
    this.stopSaving();
    this.choose(this.tool);
    const parts = saved ? [`${saved}장을 새 파일로 저장했습니다.`] : partly ? [] : ['저장한 사진이 없습니다.'];
    if (partly) parts.push(`${partly}장은 여러 쪽 가운데 일부만 저장했습니다.`);
    if (skipped) parts.push(`${skipped}장은 저장하지 않았습니다. 까닭은 목록에 적었습니다.`);
    if (firstOnly) parts.push(`움직이거나 여러 쪽인 사진 ${firstOnly}장은 첫 장면이나 첫 쪽만 저장했습니다.`);
    if (stopped) parts.push('나머지는 그만두었습니다.');
    this.result.replaceChildren(parts.join(' '));
    if (saved || partly) this.result.append(' ', button('폴더에서 보기', () => void showSaved().catch(console.error)));
  }

  private async saveOne(entry: Entry, output: Output, signal: AbortSignal): Promise<string> {
    const { blob, kind } = await this.load(entry, true);
    signal.throwIfAborted();
    if (this.tool === 'crop' && !entry.crop && this.options.ratio && !entry.size) {
      // 한 번도 보여 주지 않은 사진은 크기를 모른다.
      const seen = await this.saver.run(blob, kind, {}, { kind: 'jpg', quality: 0.3 });
      if ('width' in seen) entry.size = seen;
      signal.throwIfAborted();
    }
    const edit = this.editFor(entry);
    if (typeof edit === 'string') throw new DocumentError(edit, '');
    const count = this.pagesOf(entry.pages);
    if (count > 1) return this.savePages(entry, blob, kind, edit, output, count, signal);
    const made = await this.saver.run(blob, kind, edit, output);
    if ('problem' in made) throw new DocumentError(made.problem, '');
    // 압축했는데 도리어 커지면 남길 까닭이 없다.
    if (this.tool === 'compress' && made.blob.size >= entry.file.size && made.kind === kindFor(kind, undefined)) {
      throw new DocumentError('이미 충분히 작아 저장하지 않음', '');
    }
    const name = await this.write(entry, made, signal);
    return [name, bytes(made.blob.size), this.partNote(entry)].filter(Boolean).join(' · ');
  }

  private async savePages(entry: Entry, blob: Blob, kind: ImageKind, edit: Edit, output: Output, count: number, signal: AbortSignal): Promise<string> {
    const folder = count > MANY ? await startBatch(entry.file.id, this.tool).catch((error) => (console.error(error), failSaving())) : '';
    let first = '';
    let page = 0;
    try {
      for (; page < count; page++) {
        const made = await this.saver.run(blob, kind, edit, output, page);
        if ('problem' in made) throw new DocumentError(`${page + 1}쪽: ${made.problem}`, '');
        const name = await this.write(entry, made, signal, page + 1);
        first ||= name;
      }
    } catch (error) {
      if (!page) throw error;
      const why = signal.aborted ? '그만둠' : error instanceof DocumentError ? error.title : (console.error(error), '저장하지 못함');
      throw new PartSaved(`${count}쪽 중 앞의 ${page}쪽만 저장함 · ${why}`, '');
    } finally {
      if (folder) await endBatch().catch(console.error);
    }
    return folder ? `새 폴더 ${folder}에 ${count}쪽` : `${first} 등 ${count}쪽`;
  }

  private async write(entry: Entry, made: Extract<Answer, { blob: Blob }>, signal: AbortSignal, page?: number): Promise<string> {
    const data = await made.blob.arrayBuffer();
    signal.throwIfAborted();
    return saveImage(entry.file.id, this.tool, made.kind, data, page ? { page: String(page) } : {}).catch((error) => {
      console.error(error);
      return failSaving();
    });
  }

  private drawPanel(): void {
    const o = this.options;
    const parts: Node[] = [];
    const redraw = () => (this.drawPanel(), change());
    const change = () => (this.labelNotes(), this.refresh());

    const label = (text: string, ...inside: Node[]) => element('label', { className: 'tool-field' }, element('span', {}, text), ...inside);
    const slider = (text: string, key: 'percent' | 'size' | 'opacity' | 'brightness' | 'contrast' | 'saturation', min: number, max: number) => {
      const shown = element('output', {}, `${o[key]}%`);
      const input = element('input', { type: 'range', min: String(min), max: String(max), value: String(o[key]) });
      input.oninput = () => {
        o[key] = Number(input.value);
        shown.textContent = `${input.value}%`;
        change();
      };
      return element('label', { className: 'tool-field slider' }, element('span', {}, text, shown), input);
    };
    const number = (text: string, key: 'width' | 'height' | 'maxKb', unit: string) => {
      const input = element('input', { type: 'text', inputMode: 'numeric', value: o[key], placeholder: key === 'maxKb' ? '정하지 않음' : '자동' });
      input.oninput = () => {
        input.value = o[key] = input.value.replace(/\D/g, '').slice(0, 6);
        change();
      };
      return label(text, input, element('small', {}, unit));
    };
    const pills = <T>(name: string, items: [string, T][], now: T, set: (value: T) => void) =>
      element(
        'div',
        { className: 'tool-pills', role: 'group', ariaLabel: name },
        ...items.map(([text, value]) => button(text, () => (set(value), redraw()), { ariaPressed: String(value === now) })),
      );
    const heading = (text: string) => element('h3', {}, text);
    const note = (text: string) => element('p', { className: 'side-note' }, text);

    switch (this.tool) {
      case 'resize':
        parts.push(pills<'percent' | 'box'>('방법', [['비율로', 'percent'], ['픽셀로', 'box']], o.by, (value) => (o.by = value)));
        if (o.by === 'percent') {
          parts.push(slider('크기', 'percent', 5, 200));
        } else {
          const keep = element('input', { type: 'checkbox', checked: o.keep });
          keep.onchange = () => ((o.keep = keep.checked), change());
          parts.push(
            number('가로', 'width', 'px'),
            number('세로', 'height', 'px'),
            element('label', { className: 'setting check' }, keep, '가로세로 비율 지키기'),
            note(o.keep ? '하나만 적어도 됩니다. 둘 다 적으면 그 안에 들어가게 맞춥니다.' : '비율이 다르면 사진이 찌그러집니다.'),
          );
        }
        break;
      case 'compress':
        parts.push(
          pills('정도', LEVELS, o.level, (value) => (o.level = value)),
          number('최대 용량', 'maxKb', 'KB'),
          note('최대 용량을 적으면 그 아래로 내려갈 때까지 화질과 크기를 줄입니다. 1MB는 1024KB입니다.'),
        );
        break;
      case 'convert':
        parts.push(
          pills<Kind>('바꿀 형식', [['JPG', 'jpg'], ['PNG', 'png'], ['WebP', 'webp']], o.convert, (value) => (o.convert = value)),
          note(
            { jpg: '사진에 알맞고 어디서나 열립니다. 투명한 곳은 흰색이 됩니다.', png: '화질이 그대로이고 투명한 곳을 지킵니다. 사진은 용량이 커집니다.', webp: 'JPG보다 작습니다. 오래된 프로그램에서는 열리지 않을 수 있습니다.' }[o.convert],
          ),
        );
        break;
      case 'crop':
        parts.push(
          pills('모양', RATIOS, o.ratio, (value) => {
            o.ratio = value;
            for (const entry of this.entries) entry.crop = undefined;
          }),
          note('비율을 고르면 모든 사진을 가운데에서 자릅니다. 네모를 끌면 그 사진만 따로 정합니다.'),
        );
        break;
      case 'turn': {
        const turn = (by: number) => () => ((o.turns = (o.turns + by) % 4), change());
        const flip = (key: 'flipX' | 'flipY') => () => ((o[key] = !o[key]), redraw());
        parts.push(
          element('div', { className: 'tool-pills' }, button('왼쪽으로 90도', turn(3)), button('오른쪽으로 90도', turn(1))),
          element(
            'div',
            { className: 'tool-pills' },
            button('좌우 뒤집기', flip('flipX'), { ariaPressed: String(o.flipX) }),
            button('위아래 뒤집기', flip('flipY'), { ariaPressed: String(o.flipY) }),
          ),
          note('목록의 모든 사진을 똑같이 돌립니다.'),
        );
        break;
      }
      case 'mark': {
        const text = element('input', { type: 'text', value: o.text, placeholder: '예: 대외비', maxLength: 60 });
        text.oninput = () => ((o.text = text.value), change());
        const color = element('input', { type: 'color', value: o.color });
        color.oninput = () => ((o.color = color.value), change());
        const image = element('input', { type: 'file', accept: 'image/*', hidden: true });
        image.onchange = () => ((o.image = image.files?.[0]), redraw());
        parts.push(
          ...(o.image
            ? [button('그림 빼고 글 넣기', () => ((o.image = undefined), redraw()))]
            : [label('넣을 글', text), label('글자 색', color), image, button('글 대신 그림 넣기', () => image.click())]),
          slider('크기', 'size', 2, 40),
          slider('진하기', 'opacity', 5, 100),
          heading('자리'),
          element(
            'div',
            { className: 'tool-places', role: 'group', ariaLabel: '자리' },
            ...PLACES.map((name, i) => button('', () => ((o.place = i), redraw()), { ariaLabel: name, title: name, ariaPressed: String(o.place === i) })),
          ),
          pills('되풀이', [['전체에 되풀이', 'tile' as const]], o.place, () => (o.place = 'tile')),
        );
        break;
      }
      case 'tone':
        parts.push(
          slider('밝기', 'brightness', 30, 200),
          slider('대비', 'contrast', 30, 200),
          slider('색 진하기', 'saturation', 0, 200),
          button('처음 값으로', () => (Object.assign(o, { brightness: 100, contrast: 100, saturation: 100 }), redraw())),
        );
        break;
      case 'hide':
        parts.push(
          pills<'blur' | 'fill'>('방법', [['흐리게', 'blur'], ['검게', 'fill']], o.how, (value) => (o.how = value)),
          note('가린 곳은 새 파일에서 되살릴 수 없습니다. 사진마다 따로 그려 주세요.'),
        );
        break;
    }
    if (this.tool !== 'convert') {
      parts.push(
        heading('저장할 형식'),
        pills<Kind | ''>('저장할 형식', [['원본대로', ''], ['JPG', 'jpg'], ['PNG', 'png'], ['WebP', 'webp']], o.kind, (value) => (o.kind = value)),
      );
    }
    const { name, what } = TOOLS.find(({ tool }) => tool === this.tool)!;
    this.panel.replaceChildren(
      element('h2', {}, name),
      note(`${what}. 원본은 그대로 두고 새 파일을 만들며, 촬영 위치 같은 정보는 새 파일에 남지 않습니다.`),
      ...parts,
    );
  }
}

function tiffPages(data: ArrayBuffer): number {
  try {
    return new Tiff(data).count;
  } catch {
    return 1; // 읽지 못하는 까닭은 일꾼이 알려 준다
  }
}
