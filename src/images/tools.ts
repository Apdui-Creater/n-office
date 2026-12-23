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
import { covered } from '../ai/photo.ts';
import { Finder, grow, tooBig } from '../ai/helper.ts';
import { check, heading, imagePick, labelled, note, pills as pillRow, places, slider as slide, textField } from '../fields.ts';
import { restore, stepsPanel, type Task } from '../tasks.ts';
import { Areas } from './areas.ts';
import { bytes, centered, joined, kindFor, type Edit, type Join, type Kind, type Output, type Rect, type Size, type Tool } from './edit.ts';
import type { Answer } from './edit.worker.ts';
import { Tiff } from './tiff.ts';
import { Editor, ready } from './worker.ts';

export const TOOLS: { tool: Tool; name: string; what: string }[] = [
  { tool: 'resize', name: '크기 조절', what: '가로세로를 줄이거나 늘립니다' },
  { tool: 'compress', name: '압축', what: '용량을 줄입니다' },
  { tool: 'convert', name: '형식 변환', what: 'JPG, PNG, WebP로 바꿉니다' },
  { tool: 'crop', name: '자르기', what: '필요한 부분만 남깁니다' },
  { tool: 'turn', name: '돌리기', what: '돌리거나 뒤집습니다' },
  { tool: 'mark', name: '워터마크', what: '글이나 그림을 넣습니다' },
  { tool: 'tone', name: '사진 보정', what: '밝기와 색을 고칩니다' },
  { tool: 'hide', name: '가리기', what: '얼굴이나 번호를 가립니다' },
  { tool: 'pad', name: '여백 넣기', what: '둘레에 여백을 넣거나 정사각형으로 맞춥니다' },
  { tool: 'cut', name: '배경 제거', what: '사람이나 물건만 남기고 배경을 지웁니다' },
  { tool: 'grow', name: '확대', what: '작은 사진을 또렷하게 늘립니다' },
  { tool: 'join', name: '이어 붙이기', what: '여러 장을 한 장으로 잇습니다' },
  { tool: 'steps', name: '여러 단계', what: '여러 가지를 한 번에 하고, 자주 쓰는 작업으로 저장합니다' },
];

const RATIOS: [name: string, ratio: number | undefined][] = [
  ['자유롭게', undefined],
  ['1:1', 1],
  ['4:3', 4 / 3],
  ['3:4', 3 / 4],
  ['16:9', 16 / 9],
  ['9:16', 9 / 16],
];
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
  pad: 5,
  padColor: '#ffffff',
  square: false,
  fine: true,
  /** 배경을 지운 자리를 칠할지 */
  paint: false,
  cutColor: '#ffffff',
  times: 2 as 2 | 4,
  way: 'down' as Join['way'],
  gap: 0,
  gapColor: '#ffffff',
});

/** 여러 단계로 할 수 있는 것. 하는 차례대로 적는다. 사진마다 자리를 그려야 하는 가리기와 오래 걸리는 것은 뺀다. */
const STEPS = ['turn', 'crop', 'resize', 'tone', 'pad', 'mark', 'convert', 'compress'] as const satisfies Tool[];
const KIND_NAMES: Record<Kind, string> = { jpg: 'JPG', png: 'PNG', webp: 'WebP' };
/** 한 장으로 이을 수 있는 사진 수 */
const MOST = 100;

interface Entry {
  file: ImageFile;
  row: HTMLElement;
  note: HTMLElement;
  crop?: Rect;
  hidden: Rect[];
  /** 남길 곳을 찾은 것. of 는 어느 내용에서 어떻게 찾았는지다. */
  cut?: { of: string; mask: Promise<ImageBitmap | null>; done?: boolean };
  /** 움직이는 사진이라 첫 장면만 저장된다. */
  moving?: boolean;
  /** 여러 페이지인 TIFF 의 페이지 수. 읽기 전에는 모른다. */
  pages?: number;
  /** 자를 자리를 정하는 데 쓴다. 한 번이라도 보여 준 사진에만 있다. */
  size?: Size;
  /** 이어 붙인 모습을 보여 줄 작은 그림과 원래 크기 */
  small?: Promise<{ blob: Blob; size: Size }>;
}

/** 여러 페이지인 사진을 앞의 몇 페이지만 저장하고 끝났다. */
class PartSaved extends DocumentError {}

const failSaving = (): never => {
  throw new DocumentError('이 폴더에 저장할 수 없음', '');
};

/** 사진 도구 화면. 왼쪽에 사진 목록, 가운데에 미리보기, 오른쪽에 고를 것이 있다. */
export class Tools {
  private host: HTMLElement;
  private tool: Tool = 'resize';
  private options = start();
  /** '여러 단계'에서 고른 것 */
  private steps = new Set<string>();
  private entries: Entry[] = [];
  private chosen: Entry | undefined;
  /** 미리보기와 저장은 일꾼을 따로 둔다. 값을 바꿀 때마다 앞 미리보기는 그만둔다. */
  private preview = new Editor();
  private saver = new Editor();
  private shrinker = new Editor();
  private finder = new Finder();
  /** 하고 있는 저장. 그만두거나 도구를 닫으면 끊는다. */
  private job: AbortController | undefined;
  /** 새 미리보기를 시작할 때마다 는다. 앞서 시작한 것은 버린다. */
  private turn = 0;
  private timer: number | undefined;
  private output = '';
  private urls: string[] = [];
  private areas: Areas | undefined;
  /** 가릴 곳을 그리는 판에 올라 있는 사진 */
  private framed: Entry | undefined;
  onClose?: () => void;

  private tabs = element('div', { className: 'tool-tabs', role: 'tablist', ariaLabel: '사진 도구' });
  private list = element('ul', { className: 'tool-files' });
  private stage = element('div', { className: 'tool-stage' });
  private caption = element('p', { className: 'tool-caption', role: 'status' });
  private before = button('처리 전 보기', () => undefined, { className: 'tool-before', hidden: true });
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
        element('section', { className: 'tool-middle', ariaLabel: '미리보기' }, this.stage, this.caption, this.before),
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

  async show(tool: Tool, own: boolean, task?: Task): Promise<void> {
    this.host.hidden = false;
    this.entries = [];
    this.chosen = undefined;
    this.output = '';
    this.options = start();
    this.steps.clear();
    if (task) this.use(task);
    this.list.replaceChildren();
    this.result.replaceChildren();
    this.choose(tool);
    this.add(await openBench('photo', own));
  }

  /** 저장해 둔 작업의 단계와 값을 불러온다. */
  private use(task: Task): void {
    this.options = restore(start(), task.options);
    this.steps = new Set(task.steps);
  }

  async close(): Promise<void> {
    clearTimeout(this.timer);
    this.turn++;
    this.preview.stop();
    this.shrinker.stop();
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
    this.finder.stop();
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
    if (tool !== this.tool) this.finder.stop();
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
      this.before.hidden = true;
      return;
    }
    this.timer = window.setTimeout(() => void this.drawPreview(this.chosen!), 200);
  }

  /** 원본 형식으로 저장할 수 없는 사진은 무엇으로 저장되는지 목록에서 미리 알려 준다. */
  private noteFor(entry: Entry): string {
    const { file } = entry;
    if (this.tool === 'join') return [bytes(file.size), entry.moving ? '첫 장면만' : (entry.pages ?? 1) > 1 ? '첫 페이지만' : ''].filter(Boolean).join(' · ');
    const own = file.name.split('.').pop()!.toLowerCase().replace(/^(jpeg|jfif)$/, 'jpg');
    const made = kindFor(own, this.outputFor().kind);
    return [bytes(file.size), own === made ? '' : `${made === 'webp' ? 'WebP' : made.toUpperCase()}로 저장`, this.partNote(entry), this.tool === 'hide' && entry.hidden.length ? `가릴 곳 ${entry.hidden.length}곳` : ''].filter(Boolean).join(' · ');
  }

  /** 여러 페이지인 사진은 페이지마다 저장한다. 자리를 정하는 도구는 첫 페이지만 보고 정하므로 첫 페이지만 저장한다. */
  private partNote({ moving, pages = 1 }: Entry): string {
    if (moving) return '첫 장면만 저장';
    if (pages < 2) return '';
    return this.pagesOf(pages) > 1 ? `${pages}페이지 모두 저장` : `${pages}페이지 중 첫 페이지만 저장`;
  }

  private pagesOf(pages = 1): number {
    return ['hide', 'join', 'cut', 'grow'].includes(this.tool) || (this.tool === 'crop' && !this.options.ratio) ? 1 : pages;
  }

  private labelNotes(): void {
    for (const entry of this.entries) {
      entry.note.className = 'recent-place';
      entry.note.textContent = this.noteFor(entry);
    }
  }

  private labelSave(): void {
    const { length } = this.ready;
    this.save.textContent = this.saving ? '그만하기' : this.tool === 'join' ? '한 장으로 저장' : length > 1 ? `사진 ${length}장 저장` : '저장';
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
    if (this.tool === 'join') return this.entries.length < 2 ? '이을 사진을 두 장 이상 추가하세요.' : this.entries.length > MOST ? `한 번에 ${MOST}장까지 이을 수 있습니다.` : '';
    if (this.tool !== 'steps') return this.troubleOf(this.tool);
    return this.doing.length ? (this.doing.map((tool) => this.troubleOf(tool)).find(Boolean) ?? '') : '할 단계를 고르세요.';
  }

  private troubleOf(tool: Tool): string {
    const o = this.options;
    if (tool === 'resize' && o.by === 'box' && !Number(o.width) && !Number(o.height)) return '가로나 세로를 적어 주세요.';
    if (tool === 'turn' && !o.turns && !o.flipX && !o.flipY) return '돌리거나 뒤집을 방향을 고르세요.';
    if (tool === 'mark' && !o.text.trim() && !o.image) return '넣을 글을 적거나 그림을 고르세요.';
    if (tool === 'tone' && o.brightness === 100 && o.contrast === 100 && o.saturation === 100) return '밝기나 색을 바꿔 보세요.';
    if (tool === 'pad' && !o.pad && !o.square) return '여백을 넣거나 정사각형으로 맞춰 보세요.';
    if (tool === 'crop' && this.tool === 'steps' && !o.ratio) return '자를 비율을 고르세요.';
    return '';
  }

  /** 여러 단계 칸에 적을 짧은 설명 */
  private summaryOf(tool: (typeof STEPS)[number]): string {
    const o = this.options;
    switch (tool) {
      case 'turn':
        return [o.turns && `오른쪽으로 ${o.turns * 90}도`, o.flipX && '좌우 뒤집기', o.flipY && '위아래 뒤집기'].filter(Boolean).join(', ');
      case 'crop':
        return `가운데를 ${RATIOS.find(([, ratio]) => ratio === o.ratio)?.[0]}로`;
      case 'resize':
        return o.by === 'percent' ? `${o.percent}%로` : [o.width && `가로 ${o.width}px`, o.height && `세로 ${o.height}px`].filter(Boolean).join(', ');
      case 'tone':
        return `밝기 ${o.brightness}%, 대비 ${o.contrast}%, 색 ${o.saturation}%`;
      case 'pad':
        return [o.pad && `둘레 ${o.pad}%`, o.square && '정사각형'].filter(Boolean).join(', ');
      case 'mark':
        return o.image ? '고른 그림' : `"${o.text.trim()}"`;
      case 'convert':
        return `${KIND_NAMES[o.convert]}로`;
      case 'compress':
        return [LEVELS.find(([, level]) => level === o.level)?.[0], Number(o.maxKb) && `${o.maxKb}KB까지`].filter(Boolean).join(', ');
    }
  }

  /** 지금 도구가 사진에 하는 일. 하는 차례대로 */
  private get doing(): Tool[] {
    return this.tool === 'steps' ? STEPS.filter((step) => this.steps.has(step)) : [this.tool];
  }

  /** 사진마다 다르게 정한 자리까지 더한 할 일. 할 것이 없으면 까닭을 돌려준다. */
  private editFor(entry: Entry): Edit | string {
    const edit: Edit = {};
    for (const tool of this.doing) {
      const part = this.partFor(tool, entry);
      if (typeof part === 'string') return part;
      Object.assign(edit, part);
    }
    return edit;
  }

  private partFor(tool: Tool, entry: Entry): Edit | string {
    const o = this.options;
    switch (tool) {
      case 'resize':
        return {
          resize:
            o.by === 'percent'
              ? { by: 'percent', percent: o.percent }
              : { by: 'box', width: Number(o.width) || undefined, height: Number(o.height) || undefined, keep: o.keep },
        };
      case 'crop': {
        // 손으로 그린 자리는 돌리기 전의 사진에 맞춘 것이라 여러 단계에서는 쓰지 않는다.
        const crop = (this.tool === 'crop' && entry.crop) || o.ratio;
        return crop ? { crop } : '자를 곳을 정하지 않음';
      }
      case 'turn':
        return { turns: o.turns, flipX: o.flipX, flipY: o.flipY };
      case 'mark':
        return { mark: { text: o.text.trim(), image: o.image, size: o.size, color: o.color, opacity: o.opacity / 100, place: o.place } };
      case 'tone':
        return { tone: { brightness: o.brightness, contrast: o.contrast, saturation: o.saturation } };
      case 'pad':
        return { pad: { percent: o.pad, color: o.padColor, square: o.square } };
      case 'hide':
        return entry.hidden.length ? { hide: { areas: entry.hidden, how: o.how } } : '가릴 곳을 정하지 않음';
      default:
        return {};
    }
  }

  private outputFor(): Output {
    const o = this.options;
    const { doing } = this;
    const kind = doing.includes('convert') ? o.convert : o.kind || undefined;
    // 지운 배경을 투명하게 두려면 JPG 로는 저장할 수 없다.
    if (this.tool === 'cut' && !o.paint) return { kind: kind === 'webp' ? 'webp' : 'png', quality: 0.92 };
    if (!doing.includes('compress')) return { kind, quality: 0.92 };
    const kb = Number(o.maxKb);
    return { kind, quality: o.level, squeeze: true, maxBytes: kb > 0 ? kb * 1024 : undefined };
  }

  private async load(entry: Entry, same = false): Promise<{ blob: Blob; kind: ImageKind }> {
    const data = await readImage(entry.file.id, same).catch((error) => {
      if (error === CHANGED) {
        // 이어 붙인 모습은 저장이 끝나면 다시 그리므로, 작은 그림만 버리면 바뀐 내용이 보인다.
        entry.small = undefined;
        throw new DocumentError(
          this.tool === 'join' ? `${entry.file.name}의 내용이 미리 본 뒤 바뀌어 다시 그렸습니다. 확인하고 저장해 주세요` : '미리 본 뒤 내용이 바뀜. 눌러서 다시 확인해 주세요',
          '',
        );
      }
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

  /** 남길 곳을 찾는다. 색만 바꾸거나 다시 보여 줄 때는 앞서 찾은 것을 쓴다. 기다려야 하면 waiting 을 부른다. */
  private async cutOf(entry: Entry, blob: Blob, kind: ImageKind, waiting?: () => Promise<void>): Promise<Edit> {
    const { fine, paint, cutColor } = this.options;
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
    const of = `${digest} ${fine}`;
    if (entry.cut?.of !== of) {
      const wanted = () => this.tool === 'cut' && this.options.fine === fine && (this.saving || this.chosen === entry);
      const mask = ready(blob, kind).then((source) => this.finder.cut({ source, from: kind }, fine, wanted));
      const made: Entry['cut'] = (entry.cut = { of, mask });
      mask.then(
        () => (made.done = true),
        () => entry.cut === made && (entry.cut = undefined),
      );
    }
    const { cut } = entry;
    if (!cut.done) await waiting?.();
    const mask = await cut.mask;
    if (!mask) throw new DocumentError('남길 것을 찾지 못함', '');
    return { cut: { mask, color: paint ? cutColor : undefined } };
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

  /** 이어 붙일 사진의 작은 그림. 고르는 값이 바뀌어도 다시 만들지 않는다. */
  private smallOf(entry: Entry): Promise<{ blob: Blob; size: Size }> {
    return (entry.small ??= (async () => {
      const { blob, kind } = await this.load(entry);
      const made = await this.shrinker.run(blob, kind, { resize: { by: 'box', width: 700, height: 700, keep: true } }, { kind: 'webp', quality: 0.85 });
      if ('problem' in made) throw new DocumentError(`${entry.file.name}: ${made.problem}`, '');
      if (entry.note.className === 'recent-place') entry.note.textContent = this.noteFor(entry);
      return { blob: made.blob, size: made.natural };
    })().catch((error) => {
      entry.small = undefined;
      throw error;
    }));
  }

  /** 이어 붙인 한 장. side 를 주면 작은 그림으로 빨리 만든다. */
  private async joinAll(editor: Editor, entries: Entry[], signal?: AbortSignal, side?: number): Promise<Extract<Answer, { blob: Blob }>> {
    const smalls: { blob: Blob; size: Size }[] = [];
    for (const entry of entries) smalls.push(await this.smallOf(entry));
    const { way, gap, gapColor } = this.options;
    const { spots, ...size } = joined(smalls.map((small) => small.size), { way, gap }, side);
    const parts: { blob: Blob; kind: ImageKind }[] = [];
    for (const [i, entry] of entries.entries()) {
      signal?.throwIfAborted();
      parts.push(side ? { blob: smalls[i].blob, kind: 'webp' } : await this.load(entry, true));
    }
    const made = await editor.join(parts, { spots, size, color: gapColor, output: side ? { kind: 'webp', quality: 0.9 } : this.outputFor() });
    if ('problem' in made) throw new DocumentError(made.problem, '');
    return made;
  }

  private async drawJoined(turn: number): Promise<void> {
    const problem = this.problem();
    if (problem) {
      this.clearStage();
      this.caption.textContent = problem;
      return;
    }
    const entries = [...this.entries];
    const made = await this.joinAll(this.preview, entries, undefined, 1600);
    const sizes = await Promise.all(entries.map((entry) => this.smallOf(entry)));
    const { width, height } = joined(sizes.map(({ size }) => size), this.options);
    if (turn !== this.turn) return;
    const image = this.picture(made.blob);
    await image.decode();
    if (turn !== this.turn) return URL.revokeObjectURL(image.src);
    this.clearStageBut(image);
    this.stage.replaceChildren(image);
    this.caption.textContent = `${entries.length}장 · ${width} × ${height}`;
  }

  private async drawPreview(entry: Entry): Promise<void> {
    const { tool, turn } = this;
    this.caption.textContent = '미리보기를 만드는 중…';
    this.before.hidden = true;
    try {
      if (tool === 'join') return await this.drawJoined(turn);
      const { blob, kind } = await this.load(entry);
      entry.small = undefined; // 그사이 바뀐 파일이면 크기도 다르다
      if (turn !== this.turn) return;
      if (entry.note.className === 'recent-place') entry.note.textContent = this.noteFor(entry);
      const placing = tool === 'crop' || tool === 'hide';
      const problem = this.problem();
      const edit = placing || problem ? {} : tool === 'cut' ? await this.cutOf(entry, blob, kind, () => this.showWaiting(blob, kind, turn)) : this.editFor(entry);
      if (typeof edit === 'string' || turn !== this.turn) return;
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
        this.caption.textContent = problem || (tool === 'grow' ? this.describeGrowth(made) : this.describe(entry, made));
        if (!problem && tool !== 'grow') this.offerBefore(blob, kind, image, turn);
      }
    } catch (error) {
      // 저장을 그만두면 함께 기다리던 미리보기도 끊긴다. 곧 다시 그린다.
      if (turn !== this.turn || (error as Error).name === 'AbortError') return;
      if (!(error instanceof DocumentError)) console.error(error);
      this.clearStage();
      this.caption.textContent = error instanceof DocumentError ? [error.title, error.message].filter(Boolean).join('. ') : '미리보기를 만들지 못했습니다.';
    }
  }

  /** 배경을 찾는 동안 원본을 보여 준다. */
  private async showWaiting(blob: Blob, kind: ImageKind, turn: number): Promise<void> {
    const made = await this.preview.run(blob, kind, { resize: { by: 'box', width: 1600, height: 1600, keep: true } }, { kind: 'webp', quality: 0.85 });
    if (turn !== this.turn) return;
    if ('problem' in made) throw new DocumentError(made.problem, '');
    const image = this.picture(made.blob);
    this.clearStageBut(image);
    this.stage.replaceChildren(image);
    this.caption.textContent = `배경을 찾는 중… ${this.options.fine ? '사진마다 10~30초 걸립니다.' : '몇 초 걸립니다.'}`;
  }

  /** 늘리는 데는 오래 걸리므로 미리 보여 주지 않는다. */
  private describeGrowth({ width, height }: Size): string {
    const { times } = this.options;
    return tooBig({ width, height }, 4) ? `${width} × ${height} · 이미 큰 사진이라 늘리지 않습니다.` : `${width} × ${height} → ${width * times} × ${height * times} · 늘린 모습은 저장한 파일에서 볼 수 있습니다.`;
  }

  /** 단추를 눌러 처리하기 전의 사진과 번갈아 본다. */
  private offerBefore(blob: Blob, kind: ImageKind, after: HTMLImageElement, turn: number): void {
    let original: HTMLImageElement | undefined;
    this.before.hidden = false;
    this.before.ariaPressed = 'false';
    this.before.onclick = async () => {
      const on = this.before.ariaPressed !== 'true';
      this.before.ariaPressed = String(on);
      if (on && !original) {
        // 브라우저가 바로 그리지 못하는 TIFF 만 바꿔서 보여 준다.
        const made = kind === 'tiff' ? await this.preview.run(blob, kind, {}, { kind: 'webp', quality: 0.9 }).catch(() => undefined) : { blob: kind === 'svg' ? new Blob([blob], { type: 'image/svg+xml' }) : blob };
        if (turn !== this.turn || !made || 'problem' in made) return;
        original = this.picture(made.blob);
        await original.decode().catch(console.error);
      }
      if (turn === this.turn) this.stage.replaceChildren(this.before.ariaPressed === 'true' ? original! : after);
    };
  }

  private clearStageBut(image: HTMLImageElement): void {
    for (const url of this.urls) if (url !== image.src) URL.revokeObjectURL(url);
    this.urls = [image.src];
  }

  private describe(entry: Entry, made: Extract<Answer, { blob: Blob }>): string {
    const { size } = entry.file;
    const less = this.doing.includes('compress') ? (made.blob.size < size ? ` (${Math.round((1 - made.blob.size / size) * 100)}% 줄어듦)` : ' (더 줄지 않음)') : '';
    return `${made.width} × ${made.height} · ${made.kind.toUpperCase()} · ${bytes(size)} → ${bytes(made.blob.size)}${less}${this.partNote(entry) && ` · ${this.partNote(entry)}`}`;
  }

  /** 그림과 똑같은 크기의 틀에 네모 그리는 판을 덮는다. */
  private frame(image: HTMLImageElement, entry: Entry): HTMLElement {
    // 도구를 바꾼 뒤에도 새 미리보기가 나올 때까지는 이 판이 남아 있다.
    const { tool } = this;
    const areas = (this.areas = new Areas(tool === 'hide'));
    this.framed = tool === 'hide' ? entry : undefined;
    areas.box.dataset.look = tool === 'crop' ? 'crop' : this.options.how;
    this.applyRatio(entry);
    areas.onChange = () => {
      if (tool === 'crop') entry.crop = areas.rects[0];
      else {
        entry.hidden = areas.rects;
        if (entry.note.className === 'recent-place') entry.note.textContent = this.noteFor(entry);
      }
      if (tool === this.tool) this.captionAreas(entry);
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
    if (this.job) return this.job.abort(), this.saver.stop(), this.finder.stop();
    const job = (this.job = new AbortController());
    this.panel.inert = true;
    this.choose(this.tool);
    const output = this.outputFor();
    if (this.tool === 'join') return this.saveJoined(job);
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
    if (partly) parts.push(`${partly}장은 여러 페이지 가운데 일부만 저장했습니다.`);
    if (skipped) parts.push(`${skipped}장은 저장하지 않았습니다. 까닭은 목록에 적었습니다.`);
    if (firstOnly) parts.push(`움직이거나 여러 페이지인 사진 ${firstOnly}장은 첫 장면이나 첫 페이지만 저장했습니다.`);
    if (stopped) parts.push('나머지는 그만두었습니다.');
    this.result.replaceChildren(parts.join(' '));
    if (saved || partly) this.result.append(' ', button('폴더에서 보기', () => void showSaved().catch(console.error)));
  }

  private async saveJoined(job: AbortController): Promise<void> {
    const { signal } = job;
    const entries = [...this.entries];
    this.result.textContent = `${entries.length}장을 잇는 중…`;
    let text = '저장하지 않았습니다.';
    let name = '';
    try {
      const made = await this.joinAll(this.saver, entries, signal);
      name = await this.write(entries[0], made, signal);
      const firstOnly = entries.filter(({ moving, pages = 1 }) => moving || pages > 1).length;
      text = `${name}로 저장했습니다. ${made.width} × ${made.height}, ${bytes(made.blob.size)}.${firstOnly ? ` 움직이거나 여러 페이지인 사진 ${firstOnly}장은 첫 장면이나 첫 페이지만 넣었습니다.` : ''}`;
    } catch (error) {
      if (!signal.aborted) {
        if (!(error instanceof DocumentError)) console.error(error);
        text += ` ${error instanceof DocumentError ? error.title : '사진이 너무 많거나 커서 잇지 못했습니다'}.`;
      }
    }
    if (this.job !== job) return;
    this.stopSaving();
    this.choose(this.tool);
    this.result.replaceChildren(text);
    if (name) this.result.append(' ', button('폴더에서 보기', () => void showSaved().catch(console.error)));
  }

  /** 고른 사진을 이을 차례에서 한 자리 옮긴다. */
  private shift(by: -1 | 1): void {
    const from = this.entries.indexOf(this.chosen!);
    const to = from + by;
    if (from < 0 || !this.entries[to]) return;
    [this.entries[from], this.entries[to]] = [this.entries[to], this.entries[from]];
    this.list.append(...this.entries.map(({ row }) => row));
    this.result.replaceChildren();
    this.refresh();
  }

  private async saveOne(entry: Entry, output: Output, signal: AbortSignal): Promise<string> {
    const { blob, kind } = await this.load(entry, true);
    signal.throwIfAborted();
    if (this.tool === 'grow') return this.saveGrown(entry, blob, kind, output, signal);
    const edit = this.tool === 'cut' ? await this.cutOf(entry, blob, kind) : this.editFor(entry);
    signal.throwIfAborted();
    if (typeof edit === 'string') throw new DocumentError(edit, '');
    const count = this.tool === 'crop' && entry.crop ? 1 : this.pagesOf(entry.pages);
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

  private async saveGrown(entry: Entry, blob: Blob, kind: ImageKind, output: Output, signal: AbortSignal): Promise<string> {
    const { times } = this.options;
    const began = this.result.textContent;
    const grown = await grow({ source: await ready(blob, kind), from: kind }, signal, (done) => {
      if (!signal.aborted) this.result.textContent = `${began} ${Math.round(done * 100)}%`;
    });
    const made = await this.saver.run(grown, kind, { resize: { by: 'percent', percent: (times / 4) * 100 } }, output);
    if ('problem' in made) throw new DocumentError(made.problem, '');
    const name = await this.write(entry, made, signal);
    return [name, `${made.width} × ${made.height}`, bytes(made.blob.size), this.partNote(entry)].filter(Boolean).join(' · ');
  }

  /** 목록의 모든 사진에서 얼굴을 찾아 가릴 곳에 더한다. 이미 그린 자리는 그대로 둔다. */
  private async findFaces(): Promise<void> {
    if (!this.entries.length) return;
    const job = (this.job = new AbortController());
    this.panel.inert = true;
    this.choose(this.tool);
    const entries = [...this.entries];
    let found = 0;
    let none = 0;
    let failed = 0;
    for (const [i, entry] of entries.entries()) {
      if (job.signal.aborted) break;
      this.result.textContent = `얼굴을 찾는 중… ${entries.length}장 중 ${i + 1}번째`;
      try {
        const { blob, kind } = await this.load(entry);
        const faces = await this.finder.faces({ source: await ready(blob, kind), from: kind });
        const fresh = faces.filter((face) => !covered(face, entry.hidden));
        // 판에 바로 올리지 않으면, 다시 그리기 전에 사용자가 그린 네모 하나가 찾은 얼굴을 모두 덮어쓴다.
        if (entry === this.framed) this.areas!.add(fresh);
        entry.hidden = entry === this.framed ? this.areas!.rects : [...entry.hidden, ...fresh];
        found += fresh.length;
        if (!faces.length) none++;
        entry.note.className = 'recent-place';
        entry.note.textContent = `${this.noteFor(entry)}${faces.length ? '' : ' · 얼굴을 찾지 못함'}`;
        if (entry === this.chosen) this.refresh();
      } catch (error) {
        if (job.signal.aborted) break;
        if (!(error instanceof DocumentError)) console.error(error);
        entry.note.textContent = error instanceof DocumentError ? error.title : '얼굴을 찾지 못함';
        entry.note.classList.add('failed');
        failed++;
      }
    }
    if (this.job !== job) return;
    const stopped = job.signal.aborted;
    this.stopSaving();
    this.choose(this.tool);
    this.result.textContent = [
      found
        ? `얼굴 ${found}곳에 네모를 그렸습니다. 놓치거나 잘못 찾은 곳이 있을 수 있으니 저장하기 전에 사진마다 확인해 주세요.`
        : stopped
          ? '얼굴 찾기를 그만두었습니다.'
          : '새로 찾은 얼굴이 없습니다. 있다면 직접 그려 주세요.',
      found && none && `${none}장에서는 얼굴을 찾지 못했습니다.`,
      failed && `${failed}장은 읽지 못했습니다.`,
      found && stopped && '나머지는 그만두었습니다.',
    ].filter(Boolean).join(' ');
  }

  private async savePages(entry: Entry, blob: Blob, kind: ImageKind, edit: Edit, output: Output, count: number, signal: AbortSignal): Promise<string> {
    const folder = count > MANY ? await startBatch(entry.file.id, this.tool).catch((error) => (console.error(error), failSaving())) : '';
    let first = '';
    let page = 0;
    try {
      for (; page < count; page++) {
        const made = await this.saver.run(blob, kind, edit, output, page);
        if ('problem' in made) throw new DocumentError(`${page + 1}페이지: ${made.problem}`, '');
        const name = await this.write(entry, made, signal, page + 1);
        first ||= name;
      }
    } catch (error) {
      if (!page) throw error;
      const why = signal.aborted ? '그만둠' : error instanceof DocumentError ? error.title : (console.error(error), '저장하지 못함');
      throw new PartSaved(`${count}페이지 중 앞의 ${page}페이지만 저장함 · ${why}`, '');
    } finally {
      if (folder) await endBatch().catch(console.error);
    }
    return folder ? `새 폴더 ${folder}에 ${count}페이지` : `${first} 등 ${count}페이지`;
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
    const change = () => (this.labelNotes(), this.refresh());
    const redraw = () => (this.drawPanel(), change());
    const slider = (text: string, key: 'percent' | 'size' | 'opacity' | 'brightness' | 'contrast' | 'saturation' | 'pad' | 'gap', min: number, max: number) =>
      slide(text, o[key], min, max, (value) => ((o[key] = value), change()));
    const number = (text: string, key: 'width' | 'height' | 'maxKb', unit: string) =>
      textField(text, o[key], (value) => ((o[key] = value.replace(/\D/g, '').slice(0, 6)), change(), o[key]), { unit, placeholder: key === 'maxKb' ? '정하지 않음' : '자동' });
    const color = (text: string, key: 'color' | 'padColor' | 'gapColor' | 'cutColor') => {
      const input = element('input', { type: 'color', value: o[key] });
      input.oninput = () => ((o[key] = input.value), change());
      return labelled(text, input);
    };
    const pills = <T>(name: string, items: readonly (readonly [string, T])[], now: T, set: (value: T) => void) => pillRow(name, items, now, (value) => (set(value), redraw()));

    switch (this.tool) {
      case 'resize':
        parts.push(pills<'percent' | 'box'>('방법', [['비율로', 'percent'], ['픽셀로', 'box']], o.by, (value) => (o.by = value)));
        if (o.by === 'percent') {
          parts.push(slider('크기', 'percent', 5, 200));
        } else {
          parts.push(
            number('가로', 'width', 'px'),
            number('세로', 'height', 'px'),
            check('가로세로 비율 지키기', o.keep, (value) => ((o.keep = value), redraw())),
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
      case 'mark':
        parts.push(
          ...(o.image
            ? [button('그림 빼고 글 넣기', () => ((o.image = undefined), redraw()))]
            : [
                textField('넣을 글', o.text, (value) => ((o.text = value), change(), value), { placeholder: '예: 대외비', maxLength: 60 }),
                color('글자 색', 'color'),
                ...imagePick('글 대신 그림 넣기', (image) => ((o.image = image), redraw())),
              ]),
          slider('크기', 'size', 2, 40),
          slider('진하기', 'opacity', 5, 100),
          heading('자리'),
          places(o.place, (place) => ((o.place = place), redraw())),
          pills<number | 'tile'>('되풀이', [['전체에 되풀이', 'tile']], o.place, () => (o.place = 'tile')),
        );
        break;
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
          button('사진에서 얼굴 찾기', () => void this.findFaces()),
          note('얼굴을 찾아 네모를 그려 줍니다. 놓친 곳은 사진 위를 끌어 직접 그려 주세요. 가린 곳은 새 파일에서 되살릴 수 없습니다.'),
        );
        break;
      case 'pad':
        parts.push(slider('여백', 'pad', 0, 50), color('여백 색', 'padColor'), check('정사각형으로 맞추기', o.square, (value) => ((o.square = value), change())), note('여백은 사진의 짧은 변을 기준으로 잡습니다.'));
        break;
      case 'cut':
        parts.push(
          pills<boolean>('찾는 방법', [['꼼꼼하게', true], ['빠르게', false]], o.fine, (value) => (o.fine = value)),
          note(o.fine ? '머리카락과 가는 부분까지 살핍니다. 사진마다 10~30초 걸립니다.' : '몇 초면 되지만 가장자리가 거칠 수 있습니다.'),
          pills<boolean>('배경', [['투명하게', false], ['한 가지 색으로', true]], o.paint, (value) => (o.paint = value)),
          ...(o.paint ? [color('배경 색', 'cutColor')] : []),
          note('이 PC 안에서만 처리하고, 사진을 밖으로 보내지 않습니다.'),
        );
        break;
      case 'grow':
        parts.push(
          pills<2 | 4>('배수', [['2배', 2], ['4배', 4]], o.times, (value) => (o.times = value)),
          note('작거나 흐릿한 사진을 선명하게 늘립니다. 없던 세부를 어림해 그리므로 글자나 얼굴이 실제와 조금 달라질 수 있습니다. 한 장에 몇 초에서 몇 분까지 걸리고, 2048 × 1536보다 큰 사진은 늘리지 않습니다.'),
        );
        break;
      case 'join':
        parts.push(
          pills<Join['way']>('방향', [['세로로', 'down'], ['가로로', 'across'], ['바둑판', 'grid']], o.way, (value) => (o.way = value)),
          slider('사이 간격', 'gap', 0, 20),
          color('바탕 색', 'gapColor'),
          heading('차례'),
          element('div', { className: 'tool-pills' }, button('위로', () => this.shift(-1)), button('아래로', () => this.shift(1))),
          note('왼쪽 목록에서 사진을 고르고 [위로], [아래로]로 옮기세요. 목록의 차례대로 잇습니다.'),
        );
        break;
      case 'steps':
        parts.push(
          ...stepsPanel({
            kind: 'photo',
            steps: STEPS.map((key) => {
              const problem = this.troubleOf(key);
              return { key, name: TOOLS.find(({ tool }) => tool === key)!.name, problem, what: problem ? '' : this.summaryOf(key) };
            }),
            chosen: this.steps,
            options: o,
            changed: redraw,
            edit: (key) => (this.result.replaceChildren(), this.choose(key as Tool), this.labelNotes()),
            use: (task) => (this.use(task), redraw()),
          }),
        );
        break;
    }
    if (this.tool === 'cut' && !o.paint) {
      parts.push(heading('저장할 형식'), pills<Kind | ''>('저장할 형식', [['PNG', ''], ['WebP', 'webp']], o.kind === 'webp' ? 'webp' : '', (value) => (o.kind = value)));
    } else if (!this.doing.includes('convert')) {
      parts.push(
        heading('저장할 형식'),
        pills<Kind | ''>('저장할 형식', [[this.tool === 'join' ? '첫 사진대로' : '원본대로', ''], ['JPG', 'jpg'], ['PNG', 'png'], ['WebP', 'webp']], o.kind, (value) => (o.kind = value)),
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
