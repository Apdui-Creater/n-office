import { dialogOpen } from '../dialog.ts';
import { button, element } from '../dom.ts';
import { drawIcons, fileIcon } from '../icons.ts';
import { closeBench, fileDates, onImagesAdded, openBench, pickImages, removeImage, renameFiles, undoRename, type ImageFile } from '../platform.ts';
import { plan, sorted, startOptions, type Item, type Options, type Plan } from './plan.ts';

interface Entry extends Item {
  id: number;
  row: HTMLElement;
}

/** 이름 한꺼번에 바꾸기. 바뀔 이름을 먼저 보여 주고, 바꾼 뒤에도 이 화면에서 되돌릴 수 있다. */
export class Renamer {
  private host: HTMLElement;
  private entries: Entry[] = [];
  private options = startOptions();
  private order: 'name' | 'time' = 'name';
  /** 바로 앞에 바꿀 때 쓴 방법. 되돌리면 다시 보여 준다. */
  private last: Options | undefined;
  /** 그때 바꾼 수 */
  private renamed = 0;
  private busy = false;
  /** 열 때마다 는다. 닫은 뒤에 끝난 읽기를 버리는 데 쓴다. */
  private turn = 0;
  onClose?: () => void;

  private list = element('ul', { className: 'rename-list' });
  private caption = element('p', { className: 'tool-caption', role: 'status' });
  private panel = element('div', { className: 'tool-options' });
  private save = button('', () => void this.run(), { className: 'primary tool-save' });
  private result = element('p', { className: 'tool-result', role: 'status' });
  /** 방법을 고치는 동안에도 남아 있게 결과 글과 따로 둔다. */
  private back = button('되돌리기', () => void this.undo(), { title: '방금 바꾼 이름을 원래대로 (Ctrl+Z)' });
  private empty = element('div', { className: 'tool-empty' }, element('p', {}, '이름을 바꿀 파일을 추가하거나 이 창에 끌어다 놓으세요. 폴더도 됩니다.'));

  constructor(host: HTMLElement) {
    this.host = host;
    onImagesAdded((files) => this.open && void this.add(files).catch(console.error));
    const back = button('돌아가기', () => void this.close(), { className: 'tool-back' });
    back.dataset.icon = 'previous';
    const add = (label: string, folder: boolean, className = '') => button(label, () => void pickImages(folder).catch(console.error), { className });
    this.empty.append(add('파일 추가', false, 'primary'));
    host.append(
      element('header', {}, back, element('b', {}, '이름 한꺼번에 바꾸기'), element('div', { className: 'buttons' }, add('파일 추가', false), add('폴더 추가', true))),
      element(
        'div',
        { className: 'tool-body' },
        element('section', { className: 'tool-middle', ariaLabel: '바뀔 이름' }, this.empty, this.list, this.caption),
        element('section', { ariaLabel: '바꿀 방법' }, this.panel, element('div', { className: 'tool-finish' }, this.save, this.result, element('div', { className: 'buttons' }, this.back))),
      ),
    );
    drawIcons(host);
    window.addEventListener('keydown', (event) => {
      if (!this.open || dialogOpen() || event.target instanceof HTMLInputElement) return;
      if (!event.ctrlKey || event.key.toLowerCase() !== 'z') return;
      event.preventDefault();
      void this.undo();
    });
  }

  get open(): boolean {
    return !this.host.hidden;
  }

  async show(): Promise<void> {
    this.turn++;
    this.host.hidden = false;
    this.entries = [];
    this.options = startOptions();
    this.order = 'name';
    this.last = undefined;
    this.busy = false;
    this.list.replaceChildren();
    this.result.replaceChildren();
    this.drawPanel();
    this.refresh();
    await openBench('any', false);
  }

  async close(): Promise<void> {
    this.turn++;
    this.host.hidden = true;
    this.onClose?.();
    await closeBench();
  }

  private async add(files: ImageFile[]): Promise<void> {
    const { turn } = this;
    const dates = new Map((await fileDates(files.map(({ id }) => id))).map((each) => [each.id, each]));
    if (turn !== this.turn) return;
    for (const { id, name, folder } of files) {
      const { modified = null, taken = null } = dates.get(id) ?? {};
      this.entries.push({ id, name, folder, modified, taken, row: element('li', { title: `${folder}\\${name}` }) });
    }
    this.arrange();
  }

  private remove(entry: Entry): void {
    if (this.busy) return;
    this.entries = this.entries.filter((each) => each !== entry);
    entry.row.remove();
    void removeImage(entry.id).catch(console.error);
    this.refresh();
  }

  private arrange(): void {
    this.entries = sorted(this.entries, this.order);
    this.list.append(...this.entries.map(({ row }) => row));
    this.refresh();
  }

  private refresh(): void {
    const plans = plan(this.entries, this.options);
    this.empty.hidden = this.entries.length > 0;
    this.list.hidden = !this.entries.length;
    for (const [i, entry] of this.entries.entries()) this.drawRow(entry, plans[i]);
    const changed = plans.filter((each) => each.changed).length;
    const wrong = plans.filter((each) => each.problem).length;
    this.save.textContent = changed ? `파일 ${changed}개 이름 바꾸기` : '이름 바꾸기';
    this.save.disabled = this.busy || !changed || wrong > 0;
    this.back.hidden = !this.last;
    this.back.disabled = this.busy;
    if (!this.entries.length) this.caption.textContent = '';
    else if (wrong) this.caption.textContent = `쓸 수 없는 이름이 ${wrong}개 있습니다. 붉은 줄을 확인해 주세요.`;
    else this.caption.textContent = changed ? `${this.entries.length}개 중 ${changed}개의 이름이 바뀝니다.` : '오른쪽에서 바꿀 방법을 고르세요.';
  }

  private drawRow(entry: Entry, { name, changed, problem, note }: Plan): void {
    entry.row.replaceChildren(
      fileIcon(entry.name),
      element('span', { className: 'rename-old' }, entry.name),
      element('span', { className: 'rename-arrow', ariaLabel: '다음으로 바뀜' }, changed ? '→' : ''),
      element('span', { className: `rename-new${problem ? ' failed' : ''}` }, changed ? name : '그대로', element('small', {}, problem || note)),
      button('×', () => this.remove(entry), { ariaLabel: `${entry.name} 빼기`, title: '목록에서 빼기' }),
    );
    entry.row.classList.toggle('same', !changed);
  }

  private drawPanel(): void {
    const { options } = this;
    const changed = () => (this.result.replaceChildren(), this.refresh());
    const input = (label: string, value: string, set: (value: string) => string, placeholder = '', unit = '') => {
      const field = element('input', { type: 'text', value, placeholder });
      field.oninput = () => {
        const clean = set(field.value);
        if (clean !== field.value) field.value = clean;
        changed();
      };
      return element('label', { className: 'tool-field' }, element('span', {}, label), field, element('small', {}, unit));
    };
    const pills = <T>(name: string, items: [string, T][], now: T, set: (value: T) => void) =>
      element(
        'div',
        { className: 'tool-pills', role: 'group', ariaLabel: name },
        ...items.map(([text, value]) => button(text, () => (set(value), this.drawPanel(), changed()), { ariaPressed: String(value === now) })),
      );
    const digits = (value: string, set: (value: number) => void) => {
      const clean = value.replace(/\D/g, '').slice(0, 6);
      set(Number(clean));
      return clean;
    };
    this.panel.replaceChildren(
      element('p', { className: 'side-note' }, '파일 내용과 확장자는 그대로 두고 이름만 바꿉니다.'),
      element('h3', {}, '원래 이름'),
      pills('원래 이름', [['남기기', true], ['빼기', false]], options.keep, (value) => (options.keep = value)),
      ...(options.keep
        ? [input('찾을 말', options.find, (value) => (options.find = value), '예: IMG_'), input('바꿀 말', options.replace, (value) => (options.replace = value), '비우면 지워집니다')]
        : []),
      element('h3', {}, '앞에 붙이기'),
      input('붙일 말', options.prefix, (value) => (options.prefix = value), '예: 현장사진_'),
      pills<Options['date']>('날짜', [['날짜 없음', 'none'], ['찍은 날', 'taken'], ['수정한 날', 'modified']], options.date, (value) => (options.date = value)),
      element('h3', {}, '번호'),
      pills('번호', [['없음', false], ['뒤에 붙이기', true]], options.number, (value) => (options.number = value)),
      ...(options.number
        ? [
            input('첫 번호', String(options.start), (value) => digits(value, (number) => (options.start = number))),
            pills('자리 수', [['1', 1], ['01', 2], ['001', 3], ['0001', 4]], options.digits, (value) => (options.digits = value)),
            pills<'name' | 'time'>('차례', [['이름 순서', 'name'], ['찍은 순서', 'time']], this.order, (value) => ((this.order = value), this.arrange())),
          ]
        : []),
    );
  }

  private async run(): Promise<void> {
    const plans = plan(this.entries, this.options);
    if (this.busy || plans.some(({ problem }) => problem)) return;
    const changes = this.entries.flatMap(({ id }, i): [number, string][] => (plans[i].changed ? [[id, plans[i].stem]] : []));
    await this.work(() => renameFiles(changes), () => {
      this.last = this.options;
      this.renamed = changes.length;
      this.options = startOptions();
      this.result.replaceChildren(`${changes.length}개의 이름을 바꿨습니다. 이 화면을 닫기 전까지 되돌릴 수 있습니다.`);
    });
  }

  private async undo(): Promise<void> {
    const { last, renamed } = this;
    if (!last) return;
    let count = 0;
    const act = async () => {
      const undone = await undoRename();
      count = undone.count;
      return undone.names;
    };
    await this.work(act, () => {
      this.options = last;
      this.last = undefined;
      const lost = renamed - count;
      this.result.replaceChildren(`${count}개를 원래 이름으로 되돌렸습니다.${lost > 0 ? ` 그사이 옮기거나 지운 ${lost}개는 뺐습니다.` : ''}`);
    });
  }

  private async work(act: () => Promise<[number, string][]>, done: () => void): Promise<void> {
    if (this.busy) return;
    const { turn } = this;
    this.busy = true;
    this.panel.inert = true;
    this.save.disabled = this.back.disabled = true;
    this.result.classList.remove('failed');
    try {
      const names = new Map(await act());
      if (turn !== this.turn) return;
      for (const entry of this.entries) entry.name = names.get(entry.id) ?? entry.name;
      for (const { row, folder, name } of this.entries) row.title = `${folder}\\${name}`;
      done();
      this.drawPanel();
    } catch (error) {
      if (turn !== this.turn) return;
      console.error(error);
      this.result.replaceChildren(`${typeof error === 'string' ? error : '이름을 바꾸지 못했습니다'}.`);
      this.result.classList.add('failed');
    } finally {
      if (turn === this.turn) {
        this.busy = false;
        this.refresh();
      }
      this.panel.inert = false;
    }
  }
}
