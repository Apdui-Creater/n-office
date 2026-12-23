import { ask } from '../dialog.ts';
import { button, element } from '../dom.ts';
import { heading, note } from '../fields.ts';
import { drawIcons, fileIcon, isPhoto } from '../icons.ts';
import { Grid } from '../pdf/grid.ts';
import { closeBench, markUnsaved, openBundle, pickImages, removeBundle, removeImage, saveBundle, type BundleFile, type ImageFile } from '../platform.ts';

/** 화면을 새로 불러와도 이어서 고칠 수 있게 넘기는 모양 */
export interface Draft {
  /** 아직 저장하지 않았으면 null */
  id: number | null;
  name: string;
  files: BundleFile[];
  /** 저장한 뒤에 고쳤다. */
  changed: boolean;
}

export type Use = 'view' | 'show' | 'pdf';

/** 문서 묶음을 만들고 고치는 화면. 파일을 끌어 순서를 바꾸고, 발표를 시작할 페이지를 정한다. */
export class BundleEditor {
  onClose?: () => void;
  onUse?: (use: Use) => void;
  private host: HTMLElement;
  private draft: Draft = { id: null, name: '', files: [], changed: false };
  private name = element('input', { type: 'text', maxLength: 60, placeholder: '묶음 이름', ariaLabel: '묶음 이름' });
  private grid = new Grid<BundleFile>((file) => this.card(file), () => {});
  private caption = element('p', { className: 'tool-caption', role: 'status' });
  private panel = element('div', { className: 'tool-options' });
  private save = button('묶음 저장', () => void this.keep());
  private erase = button('이 묶음 지우기', () => void this.remove());
  private result = element('p', { className: 'tool-result', role: 'status' });
  private uses: HTMLButtonElement[];
  private empty = element('div', { className: 'tool-empty' }, element('p', {}, '함께 볼 문서와 사진을 추가하거나 이 창에 끌어다 놓으세요. 폴더도 됩니다.'));

  constructor(host: HTMLElement) {
    this.host = host;
    const back = button('돌아가기', () => void this.leave(), { className: 'tool-back' });
    back.dataset.icon = 'previous';
    const add = (label: string, folder: boolean, className = '') => button(label, () => void pickImages(folder).catch(console.error), { className });
    this.empty.append(add('파일 추가', false, 'primary'));
    this.name.oninput = () => {
      this.draft.name = this.name.value;
      this.touch();
    };
    this.grid.onMove = (files) => {
      this.draft.files = files;
      this.touch();
      this.draw();
    };
    const use = (label: string, use: Use, className: string) => button(label, () => this.onUse?.(use), { className });
    this.uses = [use('이어서 보기', 'view', 'primary tool-save'), use('이어서 발표', 'show', 'tool-save'), use('한 PDF로 묶기', 'pdf', 'tool-save')];
    this.panel.append(
      element('h2', {}, '문서 묶음'),
      note('담은 순서대로 한 문서처럼 이어서 보고, 찾고, 발표합니다.'),
      heading('순서와 시작 페이지'),
      note('끌어서 순서를 바꿉니다. 시작 페이지를 정하면 발표할 때 그 앞쪽은 건너뜁니다.'),
      heading('노트'),
      note('노트는 문서마다 저장합니다. 문서를 따로 열어도 같은 노트가 나옵니다.'),
      heading('저장'),
      note('파일의 위치만 적어 두고 원본은 옮기거나 바꾸지 않습니다. 저장한 묶음은 홈의 목록에 나옵니다. 이어서 보거나 발표할 때에도 저장합니다.'),
      element('div', { className: 'buttons' }, this.save, this.erase),
      this.result,
    );
    host.append(
      element('header', {}, back, this.name, element('div', { className: 'buttons' }, add('파일 추가', false), add('폴더 추가', true))),
      element(
        'div',
        { className: 'tool-body' },
        element('section', { className: 'tool-middle', ariaLabel: '묶음에 담은 파일' }, this.empty, this.grid.box, this.caption),
        element('section', { ariaLabel: '할 일' }, this.panel, element('div', { className: 'tool-finish' }, ...this.uses)),
      ),
    );
    drawIcons(host);
  }

  get open(): boolean {
    return !this.host.hidden;
  }

  get current(): Draft {
    return this.draft;
  }

  /** 저장한 묶음을 열거나 새로 만든다. */
  async show(id: number | null): Promise<void> {
    const { name, files } = await openBundle(id);
    this.restore({ id, name, files, changed: false });
  }

  restore(draft: Draft): void {
    this.draft = draft;
    this.host.hidden = false;
    this.name.value = draft.name;
    this.result.textContent = '';
    this.draw();
  }

  add(files: ImageFile[]): void {
    if (!files.length) return;
    this.draft.files = [...this.draft.files, ...files.map((file) => ({ file, start: 0, missing: false }))];
    this.touch();
    this.draw();
  }

  async close(): Promise<void> {
    this.host.hidden = true;
    this.grid.show([]);
    this.onClose?.();
    await closeBench();
  }

  /** 이름을 짓지 않았으면 첫 파일의 이름을 쓴다. */
  get title(): string {
    const { name, files } = this.draft;
    if (name.trim()) return name.trim();
    const first = files[0]?.file.name.replace(/\.[^.]+$/, '') ?? '새 묶음';
    return files.length > 1 ? `${first} 외 ${files.length - 1}개` : first;
  }

  private touch(): void {
    this.draft.changed = true;
    this.result.textContent = '';
    this.result.classList.remove('failed');
    this.enable();
  }

  private async leave(): Promise<void> {
    if (await this.settle()) await this.close();
  }

  /** 저장하지 않은 것이 있으면 어떻게 할지 묻는다. 그만두지 않으면 참 */
  async settle(): Promise<boolean> {
    if (!this.unsaved) return true;
    const answer = await ask('묶음을 저장할까요?', `"${this.title}"에서 바꾼 것을 아직 저장하지 않았습니다.`, '취소', '저장 안 함', '저장');
    return answer === 1 || (answer === 2 && (await this.keep()));
  }

  private get unsaved(): boolean {
    return this.draft.changed && this.draft.files.length > 0;
  }

  /** 새로 만들었거나 고친 것이 있으면 저장하고 묶음의 번호를 준다. 저장하지 못했으면 null */
  async stored(): Promise<number | null> {
    const { id, changed } = this.draft;
    if (id !== null && !changed) return id;
    return (await this.keep()) ? this.draft.id : null;
  }

  private async keep(): Promise<boolean> {
    const { draft } = this;
    const name = this.title;
    try {
      draft.id = await saveBundle(draft.id, name, draft.files.map(({ file, start }) => [file.id, start]));
    } catch (error) {
      console.error(error);
      this.result.textContent = '묶음을 저장하지 못했습니다. 프로그램을 다시 켜고 해 보세요.';
      this.result.classList.add('failed');
      return false;
    }
    draft.name = this.name.value = name;
    draft.changed = false;
    this.result.textContent = '저장했습니다. 홈의 문서 묶음 목록에서 다시 열 수 있습니다.';
    this.enable();
    return true;
  }

  private async remove(): Promise<void> {
    const { id } = this.draft;
    if (id === null) return;
    const answer = await ask('이 묶음을 지울까요?', '묶음 이름과 파일 목록만 지웁니다. 원본 파일과 노트는 그대로 남습니다.', '취소', '지우기');
    if (answer !== 1) return;
    try {
      await removeBundle(id);
    } catch (error) {
      console.error(error);
      this.result.textContent = '묶음을 지우지 못했습니다. 프로그램을 다시 켜고 해 보세요.';
      this.result.classList.add('failed');
      return;
    }
    await this.close();
  }

  private draw(): void {
    const { files } = this.draft;
    this.grid.show(files);
    this.empty.hidden = files.length > 0;
    this.grid.box.hidden = !files.length;
    for (const [i, file] of files.entries()) this.grid.card(file)!.querySelector('.bundle-order')!.textContent = String(i + 1);
    const missing = files.filter((file) => file.missing).length;
    this.caption.textContent = files.length ? `파일 ${files.length}개${missing ? ` · ${missing}개는 찾을 수 없습니다. 옮겼다면 빼고 다시 추가해 주세요.` : ''}` : '';
    this.enable();
  }

  private enable(): void {
    const { id, files, changed } = this.draft;
    const none = files.every(({ missing }) => missing);
    for (const use of this.uses) use.disabled = none;
    this.save.disabled = !files.length || (id !== null && !changed);
    this.erase.hidden = id === null;
    void markUnsaved('bundle', this.unsaved).catch(console.error);
  }

  private card(item: BundleFile): HTMLElement {
    const { file, missing } = item;
    const drop = button('', () => this.drop(item), { className: 'card-tool', ariaLabel: `${file.name} 빼기`, title: '묶음에서 빼기' });
    drop.dataset.icon = 'erase';
    const start = element('input', { type: 'text', inputMode: 'numeric', value: String(item.start + 1), ariaLabel: `${file.name} 발표 시작 페이지`, className: 'card-tool' });
    start.onchange = () => {
      const page = Math.min(9999, Math.max(1, Number.parseInt(start.value, 10) || 1));
      start.value = String(page);
      if (page - 1 === item.start) return;
      item.start = page - 1;
      this.touch();
    };
    const card = element(
      'div',
      { className: 'card bundle-card', title: `${file.folder}\\${file.name}`, tabIndex: 0 },
      element('span', { className: 'bundle-order' }),
      fileIcon(file.name),
      element('div', { className: 'card-label' }, element('b', {}, file.name), element('small', { className: missing ? 'failed' : '' }, missing ? '파일을 찾을 수 없음' : file.folder)),
      ...(isPhoto(file.name) ? [] : [element('label', { className: 'card-tool bundle-start' }, '발표 시작 페이지', start)]),
      element('div', { className: 'card-tools' }, drop),
    );
    card.onkeydown = (event) => {
      if (event.target !== card || !event.altKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      this.step(item, event.key === 'ArrowLeft' ? -1 : 1);
      card.focus();
    };
    drawIcons(card);
    return card;
  }

  private step(item: BundleFile, by: number): void {
    const files = [...this.draft.files];
    const from = files.indexOf(item);
    if (!files[from + by]) return;
    [files[from], files[from + by]] = [files[from + by], files[from]];
    this.grid.onMove!(files);
  }

  private drop(item: BundleFile): void {
    this.draft.files = this.draft.files.filter((each) => each !== item);
    void removeImage(item.file.id).catch(console.error);
    this.touch();
    this.draw();
  }
}
