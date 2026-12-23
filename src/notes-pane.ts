import { ask } from './dialog.ts';
import { button, element } from './dom.ts';
import type { Notebook, Notes, SaveState } from './notebook.ts';
import type { Note } from './note-links.ts';
import { prefs, stepSize } from './prefs.ts';
import type { PageView } from './viewer.ts';

const SAVE_TEXT: Record<SaveState, string> = {
  idle: '',
  saving: '저장하는 중',
  saved: '저장됨',
  failed: '저장하지 못했습니다. 다시 시도하는 중',
};

/** 글 칸을 한 페이지의 노트에 잇는다. 문서 화면과 발표자 화면이 함께 쓴다. */
export function bindNote(area: HTMLTextAreaElement, state: HTMLElement, notebook: Notes): { show(page: number): void } {
  let page = -1;
  area.oninput = () => notebook.write(page, area.value);
  return {
    show(next) {
      page = next;
      const locked = notebook.isLocked(page);
      area.disabled = !notebook.ready || locked;
      area.placeholder = !notebook.ready
        ? '노트를 페이지에 맞추는 중입니다…'
        : locked
          ? '이 문서가 다른 탭이나 창에도 열려 있어, 여기서는 노트를 볼 수만 있습니다. 고치려면 그곳에서 고치거나, 그곳을 닫고 다시 열어 주세요.'
          : '이 페이지에서 말할 내용을 적어 두세요.';
      const text = notebook.textAt(page);
      // 쓰는 중에 같은 글을 다시 넣으면 커서가 끝으로 간다.
      if (area.value !== text) area.value = text;
      state.textContent = SAVE_TEXT[notebook.state];
      state.classList.toggle('failed', notebook.state === 'failed');
    },
  };
}

/** 지금 보는 페이지. 묶음에서는 그 문서 안에서 센 페이지다. */
export type Place = Pick<PageView, 'current' | 'goTo'>;

/** 오른쪽 칸. 지금 보는 페이지의 노트를 쓰고, 문서가 바뀌었으면 연결을 확인한다. */
export class NotesPane {
  onToggle?: (open: boolean) => void;
  private host: HTMLElement;
  private view: Place;
  private notebook: Notebook;
  private title = element('h3');
  private alert = button('', () => this.review(true), { className: 'limit' });
  private message = element('p', { className: 'side-note' });
  private writing: HTMLElement;
  private reviewing = element('div', { className: 'review', hidden: true });
  private linkHere: HTMLButtonElement[] = [];
  private area = element('textarea', { ariaLabel: '발표노트' });
  private note: { show(page: number): void };

  constructor(host: HTMLElement, view: Place, notebook: Notebook) {
    this.host = host;
    this.view = view;
    this.notebook = notebook;
    const state = element('span', { className: 'note-state' });
    this.note = bindNote(this.area, state, notebook);
    this.area.style.fontSize = `${prefs().noteSize}px`;
    const resize = (by: number) => () => (this.area.style.fontSize = `${stepSize('noteSize', by)}px`);
    this.writing = element(
      'div',
      { className: 'writing' },
      this.area,
      element(
        'div',
        { className: 'note-tools' },
        button('불러오기', () => void this.run(() => this.import())),
        button('내보내기', () => void this.run(() => this.export('json'), false), { title: '다른 PC에서 불러올 수 있는 파일로 저장합니다' }),
        button('텍스트로 저장', () => void this.run(() => this.export('txt'), false)),
        ...(notebook.hasFileNotes
          ? [button('파일의 노트 가져오기', () => void this.run(() => this.fill()), { title: '노트가 없는 페이지만 채웁니다' })]
          : []),
        button('모두 지우기', () => void this.run(() => this.clear())),
      ),
    );
    host.replaceChildren(
      element(
        'header',
        {},
        this.title,
        state,
        button('가−', resize(-1), { ariaLabel: '노트 글자 작게' }),
        button('가+', resize(1), { ariaLabel: '노트 글자 크게' }),
        button('×', () => this.toggle(false), { className: 'side-close', ariaLabel: '노트 칸 닫기' }),
      ),
      this.alert,
      this.message,
      this.writing,
      this.reviewing,
    );
    host.hidden = !prefs().notesOpen;
    this.refresh();
  }

  get open(): boolean {
    return !this.host.hidden;
  }

  toggle(open = !this.open): void {
    this.host.hidden = !open;
    this.update();
    if (open && this.reviewing.hidden) this.area.focus();
    this.onToggle?.(open);
  }

  /** 보는 페이지가 바뀌었을 때 부른다. */
  update(): void {
    if (!this.open) return;
    const page = this.view.current;
    this.title.textContent = `노트 · ${page + 1}페이지`;
    this.note.show(page);
    for (const here of this.linkHere) here.textContent = `지금 보는 ${page + 1}페이지에 연결`;
  }

  /** 노트나 연결이 바뀌었을 때 부른다. */
  refresh(): void {
    const { unsure, needsReview } = this.notebook;
    this.alert.textContent = `노트 ${unsure.length}개의 연결 확인`;
    this.alert.hidden = this.notebook.locked || !unsure.length || !this.reviewing.hidden;
    this.alert.classList.toggle('calm', !needsReview);
    this.update();
  }

  /** 저장된 노트를 읽지 못했다. 덮어쓰지 않도록 고칠 수 없게 둔다. */
  fail(): void {
    this.message.textContent = '저장된 노트를 읽지 못했습니다. 문서를 닫았다가 다시 열어 주세요.';
  }

  review(open: boolean): void {
    this.reviewing.hidden = !open;
    this.writing.hidden = open;
    this.message.textContent = '';
    if (open) {
      this.host.hidden = false;
      this.drawReview();
      this.onToggle?.(true);
    }
    this.refresh();
  }

  private drawReview(): void {
    const { notebook } = this;
    const { unsure } = notebook;
    const act = (change: () => void) => () => {
      change();
      this.drawReview();
    };
    this.linkHere = [];
    const item = (note: Note) => {
      const here = button('', act(() => notebook.link(note, this.view.current)));
      this.linkHere.push(here);
      const pages = note.page !== null ? [note.page] : (note.candidates ?? []);
      return element(
        'li',
        {},
        element('p', { className: 'note-text' }, note.text),
        element('p', { className: 'side-note' }, [note.from !== undefined && `이전 ${note.from + 1}페이지`, note.excerpt.slice(0, 60)].filter(Boolean).join(' · ')),
        element(
          'div',
          { className: 'buttons' },
          ...pages.map((page) => button(`${page + 1}페이지 보기`, () => this.view.goTo(page))),
          here,
          ...(note.page === null ? [button('버리기', act(() => notebook.discard(note)))] : []),
        ),
      );
    };
    const group = (title: string, notes: Note[]) =>
      notes.length ? [element('h4', {}, `${title} ${notes.length}개`), element('ul', {}, ...notes.map(item))] : [];
    const left = unsure.filter((note) => note.page === null);
    this.reviewing.replaceChildren(
      ...group(
        '자동으로 연결한 노트',
        unsure.filter((note) => note.page !== null),
      ),
      ...group(
        '페이지를 골라야 하는 노트',
        left.filter((note) => note.candidates?.length),
      ),
      ...group(
        '연결하지 못한 노트',
        left.filter((note) => !note.candidates?.length),
      ),
      ...(unsure.length ? [] : [element('p', { className: 'side-note' }, '확인할 노트가 없습니다.')]),
      element(
        'div',
        { className: 'buttons' },
        ...(left.some(({ from }) => from !== undefined)
          ? [button('남은 노트를 이전 페이지 번호로 연결', act(() => notebook.linkAllByNumber()))]
          : []),
        ...(notebook.canRevert
          ? [button('이전 연결로 되돌리기', act(() => notebook.revert()), { title: '다시 누르면 지금 연결로 돌아옵니다' })]
          : []),
        button('확인 완료', () => {
          notebook.confirm();
          this.review(false);
        }),
      ),
    );
    this.update();
  }

  private async run(work: () => Promise<string>, changes = true): Promise<void> {
    if (changes && this.notebook.locked) return void (this.message.textContent = '이 문서가 다른 탭이나 창에도 열려 있어 노트를 고칠 수 없습니다.');
    this.message.textContent = await work().catch((error) => {
      console.error(error);
      return '처리하지 못했습니다. 파일 위치와 권한을 확인해 주세요.';
    });
  }

  private async export(kind: 'json' | 'txt'): Promise<string> {
    if (!this.notebook.notes.length) return '저장할 노트가 없습니다.';
    return (await this.notebook.exportAs(kind)) ? '노트를 저장했습니다.' : '';
  }

  private async import(): Promise<string> {
    const { notebook } = this;
    const file = await notebook.pickFile();
    if (file === null) return '';
    if (!file) return 'N-Vkit에서 내보낸 노트 파일이 아닙니다.';
    if (!notebook.isFromHere(file)) {
      const answer = await ask(
        '다른 문서에서 쓴 노트입니다',
        `"${file.document.name}"에서 내보낸 노트입니다. 이 문서에서 글이 같은 페이지를 찾아 연결할까요?`,
        '취소',
        '이 문서에 연결',
      );
      if (answer !== 1) return '';
    }
    await notebook.add(file);
    if (notebook.needsReview) this.review(true);
    return `노트 ${file.notes.length}개를 불러왔습니다.`;
  }

  private async fill(): Promise<string> {
    const count = await this.notebook.fillFromFile();
    return count ? `파일에서 노트 ${count}개를 가져왔습니다.` : '새로 가져올 노트가 없습니다.';
  }

  private async clear(): Promise<string> {
    if (!this.notebook.notes.length) return '지울 노트가 없습니다.';
    const answer = await ask(
      '이 문서의 노트를 모두 지울까요?',
      '이전 연결 기록까지 지우며 되돌릴 수 없습니다. 원본 문서와 따로 내보낸 노트 파일은 그대로 남습니다.',
      '취소',
      '모두 지우기',
    );
    if (answer !== 1) return '';
    await this.notebook.clear();
    return '노트를 지웠습니다.';
  }
}
