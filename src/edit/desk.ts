import { ask, askAt, dialogOpen } from '../dialog.ts';
import { button, element } from '../dom.ts';
import { DocumentError } from '../errors.ts';
import { drawIcons } from '../icons.ts';
import { backups, beginEdit, dropDraft, keepDraft, markEdited, readDraft, restoreBackup, saveDocument, saveDocumentAs } from '../platform.ts';
import { when } from '../when.ts';
import type { Editor, EditState, Spot } from './editor.ts';
import { checkEditable, whyNotOpened } from './guard.ts';

/** 손을 멈추고 이만큼 지나면 초안을 적는다. 쉬지 않고 쓰면 DRAFT_MOST 마다 적는다. */
const DRAFT_REST = 5_000;
const DRAFT_MOST = 60_000;

/** 부품은 크므로 고치기 시작할 때 받는다. */
const EDITORS: Record<string, (host: HTMLElement, data: ArrayBuffer, name: string) => Promise<Editor>> = {
  docx: async (...given) => (await import('./word.ts')).WordEditor.open(...given),
  xlsx: async (...given) => (await import('./sheet.ts')).SheetEditor.open(...given),
  pptx: async (...given) => (await import('./slide.ts')).SlideEditor.open(...given),
};
export const canEdit = (format = ''): boolean => format in EDITORS;

/** 원본에 저장하지 못한 까닭. src-tauri/src/edit.rs 와 같아야 한다. */
const REASONS: Record<string, string> = {
  changed: '저장하는 동안 다른 프로그램이 이 파일을 거듭 바꾸고 있습니다. 잠시 뒤에 다시 저장해 주세요.',
  'read-only': '읽기 전용 파일이거나 이 폴더에 쓸 권한이 없습니다.',
  busy: '다른 프로그램이 이 파일을 열어 두고 있습니다. 그 프로그램에서 닫은 뒤 다시 저장해 주세요.',
  open: '그 파일은 N-Vkit의 다른 탭에 열려 있습니다. 그 탭을 닫거나 다른 이름을 골라 주세요.',
};
const reason = (error: unknown): string => REASONS[String(error)] ?? '저장할 자리가 모자라거나 드라이브에 연결할 수 없습니다.';

/** 문서를 고치는 화면. 저장하면 원본이 바뀌고, 고치기 전의 파일은 백업으로 남는다. */
export class Desk {
  /** 다 고치고 보기로 돌아갈 때 불린다. */
  onLeave?: (spot: Spot) => void;
  /** 다른 이름으로 저장해 문서의 이름이 바뀌었다. */
  onRename?: (name: string) => void;

  private host: HTMLElement;
  private editor: Editor | undefined;
  private refresh: (() => void) | undefined;
  private name = '';
  private format = '';
  /** 고친 횟수. 저장하는 동안 더 고쳤는지 안다. */
  private edits = 0;
  /** 원본의 관계가 가리키지만 처음부터 없던 것 */
  private missing = new Set<string>();
  /** 초안에서 되살려, 부품은 모르지만 아직 저장하지 않은 것 */
  private restored = false;
  private readOnly = false;
  /** 원본에 처음 저장했을 때 한 번만, 고치기 전 파일이 어디 있는지 알린다. */
  private hint = '. 고치기 전 파일은 [이전 파일]에 있습니다';
  /** 이번 저장이 새 파일로 갔는가. 새 파일에는 고치기 전의 것이 없다. */
  private renamed = false;
  private saving: Promise<boolean> | undefined;
  private marked = false;
  private draftTimer: number | undefined;
  private draftedAt = 0;
  /** 적고 있는 초안. 저장이 지운 뒤에 늦게 적히지 않도록 저장이 기다린다. */
  private drafting: Promise<unknown> | undefined;

  private saveButton = this.tool('save', '저장', '원본 파일에 저장합니다 (Ctrl+S)', () => void this.save());
  private undoButton = this.tool('undo', '되돌리기', '되돌리기 (Ctrl+Z)', () => this.editor?.undo());
  private redoButton = this.tool('redo', '다시 하기', '다시 하기 (Ctrl+Y)', () => this.editor?.redo());
  private status = element('span', { className: 'edit-status', role: 'status' });
  private place = element('span', { className: 'edit-place' });
  private zoom = element('span', {});

  constructor(host: HTMLElement) {
    this.host = host;
  }

  get open(): boolean {
    return !this.host.hidden;
  }

  /** 보던 자리에서 고치기 시작한다. 고칠 수 없는 문서면 까닭을 던진다. */
  async show(data: ArrayBuffer, name: string, format: string, spot: Spot): Promise<void> {
    this.missing = await checkEditable(data);
    const { draft, read_only } = await beginEdit();
    let content: ArrayBuffer = data;
    this.restored = false;
    if (draft !== null) {
      const later = draft.changed ? ' 그 뒤에 이 파일이 바뀌었습니다. 이어서 고치면 바뀌기 전의 내용이 열립니다.' : '';
      // 지운 초안은 되살릴 수 없으므로 Enter 로는 지워지지 않게 한다.
      const answer = await askAt(draft.changed ? 0 : 2, '저장하지 못한 내용이 있습니다', `${when(draft.at)}에 고치다가 저장하지 못하고 꺼졌습니다. 그 내용부터 이어서 고칠까요?${later}`, '나중에', '초안 지우기', '이어서 고치기');
      if (answer === 2) {
        content = await readDraft();
        this.restored = true;
      } else if (answer === 1) await dropDraft();
      else throw new DocumentError('', '');
    }
    this.name = name;
    this.format = format;
    this.readOnly = read_only;
    this.edits = 0;
    const paper = element('div', { className: 'edit-paper' });
    const bar = element('div', { className: 'edit-bar', role: 'toolbar', ariaLabel: '글자와 문단 모양' });
    this.host.replaceChildren(this.top(), bar, element('div', { className: 'edit-body' }, paper));
    drawIcons(this.host);
    this.say('문서를 여는 중입니다…');
    const editor = (this.editor = await EDITORS[format](paper, content, name).catch(async (error) => {
      throw await whyNotOpened(content, error);
    }));
    this.refresh = editor.tools(bar);
    editor.onChange = (state) => this.follow(state);
    let lost = '';
    editor.onEdit = () => {
      this.edits++;
      // 고치기 시작하면 자리 안내는 지난 일이다.
      if (lost && this.status.textContent!.endsWith(lost)) this.say(this.status.textContent!.slice(0, -lost.length).replace(/\. $/, ''));
      lost = '';
      this.planDraft();
    };
    // 보던 자리를 찾지 못해도 처음부터 고칠 수 있다.
    await Promise.resolve(spot)
      .then((to) => editor.goTo(to))
      .catch((error) => {
        console.error(error);
        lost = '보던 자리를 찾지 못해 처음부터 보여 줍니다';
      });
    // 되살린 내용은 처음부터 저장하지 않은 것이라 follow 가 다른 말을 적는다. 그 뒤에 알린다.
    const about = [read_only && '이 파일에는 저장할 수 없습니다. [다른 이름으로]를 쓰세요', !read_only && this.restored && '되살린 내용입니다. 아직 저장하지 않았습니다', lost];
    this.follow(editor.state);
    this.say(about.filter(Boolean).join('. '));
    addEventListener('keydown', this.key, { capture: true });
    editor.focus();
  }

  private top(): HTMLElement {
    const zoom = (by: number) => this.editor?.zoom(this.editor.state.zoom + by);
    const out = button('', () => zoom(-10), { title: '축소', ariaLabel: '축소' });
    out.dataset.icon = 'out';
    const into = button('', () => zoom(10), { title: '확대', ariaLabel: '확대' });
    into.dataset.icon = 'in';
    return element(
      'div',
      { className: 'edit-top' },
      this.tool('done', '수정 끝내기', '고치기를 끝내고 보기로 돌아갑니다', () => void this.leave()),
      this.saveButton,
      this.tool('save-as', '다른 이름으로', '새 파일로 저장하고 그 파일을 이어서 고칩니다 (F12)', () => void this.saveAs()),
      this.tool('history', '이전 파일', '고치기 전에 남겨 둔 파일로 되돌립니다', () => void this.history().catch(console.error)),
      this.undoButton,
      this.redoButton,
      this.status,
      this.place,
      element('span', { className: 'pill' }, out, this.zoom, into),
    );
  }

  private tool(icon: string, label: string, title: string, act: () => void): HTMLButtonElement {
    const made = button('', act, { title });
    made.dataset.icon = icon;
    made.append(element('span', {}, label));
    return made;
  }

  private say(text: string): void {
    this.status.textContent = text;
  }

  private get dirty(): boolean {
    return this.restored || !!this.editor?.dirty;
  }

  private follow({ place, zoom, canUndo, canRedo, refused }: EditState): void {
    this.refresh?.();
    this.undoButton.disabled = !canUndo;
    this.redoButton.disabled = !canRedo;
    this.saveButton.disabled = this.readOnly || !this.dirty;
    this.place.textContent = place;
    this.zoom.textContent = `${Math.round(zoom)}%`;
    if (refused) this.say(refused);
    if (this.dirty === this.marked) return;
    this.marked = this.dirty;
    void markEdited(this.marked).catch(console.error);
    if (this.marked && !this.readOnly && !refused) this.say('저장하지 않은 내용이 있습니다');
  }

  private planDraft(): void {
    clearTimeout(this.draftTimer);
    const waited = performance.now() - this.draftedAt;
    this.draftTimer = window.setTimeout(() => void this.draft().catch(console.error), waited > DRAFT_MOST ? 0 : DRAFT_REST);
  }

  private async draft(): Promise<void> {
    if (!this.editor || !this.dirty || this.saving) return;
    this.draftedAt = performance.now();
    const data = await this.editor.bytes();
    if (this.saving) return;
    if (!data) return this.planDraft();
    this.drafting = keepDraft(data).finally(() => (this.drafting = undefined));
    await this.drafting;
  }

  /** 저장했으면 true. 누른 채로 여러 번 불려도 한 번만 저장한다. */
  save(): Promise<boolean> {
    if (!this.dirty) return Promise.resolve(true);
    return (this.saving ??= this.store((data) => this.toOriginal(data)).finally(() => this.stored()));
  }

  private saveAs(): Promise<boolean> {
    return (this.saving ??= this.store((data) => this.toNew(data)).finally(() => this.stored()));
  }

  private stored(): void {
    this.saving = undefined;
    // 저장하지 못했으면 멈춰 둔 초안을 다시 적는다.
    if (this.editor && this.dirty) this.planDraft();
  }

  private async store(write: (data: Uint8Array) => Promise<boolean>): Promise<boolean> {
    const editor = this.editor;
    if (!editor) return false;
    clearTimeout(this.draftTimer);
    const before = this.status.textContent!;
    this.say('저장하는 중입니다…');
    // 조합하던 한글을 문서에 넣은 뒤에 저장한다.
    const unfit = await editor.settle();
    if (unfit) {
      this.say(`${unfit}. 저장하지 않았습니다`);
      return false;
    }
    const concern = editor.concern();
    if (concern && (await ask('새로 오류가 나거나 값이 빈 칸이 있습니다', `${concern}. 그대로 저장할까요?`, '계속 고치기', '저장')) !== 1) {
      this.say(before);
      return false;
    }
    await this.drafting?.catch(() => {});
    this.renamed = false;
    const edits = this.edits;
    let data: Uint8Array;
    try {
      data = await editor.checked(this.missing);
    } catch (error) {
      console.error(error);
      this.say('저장하지 못했습니다');
      await ask('저장하지 않았습니다', '저장할 내용을 다시 열어 보니 화면의 문서와 달랐습니다. 내용을 잃지 않도록 저장하지 않았고, 원본 파일은 그대로입니다. 방금 고친 것을 되돌린 뒤 다시 저장해 보세요.', '확인');
      return false;
    }
    for (;;) {
      try {
        if (await write(data)) break;
        this.say(before);
        return false;
      } catch (error) {
        console.error(error);
        this.say('저장하지 못했습니다');
        const other = await ask('저장하지 못했습니다', `${reason(error)} 원본 파일은 그대로입니다.`, '확인', '다른 이름으로 저장');
        if (other !== 1) return false;
        write = (data) => this.toNew(data);
      }
    }
    this.finish(edits, !this.renamed);
    return true;
  }

  /** 저장할 곳을 물어 새 파일로 저장한다. 그 뒤로는 그 파일을 고친다. */
  private async toNew(data: Uint8Array): Promise<boolean> {
    const name = await saveDocumentAs(data);
    if (name === null) return false;
    this.name = name;
    this.readOnly = false;
    this.renamed = true;
    this.editor!.rename(name);
    this.onRename?.(name);
    return true;
  }

  private finish(edits: number, original: boolean): void {
    const editor = this.editor!;
    this.restored = false;
    this.say(`${when(Date.now())}에 저장했습니다${original ? this.hint : ''}`);
    if (original) this.hint = '';
    // 저장하는 사이에 더 고친 것은 저장하지 않은 것으로 남긴다.
    if (edits === this.edits) editor.saved();
    this.marked = !this.dirty;
    this.follow(editor.state);
  }

  private async toOriginal(data: Uint8Array): Promise<boolean> {
    // 덮어쓰기로 한 뒤에 또 바뀌면 다시 묻는다.
    for (let force = false; ; force = true) {
      try {
        await saveDocument(data, force);
        return true;
      } catch (error) {
        if (error !== 'changed') throw error;
      }
      const answer = await ask('그사이 파일이 바뀌었습니다', '이 문서를 연 뒤에 다른 프로그램이 같은 파일을 고쳤거나 옮겼습니다. 덮어쓰면 그 내용은 백업으로만 남습니다.', '취소', '다른 이름으로 저장', '덮어쓰기');
      if (answer === 1) return this.toNew(data);
      if (answer !== 2) return false;
    }
  }

  /** 저장하지 않은 것이 있으면 묻는다. 그만두면 false */
  async settle(): Promise<boolean> {
    if (!this.open || !this.editor) return true;
    await this.saving;
    if (!this.dirty) return true;
    const answer = await ask(`"${this.name}"을(를) 저장할까요?`, '저장하지 않으면 고친 내용이 사라집니다.', '계속 고치기', '저장하지 않기', '저장');
    if (answer === 2) return this.readOnly ? this.saveAs() : this.save();
    if (answer !== 1) return false;
    clearTimeout(this.draftTimer);
    await this.drafting?.catch(() => {});
    await markEdited(false).catch(console.error);
    await dropDraft().catch(console.error);
    return true;
  }

  /** 자리를 알 수 없으면 첫 페이지로 돌아간다. */
  private get spot(): Spot {
    try {
      return this.editor!.spot;
    } catch (error) {
      console.error(error);
      return { page: 0 };
    }
  }

  private async leave(): Promise<void> {
    if (await this.settle()) this.onLeave?.(this.spot);
  }

  /** 백업 목록을 보여 주고, 고르면 그 파일로 되돌린다. */
  private async history(): Promise<void> {
    const times = await backups();
    if (!times.length) {
      await ask('남겨 둔 파일이 없습니다', '이 문서를 고쳐서 저장하면, 고치기 전의 파일을 이 PC에 따로 남겨 둡니다.', '확인');
      return;
    }
    const picked = await new Promise<number | undefined>((resolve) => {
      const close = (at?: number) => {
        dialog.remove();
        resolve(at);
      };
      const rows = times.map((at) => button(`${new Date(at).toLocaleString('ko-KR', { dateStyle: 'long', timeStyle: 'short' })}에 저장하기 전의 파일`, () => close(at)));
      const cancel = button('취소', () => close());
      const dialog = element(
        'dialog',
        { className: 'ask' },
        element('h2', {}, '어느 때의 파일로 되돌릴까요?'),
        element('p', {}, '[수정]을 누르고 처음 저장할 때마다, 고치기 전의 파일을 남겨 둔 것입니다. 되돌리면 지금 파일도 남겨 두므로 다시 돌아올 수 있습니다.'),
        element('div', { className: 'edit-history' }, ...rows),
        element('div', { className: 'buttons' }, cancel),
      );
      dialog.oncancel = () => close();
      document.body.append(dialog);
      dialog.showModal();
      cancel.focus();
    });
    if (picked === undefined) return;
    if (this.dirty && (await ask('저장하지 않은 내용이 있습니다', '되돌리면 저장하지 않은 내용은 사라지고, 다시 살릴 수 없습니다.', '취소', '그래도 되돌리기')) !== 1) return;
    try {
      await restoreBackup(picked);
    } catch (error) {
      console.error(error);
      await ask('되돌리지 못했습니다', reason(error), '확인');
      return;
    }
    clearTimeout(this.draftTimer);
    await markEdited(false).catch(console.error);
    this.onLeave?.(this.spot);
  }

  /** 부품이 스스로 파일을 열거나 저장하거나 도움말을 띄우는 단축키를 먼저 가로챈다. */
  private key = (event: KeyboardEvent): void => {
    if (!this.open || dialogOpen()) return;
    const control = event.ctrlKey && !event.altKey;
    const menu = event.key === 'Escape' && this.host.querySelector<HTMLElement>('.edit-bar :popover-open');
    const act =
      menu ? () => menu.hidePopover() :
      control && event.code === 'KeyS' ? () => void (event.shiftKey ? this.saveAs() : this.save())
      : event.key === 'F12' ? () => void this.saveAs()
      : control && event.code === 'KeyP' ? () => void ask('여기서는 인쇄할 수 없습니다', `저장하고 [수정 끝내기]를 누른 뒤 [도구]의 [${this.format === 'pptx' ? 'PDF로 바꾸기' : '문서를 PDF로'}]로 PDF를 만들어 인쇄해 주세요.`, '확인')
      : this.editor?.unwanted(event) ? () => {}
      : undefined;
    if (!act) return;
    event.preventDefault();
    event.stopPropagation();
    act();
  };
}
