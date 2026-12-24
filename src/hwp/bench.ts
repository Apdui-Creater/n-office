import { detectFormat } from '../detect.ts';
import { DocumentError } from '../errors.ts';
import { button, element } from '../dom.ts';
import { check, heading, labelled, note, pills, textField } from '../fields.ts';
import { drawIcons, fileIcon } from '../icons.ts';
import {
  CHANGED, chooseOutput, closeBench, endBatch, MANY, onImagesAdded, openBench, pickImages, readImage, removeImage, saveImage, showSaved, startBatch, type ImageFile, type SavedPages,
} from '../platform.ts';
import { pastEnd, rangesIn, readRoster, type Roster } from './roster.ts';
import type { Given, HwpAnswer, HwpJob, HwpKind, Look, Made, Pair, Problem, Values } from './work.ts';

export type HwpTool = 'join' | 'split' | 'convert' | 'replace' | 'fill' | 'lock' | 'images' | 'clean';

export const HWP_TOOLS: { tool: HwpTool; name: string; what: string }[] = [
  { tool: 'join', name: '합치기', what: '한글 문서 여러 개를 한 파일로 잇습니다' },
  { tool: 'split', name: '나누기', what: '페이지나 구역마다 새 파일로 나눕니다' },
  { tool: 'convert', name: 'HWP·HWPX', what: 'HWP를 HWPX로, HWPX를 HWP로 바꿉니다' },
  { tool: 'replace', name: '찾아 바꾸기', what: '여러 문서에서 같은 말을 한꺼번에 바꿉니다' },
  { tool: 'fill', name: '양식 채우기', what: '누름틀이 있는 양식을 채웁니다. 엑셀 명단으로 여러 부를 만들 수도 있습니다' },
  { tool: 'lock', name: '암호', what: '문서에 암호를 걸거나, 아는 암호를 풉니다' },
  { tool: 'images', name: '그림 꺼내기', what: '문서에 든 그림을 원래 파일로 꺼냅니다' },
  { tool: 'clean', name: '정보 지우기', what: '보내기 전에 작성자 이름과 메모를 지웁니다' },
];
/** 한글 문서로 가장 많이 하는 일이라 맨 앞에 두지만, 문서를 PDF 도구로 넘겨서 한다. */
export type HwpExit = 'document' | 'word';
export const HWP_EXITS: { tool: HwpExit; name: string; what: string }[] = [
  { tool: 'document', name: 'PDF로 바꾸기', what: '한글 문서를 보이는 모양대로 PDF로 만듭니다' },
  { tool: 'word', name: 'Word로 바꾸기', what: '글, 표, 그림을 고칠 수 있는 Word로 옮깁니다. 복잡한 서식은 달라질 수 있습니다' },
];
const ICON: Record<HwpTool, string> = { join: 'merge', split: 'split', convert: 'convert', replace: 'rename', fill: 'form', lock: 'secret', images: 'image', clean: 'cut' };

/** 화면의 단추에 쓸 그림 */
export const hwpIcon = (tool: HwpTool): string => ICON[tool];

const WHY: Record<Problem, string> = {
  locked: '암호가 걸려 있습니다. 암호를 넣어 주세요',
  wrong: '암호가 맞지 않습니다',
  readonly: '복사와 인쇄를 막아 둔 배포용 문서라 다루지 않습니다',
  broken: '읽거나 만들지 못했습니다',
  differs: '만든 파일의 글이 원본과 달라 저장하지 않았습니다',
};

/** 한 가지 일을 다른 일꾼에게 맡긴다. 큰 문서도 화면을 멈추지 않는다. */
function work(job: HwpJob, signal: AbortSignal): Promise<HwpAnswer> {
  const worker = new Worker(new URL('./hwp-tools.worker.ts', import.meta.url), { type: 'module' });
  return new Promise<HwpAnswer>((resolve, reject) => {
    signal.throwIfAborted();
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    worker.onmessage = ({ data }: MessageEvent<HwpAnswer>) => resolve(data);
    worker.onerror = (event) => (console.error(event.message), resolve({ problem: 'broken' }));
    worker.postMessage(job, 'from' in job ? [job.from].flat().map(({ data }) => data) : []);
  }).finally(() => worker.terminate());
}

interface Entry {
  file: ImageFile;
  kind: HwpKind;
  password: string;
  look?: Look;
  problem?: Problem;
  /** 다룰 수 없는 까닭을 더 자세히 아는 때 */
  why?: string;
  row: HTMLElement;
  /** 만든 결과나 하지 못한 까닭 */
  said: string;
  failed: boolean;
}

/** 저장할 파일 하나 */
interface Output {
  made: Made;
  id: number;
  tool: string;
  pages?: SavedPages;
}

/** 나누기 전에 미리 적어 줄 파일 수 */
const PLANNED = 8;
/** 누름틀이 이보다 많으면 찾는 칸을 둔다. */
const SEARCHABLE = 12;

const kindOf = (name: string): HwpKind => (/\.hwpx$/i.test(name) ? 'hwpx' : 'hwp');
const isRoster = (name: string): boolean => /\.xls[xm]$/i.test(name);

/** 한글 도구. 원본은 두고 언제나 새 파일을 만든다. */
export class HwpBench {
  private host: HTMLElement;
  private tool: HwpTool = 'join';
  private entries: Entry[] = [];
  private roster: { file: ImageFile; list?: Roster } | undefined;
  private job: AbortController | undefined;
  /** 도구를 닫으면 함께 그만둔다. */
  private life = new AbortController();
  private output: string | null = null;
  onClose?: () => void;
  /** 담아 둔 문서를 그대로 넘긴다. */
  onExit?: (to: HwpExit, files: ImageFile[], passwordOf: (file: ImageFile) => string) => void;

  private to: HwpKind = 'hwp';
  private restart = true;
  private by: 'count' | 'section' | 'range' = 'range';
  private count = 10;
  private range = '';
  private pairs: Pair[] = [{ find: '', replace: '' }];
  private exact = true;
  private values: Values = {};
  /** 파일 이름에 붙일 명단의 칸 */
  private naming = '';
  private locking = true;
  private secret = ['', ''];
  private author = true;
  private memos = true;

  private tabs = element('div', { className: 'tool-tabs', role: 'tablist', ariaLabel: '한글 도구' });
  private list = element('ul', { className: 'rename-list hwp-list' });
  private caption = element('p', { className: 'tool-caption', role: 'status' });
  private panel = element('div', { className: 'tool-options' });
  private place = element('p', { className: 'side-note' });
  private save = button('', () => void this.run(), { className: 'primary tool-save' });
  private cancel = button('취소', () => this.job?.abort());
  private result = element('p', { className: 'tool-result', role: 'status' });
  private empty = element('div', { className: 'tool-empty' }, element('p', {}, '한글 파일(HWP, HWPX)을 추가하거나 이 창에 끌어다 놓으세요.'));

  constructor(host: HTMLElement) {
    this.host = host;
    onImagesAdded((files) => this.open && void this.add(files).catch(console.error));
    const back = button('돌아가기', () => void this.close(), { className: 'tool-back' });
    back.dataset.icon = 'previous';
    const add = (label: string, folder: boolean, className = '') => button(label, () => void pickImages(folder).catch(console.error), { className });
    this.empty.append(add('파일 추가', false, 'primary'));
    host.append(
      element('header', {}, back, this.tabs, element('div', { className: 'buttons' }, add('파일 추가', false), add('폴더 추가', true))),
      element(
        'div',
        { className: 'tool-body' },
        element('section', { className: 'tool-middle', ariaLabel: '고른 문서' }, this.empty, this.list, this.caption),
        element('section', { ariaLabel: '방법' }, this.panel, element('div', { className: 'tool-finish' }, this.place, element('div', { className: 'buttons' }, this.save, this.cancel), this.result)),
      ),
    );
    this.tabs.append(
      ...HWP_EXITS.map(({ tool, name, what }) => {
        const exit = button('', () => this.exit(tool), { title: what });
        exit.dataset.icon = tool;
        exit.append(element('span', {}, name));
        return exit;
      }),
      ...HWP_TOOLS.map(({ tool, name, what }) => {
        const tab = button('', () => this.choose(tool), { title: what, role: 'tab' });
        tab.dataset.icon = ICON[tool];
        tab.dataset.tool = tool;
        tab.append(element('span', {}, name));
        return tab;
      }),
    );
    drawIcons(host);
  }

  get open(): boolean {
    return !this.host.hidden;
  }

  /** `own` 이면 이 창에 떠 있는 문서를 담고 시작한다. */
  async show(tool: HwpTool, own = false, password = ''): Promise<void> {
    this.life = new AbortController();
    this.host.hidden = false;
    this.entries = [];
    this.roster = undefined;
    this.output = null;
    this.values = {};
    this.secret = ['', ''];
    this.range = '';
    this.list.replaceChildren();
    this.result.textContent = '';
    this.choose(tool);
    await this.add(await openBench('hwp', own), password);
  }

  async close(): Promise<void> {
    this.job?.abort();
    this.life.abort();
    this.host.hidden = true;
    this.onClose?.();
    await closeBench();
  }

  private exit(to: HwpExit): void {
    if (this.job) return;
    const { entries } = this;
    this.onExit?.(to, entries.map(({ file }) => file), (file) => entries.find((entry) => entry.file === file)?.password ?? '');
  }

  private choose(tool: HwpTool): void {
    if (this.job) return;
    this.tool = tool;
    for (const tab of this.tabs.querySelectorAll<HTMLElement>('button')) tab.ariaSelected = String(tab.dataset.tool === tool);
    this.clear();
    this.drawPanel();
    this.refresh();
  }

  private clear(): void {
    this.result.textContent = '';
    this.result.classList.remove('failed');
    for (const entry of this.entries) [entry.said, entry.failed] = ['', false];
  }

  private async add(files: ImageFile[], password = ''): Promise<void> {
    const { signal } = this.life;
    const fresh: Entry[] = [];
    if (files.length) this.clear();
    for (const file of files) {
      if (isRoster(file.name)) {
        if (this.roster) void removeImage(this.roster.file.id).catch(console.error);
        this.roster = { file };
        await this.readList(signal);
        continue;
      }
      const entry: Entry = { file, kind: kindOf(file.name), password, row: element('li', { title: `${file.folder}\\${file.name}` }), said: '', failed: false };
      fresh.push(entry);
    }
    if (!this.entries.length && fresh.length) this.to = fresh[0].kind;
    this.entries.push(...fresh);
    this.list.append(...fresh.map(({ row }) => row));
    this.refresh();
    this.drawPanel();
    for (const entry of fresh) await this.look(entry, signal);
  }

  private async readList(signal: AbortSignal): Promise<void> {
    const { roster } = this;
    try {
      roster!.list = await readRoster(await readImage(roster!.file.id));
    } catch (error) {
      console.error(error);
    }
    if (signal.aborted) return;
    this.naming = roster!.list?.names[0] ?? '';
    this.drawPanel();
    this.refresh();
  }

  private async look(entry: Entry, signal: AbortSignal): Promise<void> {
    let answer: HwpAnswer;
    try {
      const from = await this.given(entry);
      detectFormat(new Uint8Array(from.data));
      answer = await work({ op: 'look', from }, signal);
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof DocumentError) entry.why = error.title;
      else console.error(error);
      answer = { problem: 'broken' };
    }
    entry.problem = 'problem' in answer ? answer.problem : undefined;
    entry.look = 'look' in answer ? answer.look : undefined;
    if (!this.entries.includes(entry)) return;
    // 채울 칸은 문서를 읽어야 안다. 적고 있던 글은 남는다.
    if (this.tool === 'fill' && !this.roster) this.drawPanel();
    this.refresh();
  }

  /** `same` 이면 고른 뒤에 내용이 바뀐 파일을 쓰지 않는다. */
  private async given({ file, kind, password }: Entry, same = false): Promise<Given> {
    const data = await readImage(file.id, same).catch((error) => {
      throw new DocumentError(error === CHANGED ? '고른 뒤에 내용이 바뀌었습니다. 빼고 다시 추가해 주세요' : '파일이 옮겨졌거나 읽을 수 없습니다', '');
    });
    return { data, kind, password };
  }

  private remove(entry: Entry): void {
    if (this.job) return;
    this.entries = this.entries.filter((each) => each !== entry);
    entry.row.remove();
    void removeImage(entry.file.id).catch(console.error);
    if (this.tool === 'fill') this.drawPanel();
    this.refresh();
  }

  private move(entry: Entry, by: number): void {
    const at = this.entries.indexOf(entry);
    if (this.job || !this.entries[at + by]) return;
    [this.entries[at], this.entries[at + by]] = [this.entries[at + by], entry];
    this.list.append(...this.entries.map(({ row }) => row));
    this.refresh();
  }

  /** 다룰 수 있는 문서 */
  private get ready(): Entry[] {
    return this.entries.filter(({ look }) => look);
  }

  private get fields(): string[] {
    return [...new Set(this.ready.flatMap(({ look }) => look!.fields.map(({ name }) => name)))];
  }

  private rangesOf({ look }: Entry): [number, number][] | string {
    const { pages, sections } = look!;
    if (this.by === 'range') return rangesIn(this.range, pages);
    // 한 페이지에서 구역이 둘 시작하면 하나로 본다.
    const starts = this.by === 'section' ? [...new Set(sections)] : Array.from({ length: Math.ceil(pages / this.count) }, (_, i) => i * this.count);
    if (starts.length < 2) return this.by === 'section' ? '구역이 하나뿐인 문서입니다' : `${pages}페이지뿐인 문서입니다`;
    return starts.map((from, i) => [from, starts[i + 1] ?? pages]);
  }

  /** 나누면 생길 파일. 적은 것과 다르게 나뉘는 것도 저장하기 전에 알린다. */
  private planOf(entry: Entry): string[] {
    if (this.by === 'range' && !this.range.trim()) return [];
    const ranges = this.rangesOf(entry);
    if (typeof ranges === 'string') return [ranges];
    const { pages } = entry.look!;
    const past = this.by === 'range' ? pastEnd(this.range, pages) : 0;
    const shown = ranges.slice(0, PLANNED).map(([from, to]) => (to - from > 1 ? `${from + 1}-${to}` : `${to}`));
    return [
      `만들 파일 ${ranges.length}개: ${shown.join(', ')}${ranges.length > PLANNED ? ' …' : ''}페이지`,
      ...(past ? [`${pages}페이지까지인 문서라 ${past}페이지는 ${pages}페이지로 봅니다`] : []),
    ];
  }

  /** 아직 할 수 없는 까닭. 없으면 빈 글 */
  private get trouble(): string {
    const { ready } = this;
    if (!ready.length) return '';
    switch (this.tool) {
      case 'join':
        if (ready.length < 2) return '합칠 문서를 둘 이상 추가하세요.';
        return ready.length < this.entries.length ? '읽지 못한 문서를 빼거나 암호를 넣어 주세요.' : '';
      case 'split': {
        const found = ready.map((entry) => this.rangesOf(entry));
        const wrong = found.find((each) => typeof each === 'string');
        return found.every((each) => typeof each === 'string') ? `${wrong}.` : '';
      }
      case 'convert':
        return ready.every(({ kind }) => kind === this.to) ? `이미 모두 ${this.to.toUpperCase()}입니다.` : '';
      case 'replace':
        return this.pairs.some(({ find }) => find) ? '' : '찾을 말을 적어 주세요.';
      case 'fill':
        if (!this.fields.length) return '이름 붙은 누름틀이 없는 문서입니다. 한글에서 [입력] > [개체] > [필드 입력]으로 만들 수 있습니다.';
        for (const { name, columns } of this.roster?.list?.shared ?? []) {
          if (this.fields.includes(name)) return `엑셀 첫 줄의 ${columns.join('열과 ')}열이 모두 "${name}"입니다. 쓰지 않을 칸의 이름을 바꿔 저장한 뒤 다시 추가해 주세요.`;
        }
        if (this.roster && !this.roster.list?.rows.length) return '엑셀의 첫 줄에 이름, 그 아래에 값을 적어 주세요.';
        if (this.roster && !this.roster.list!.names.some((name) => this.fields.includes(name))) return '엑셀 첫 줄에 누름틀과 이름이 같은 칸이 없습니다.';
        return '';
      case 'lock':
        if (!this.locking) return ready.some(({ password }) => password) ? '' : '암호가 걸린 문서가 없습니다.';
        if (this.secret[0].length < 5) return '암호를 다섯 글자 이상 적어 주세요.';
        return this.secret[0] === this.secret[1] ? '' : '두 번 적은 암호가 다릅니다.';
      case 'images':
        return ready.some(({ look }) => look!.images) ? '' : '그림이 든 문서가 없습니다.';
      case 'clean':
        return this.author || this.memos ? '' : '지울 것을 고르세요.';
    }
  }

  private refresh(): void {
    const { entries, ready, tool } = this;
    this.empty.hidden = entries.length > 0;
    this.list.hidden = !entries.length;
    for (const entry of entries) this.drawRow(entry);
    const reading = entries.some(({ look, problem }) => !look && !problem);
    const { trouble } = this;
    this.save.disabled = !!this.job || reading || !ready.length || !!trouble;
    this.save.textContent = tool === 'lock' && !this.locking ? '암호 풀기' : { join: '한 파일로 합치기', split: '나누기', convert: `${this.to.toUpperCase()}로 바꾸기`, replace: '모두 바꾸기', fill: this.roster?.list ? `${this.roster.list.rows.length}부 만들기` : '채워서 저장', lock: '암호 걸기', images: '그림 꺼내기', clean: '지우고 저장' }[tool];
    this.cancel.hidden = !this.job;
    this.panel.inert = this.tabs.inert = !!this.job;
    this.caption.textContent = !entries.length ? '' : reading ? '문서를 읽는 중…' : trouble || `문서 ${ready.length}개${ready.length < entries.length ? ` · ${entries.length - ready.length}개는 다룰 수 없습니다` : ''}`;
    this.place.replaceChildren(this.output ? `저장할 곳: ${this.output} ` : '원본은 그대로 두고, 같은 폴더에 새 파일로 저장합니다. ', button('바꾸기', () => void this.pickOutput(), { className: 'link', disabled: !!this.job }));
  }

  private async pickOutput(): Promise<void> {
    this.output = (await chooseOutput().catch((error) => (console.error(error), null))) ?? this.output;
    this.refresh();
  }

  private drawRow(entry: Entry): void {
    const { file, look, problem, said, failed, row } = entry;
    // 암호를 적는 동안 다시 그리면 적던 글이 사라진다.
    if (row.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement) return;
    const facts = look && [`${look.pages}페이지`, ...(this.tool === 'split' && look.sections.length > 1 ? [`구역 ${look.sections.length}개`] : []), ...(this.tool === 'split' ? this.planOf(entry) : []), ...(this.tool === 'fill' ? [`누름틀 ${look.fields.length}개`] : []), ...(this.tool === 'images' ? [`그림 ${look.images}개`] : []), ...(this.tool === 'clean' ? [look.author ? `작성자 ${look.author}` : '작성자 없음', `메모 ${look.memos}개`] : []), ...(entry.password ? ['암호 있음'] : [])].join(' · ');
    const words = element('span', { className: `rename-new${failed || problem ? ' failed' : ''}` }, file.name, element('small', {}, said || (problem ? (entry.why ?? WHY[problem]) : (facts ?? '읽는 중…'))));
    if (problem === 'locked' || problem === 'wrong') words.append(this.passwordForm(entry));
    const order = this.tool === 'join' ? [button('↑', () => this.move(entry, -1), { ariaLabel: `${file.name} 위로`, title: '위로' }), button('↓', () => this.move(entry, 1), { ariaLabel: `${file.name} 아래로`, title: '아래로' })] : [];
    row.replaceChildren(fileIcon(file.name), words, element('span', { className: 'hwp-order' }, ...order), button('×', () => this.remove(entry), { ariaLabel: `${file.name} 빼기`, title: '목록에서 빼기' }));
  }

  private passwordForm(entry: Entry): HTMLElement {
    const input = element('input', { type: 'password', autocomplete: 'off', ariaLabel: `${entry.file.name}의 암호`, placeholder: '암호' });
    const form = element('form', { className: 'hwp-password' }, input, element('button', { type: 'submit' }, '열기'));
    form.onsubmit = (event) => {
      event.preventDefault();
      if (!input.value) return;
      entry.password = input.value;
      entry.problem = undefined;
      input.blur();
      this.refresh();
      void this.look(entry, this.life.signal);
    };
    return form;
  }

  private drawPanel(): void {
    const changed = () => {
      this.clear();
      this.refresh();
    };
    const again = () => (this.drawPanel(), changed());
    const { name, what } = HWP_TOOLS.find(({ tool }) => tool === this.tool)!;
    const secret = (label: string, at: 0 | 1) => {
      const input = element('input', { type: 'password', autocomplete: 'new-password', value: this.secret[at] });
      input.oninput = () => ((this.secret[at] = input.value), changed());
      return labelled(label, input);
    };
    const kinds = [['HWP', 'hwp'], ['HWPX', 'hwpx']] as const;
    const numbers = pills('페이지 번호', [['처음부터 다시', true], ['이어서', false]] as const, this.restart, (value) => ((this.restart = value), again()));
    const parts: Record<HwpTool, () => Node[]> = {
      join: () => [
        note('목록의 차례대로 잇습니다. 문서마다 용지, 머리말, 글꼴은 그대로입니다. 페이지 번호의 글꼴처럼 이름이 같은 스타일은 첫 문서의 것을 씁니다.'),
        heading('문서마다 페이지 번호'), numbers,
        heading('저장할 형식'), pills('저장할 형식', kinds, this.to, (value) => ((this.to = value), again())),
      ],
      split: () => [
        heading('나누는 기준'),
        pills('나누는 기준', [['페이지 적기', 'range'], ['몇 페이지마다', 'count'], ['구역마다', 'section']] as const, this.by, (value) => ((this.by = value), again())),
        ...(this.by === 'range' ? [textField('페이지', this.range, (value) => ((this.range = value), changed(), value), { placeholder: '예: 1-3, 4-10, 11-' }), note('쉼표로 나눈 것마다 파일 하나가 됩니다.')] : []),
        ...(this.by === 'count' ? [textField('한 파일에', String(this.count), (value) => { const clean = value.replace(/\D/g, '').slice(0, 4); this.count = Math.max(1, Number(clean)); changed(); return clean; }, { unit: '페이지' })] : []),
        note('페이지를 넘어 이어지는 문단이나 표는 시작한 페이지의 파일에 통째로 들어갑니다.'),
        heading('새 파일의 페이지 번호'),
        pills('새 파일의 페이지 번호', [['1부터', true], ['원래 번호', false]] as const, this.restart, (value) => ((this.restart = value), again())),
      ],
      convert: () => [heading('바꿀 형식'), pills('바꿀 형식', kinds, this.to, (value) => ((this.to = value), again())), note('이미 그 형식인 문서는 건너뜁니다. 중요한 문서는 바꾼 뒤 한글에서 한 번 확인해 주세요.')],
      replace: () => [
        ...this.pairs.flatMap((pair, i) => [
          heading(this.pairs.length > 1 ? `바꿀 말 ${i + 1}` : '바꿀 말'),
          textField('찾을 말', pair.find, (value) => ((pair.find = value), changed(), value)),
          textField('바꿀 말', pair.replace, (value) => ((pair.replace = value), changed(), value), { placeholder: '비우면 지워집니다' }),
        ]),
        element('div', { className: 'buttons' }, button('바꿀 말 더하기', () => (this.pairs.push({ find: '', replace: '' }), again()), { disabled: this.pairs.length >= 20 }), ...(this.pairs.length > 1 ? [button('마지막 것 빼기', () => (this.pairs.pop(), again()))] : [])),
        check('영어 대문자와 소문자를 가려서 찾기', this.exact, (value) => ((this.exact = value), changed())),
        note('표, 머리말, 각주에 적힌 글도 바꿉니다. 그림 속 글자는 바꾸지 못합니다.'),
      ],
      fill: () => this.fillPanel(changed, again),
      lock: () => [
        pills('할 일', [['암호 걸기', true], ['암호 풀기', false]] as const, this.locking, (value) => ((this.locking = value), again())),
        ...(this.locking
          ? [secret('암호', 0), secret('한 번 더', 1), note('이 암호를 잊으면 N-Vkit에서도 열 수 없습니다. 따로 적어 두세요.')]
          : [note('암호가 걸린 문서를 추가하고 목록에서 암호를 넣으면, 암호 없는 새 파일로 저장합니다. 모르는 암호는 풀 수 없습니다.')]),
      ],
      images: () => [note('문서에 든 그림을 화질 그대로 꺼냅니다. 도형이나 차트처럼 한글이 그린 것은 들어가지 않습니다.')],
      clean: () => [
        check('문서 정보(제목, 작성자, 설명)', this.author, (value) => ((this.author = value), changed())),
        check('메모', this.memos, (value) => ((this.memos = value), changed())),
        note('본문에 적은 이름은 그대로 남습니다. 회사 보안 프로그램이 남긴 추적 표시도 지우지 않습니다.'),
      ],
    };
    this.panel.replaceChildren(element('h2', {}, name), note(`${what}.`), ...parts[this.tool]());
  }

  private fillPanel(changed: () => void, again: () => void): Node[] {
    const { fields, roster } = this;
    if (!roster) {
      const now = new Map(this.ready.flatMap(({ look }) => look!.fields.map(({ name, value }) => [name, value] as const)));
      return [
        heading('엑셀 명단으로 여러 부 만들기'),
        note('첫 줄에 누름틀 이름, 그 아래에 한 줄씩 값을 적은 엑셀 파일을 추가하세요. 한 줄마다 한 부를 만듭니다.'),
        ...(fields.length ? [heading(`직접 채우기 (누름틀 ${fields.length}개)`), ...this.fieldInputs(fields, now, changed)] : []),
      ];
    }
    const { file, list } = roster;
    const drop = () => {
      void removeImage(file.id).catch(console.error);
      this.roster = undefined;
      again();
    };
    const matched = list?.names.filter((name) => fields.includes(name)) ?? [];
    const shared = list?.shared.filter(({ name }) => !fields.includes(name)) ?? [];
    const spare = list?.names.filter((name) => !fields.includes(name)) ?? [];
    const absent = list ? fields.filter((name) => !list.names.includes(name)) : [];
    return [
      heading('엑셀 명단'),
      element('p', { className: 'side-note' }, `${file.name}${list ? ` · ${list.sheet} 시트 · ${list.rows.length}줄` : ' · 읽지 못했습니다'} `, button('빼기', drop, { className: 'link' })),
      ...(list && fields.length
        ? [
            note(`채울 칸: ${matched.join(', ') || '없음'}`),
            ...(absent.length ? [note(`그대로 두는 누름틀: ${absent.join(', ')}`)] : []),
            ...(spare.length ? [note(`양식에 없는 칸: ${spare.join(', ')}`)] : []),
            ...(shared.length ? [note(`이름이 겹쳐 쓰지 않는 칸: ${shared.map(({ name, columns }) => `${name}(${columns.join(', ')}열)`).join(', ')}`)] : []),
            heading('파일 이름 뒤에 붙일 칸'),
            pills('파일 이름 뒤에 붙일 칸', list.names.slice(0, 12).map((name) => [name, name] as const), this.naming, (value) => ((this.naming = value), again())),
          ]
        : []),
    ];
  }

  /** 누름틀마다 한 칸. 많으면 이름이나 지금 값으로 찾는다. */
  private fieldInputs(fields: string[], now: Map<string, string>, changed: () => void): Node[] {
    const inputs = fields.map((name) => textField(name, this.values[name] ?? '', (value) => ((this.values[name] = value), changed(), value), { placeholder: now.get(name) || '비워 두면 그대로', maxLength: 2000 }));
    if (fields.length <= SEARCHABLE) return inputs;
    const none = note('찾는 누름틀이 없습니다.');
    none.hidden = true;
    const search = textField('누름틀 찾기', '', (value) => {
      const words = value.trim().toLowerCase();
      inputs.forEach((input, i) => (input.hidden = ![fields[i], now.get(fields[i]), this.values[fields[i]]].some((text) => text?.toLowerCase().includes(words))));
      none.hidden = inputs.some((input) => !input.hidden);
      return value;
    }, { placeholder: '이름이나 적힌 글' });
    return [search, none, ...inputs];
  }

  /** 문서마다 할 일. 합치기는 하나로 묶는다. */
  private async jobFor(entry: Entry): Promise<HwpJob | string> {
    const from = await this.given(entry, true);
    switch (this.tool) {
      case 'join':
        return '';
      case 'split': {
        const ranges = this.rangesOf(entry);
        return typeof ranges === 'string' ? ranges : { op: 'split', from, ranges, restart: this.restart };
      }
      case 'convert':
        return entry.kind === this.to ? `이미 ${this.to.toUpperCase()}라 건너뜀` : { op: 'convert', from, to: this.to };
      case 'replace':
        return { op: 'replace', from, pairs: this.pairs.filter(({ find }) => find), exact: this.exact };
      case 'fill': {
        const own = entry.look!.fields.map(({ name }) => name);
        const pick = (values: Values) => Object.fromEntries(Object.entries(values).filter(([name]) => own.includes(name)));
        const typed = pick(Object.fromEntries(Object.entries(this.values).filter(([, value]) => value)));
        if (!own.length) return '이름 붙은 누름틀이 없음';
        if (!this.roster && !Object.keys(typed).length) return '채울 글을 적지 않음';
        if (this.roster && !this.roster.list!.names.some((name) => own.includes(name))) return '명단과 이름이 같은 누름틀이 없음';
        return { op: 'fill', from, rows: this.roster ? this.roster.list!.rows.map(pick) : [typed] };
      }
      case 'lock':
        if (!this.locking && !entry.password) return '암호가 없는 문서';
        return this.locking ? { op: 'lock', from, password: this.secret[0] } : { op: 'unlock', from };
      case 'images':
        return entry.look!.images ? { op: 'images', from } : '그림이 없음';
      case 'clean':
        return { op: 'clean', from, author: this.author, memos: this.memos };
    }
  }

  /** 저장할 이름의 뒷부분 */
  private outputsOf(files: Made[], entry: Entry): Output[] {
    const { id } = entry.file;
    const tool = { join: 'merge', split: 'split', convert: 'document', replace: 'replace', fill: 'fill', lock: this.locking ? 'lock' : 'unlock', images: 'image', clean: 'clean' }[this.tool];
    return files.map((made, i): Output => {
      if (made.pages) return { made, id, tool, pages: { from: String(made.pages[0]), to: String(made.pages[1]) } };
      if (this.tool === 'images') return { made, id, tool, pages: { count: String(i + 1) } };
      const label = this.tool === 'fill' && this.roster ? this.roster.list!.rows[i][this.naming] || String(i + 1) : '';
      return { made, id, tool, ...(label ? { pages: { label: encodeURIComponent(label.slice(0, 80)) } } : {}) };
    });
  }

  private async run(): Promise<void> {
    if (this.job || this.save.disabled) return;
    const job = (this.job = new AbortController());
    const { signal } = job;
    const closed = this.life.signal;
    this.clear();
    this.refresh();
    const names: string[] = [];
    let [skipped, failure, folder] = [0, '', ''];
    const keep = async (outputs: Output[]) => {
      if (!folder && outputs.length > MANY) folder = await startBatch(outputs[0].id, outputs[0].tool);
      for (const { made, id, tool, pages } of outputs) {
        signal.throwIfAborted();
        const { data } = made;
        const exact = data.byteLength === data.buffer.byteLength ? data.buffer : data.slice().buffer;
        names.push(
          await saveImage(id, tool, made.kind, exact, pages).catch((error) => {
            console.error(error);
            throw new Error('이 폴더에 저장할 수 없습니다');
          }),
        );
      }
    };
    try {
      if (this.tool === 'join') {
        this.result.textContent = '문서를 잇는 중…';
        const from: Given[] = [];
        for (const entry of this.entries) from.push(await this.given(entry, true));
        const answer = await work({ op: 'join', from, to: this.to, restart: this.restart }, signal);
        if (!('files' in answer)) throw new Error('problem' in answer ? WHY[answer.problem] : '');
        await keep(this.outputsOf(answer.files, this.entries[0]));
        failure = answer.notes.join('. ');
      } else {
        for (const [n, entry] of this.ready.entries()) {
          signal.throwIfAborted();
          this.result.textContent = this.ready.length > 1 ? `문서 ${this.ready.length}개 중 ${n + 1}번째를 하는 중…` : '새 파일을 만드는 중…';
          skipped += (await this.one(entry, keep, signal)) ? 0 : 1;
          this.refresh();
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        console.error(error);
        failure = error instanceof DocumentError ? error.title : (error as Error).message;
      }
    }
    if (folder) await endBatch().catch(console.error);
    if (closed.aborted) return;
    this.job = undefined;
    this.refresh();
    const said = [names.length > 1 ? `${folder ? `새 폴더 ${folder}에 ` : ''}파일 ${names.length}개를 저장했습니다.` : names.length ? `${names[0]}로 저장했습니다.` : '저장하지 않았습니다.'];
    if (skipped) said.push(`문서 ${skipped}개는 건너뛰었습니다. 까닭은 목록에 적었습니다.`);
    if (failure) said.push(`${failure}.`);
    if (signal.aborted && names.length) said.push('나머지는 그만두었습니다.');
    this.result.replaceChildren(said.join(' '), ...(names.length ? [' ', button('폴더 열기', () => void showSaved().catch(console.error), { className: 'link' })] : []));
    this.result.classList.toggle('failed', !names.length);
  }

  /** 문서 하나. 저장한 것이 있으면 참 */
  private async one(entry: Entry, keep: (outputs: Output[]) => Promise<void>, signal: AbortSignal): Promise<boolean> {
    let said = '';
    let saved = false;
    try {
      const job = await this.jobFor(entry);
      if (typeof job === 'string') said = job;
      else {
        const answer = await work(job, signal);
        if ('problem' in answer) said = WHY[answer.problem];
        else if ('files' in answer) {
          await keep(this.outputsOf(answer.files, entry));
          saved = answer.files.length > 0;
          const done = answer.count !== undefined ? (answer.count ? `${answer.count}곳을 바꿈` : '찾는 말이 없음') : saved ? '저장함' : '저장할 것이 없음';
          said = [done, ...answer.notes].join(' · ');
        }
      }
    } catch (error) {
      if (signal.aborted || !(error instanceof DocumentError)) throw error;
      said = error.title;
    }
    [entry.said, entry.failed] = [said, !saved];
    return saved;
  }
}
