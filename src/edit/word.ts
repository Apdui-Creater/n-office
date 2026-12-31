import type { EditorView } from 'prosemirror-view';
import { createWordEditorState, loadDocument, mountEditor, type EditorBinding } from 'docx-vanilla-viewer';
import { WordBar } from './bar.ts';
import { authorName, ChangesPane, type Display } from './changes.ts';
import { Controls } from './controls.ts';
import { nameDialogs } from './dialogs.ts';
import type { Editor, EditState, Spot } from './editor.ts';
import { keepLookOnEnter } from './enter.ts';
import { followKoreanFonts } from './fonts.ts';
import { countOutside, openTracks, tidyTracks } from './tracks.ts';
import { solid } from './spot.ts';
import { keepInsertions, keepRecording } from './struck.ts';
import { checkPackage, tally } from './guard.ts';

/** 부품으로 넘기는 Ctrl 단축키. W 는 탭을 닫는다. */
const PASSED = new Set([...'ZYXCVABIULERJFHKW'].map((letter) => `Key${letter}`));

/** 부품의 제목 줄과 도구 줄, 상태 줄은 보이지 않게 둔다. 명령은 Controls 가 대신 누르므로 지우지는 않는다. */
const HIDE = `
  office-ui-status-bar { display: none !important; }
  .dve-titlebar, .dve-ribbon { position: absolute !important; inset: 0 auto auto 0; width: 1600px; height: 0 !important; min-height: 0 !important; overflow: hidden; visibility: hidden !important; pointer-events: none; }
  .dve-ribbon * { visibility: hidden !important; }
  .dve-dialog input, .dve-dialog select { min-width: 0; max-width: 100%; box-sizing: border-box; }
`;

/**
 * Word 편집 부품을 감싼 틀. 화면 쪽은 이것만 쓴다. 부품을 바꾸더라도 여기까지만 고치면 되게 한다.
 * 부품은 인터넷을 쓰는 기능(공유, 글꼴 내려받기, 클라우드, 메일)을 켜지 않은 채로 띄운다.
 */
export class WordEditor implements Editor {
  onChange?: (state: EditState) => void;
  onEdit?: () => void;
  private controls: Controls;
  private binding: EditorBinding;
  private stop: () => void;
  private changes: ChangesPane;
  /** 이 창에서 수정내역에 적은 이름 */
  private authors = new Set<string>();
  /** 마지막으로 글을 쓰던 자리. 본문과 머리말, 표가 저마다 다른 칸일 수 있다. */
  private writing: HTMLElement | undefined;

  private constructor(binding: EditorBinding) {
    this.binding = binding;
    const root = binding.element.shadowRoot!;
    const style = document.createElement('style');
    style.textContent = HIDE;
    root.append(style);
    const unname = nameDialogs(root, { 'dve-font-dialog': '글자', 'dve-paragraph-dialog': '문단' });
    root.addEventListener('focusin', ({ target }) => {
      if (target instanceof HTMLElement && target.isContentEditable) this.writing = target;
    });
    this.controls = new Controls(root);
    root.addEventListener('keydown', (event) => {
      const { ctrlKey, code } = event as KeyboardEvent;
      if (ctrlKey && code === 'KeyH') this.controls.startSearch();
    }, { capture: true });
    const { element } = binding;
    const { authors } = this;
    authors.add(element.reviewAuthor);
    this.changes = new ChangesPane({
      view: () => this.view,
      get display() {
        return element.reviewDisplay as Display;
      },
      set display(value) {
        element.reviewDisplay = value;
      },
      get author() {
        return element.reviewAuthor;
      },
      set author(value) {
        element.reviewAuthor = value;
        authors.add(value);
      },
      outside: () => countOutside(element.documentModel),
      back: () => this.focus(),
    });
    const state = createWordEditorState(binding.element);
    const stop = state.subscribe(() => {
      this.changes.refresh();
      this.onChange?.(this.state);
    });
    this.stop = () => (unname(), stop(), state.dispose());
    binding.element.addEventListener('document-change', () => {
      this.changes.refresh(true);
      this.onEdit?.();
    });
  }

  static async open(host: HTMLElement, data: ArrayBuffer | Uint8Array, name: string): Promise<WordEditor> {
    keepInsertions();
    const binding = mountEditor(host, {
      fileName: name,
      locale: 'ko',
      theme: 'light',
      themeColors: { primary: '#00836d', primaryInk: '#006b59', accent: '#e3f3ef', accentForeground: '#006b59', muted: '#f2f6f5', border: '#dde6e3' },
      collaboration: null,
      fileProviders: null,
      customization: { allowExternalContent: false },
      // 파일 메뉴와 단축키로 부품이 스스로 저장하거나 인쇄하지 않게 한다.
      onFileCommand: (event) => event.preventDefault(),
    });
    const { element } = binding;
    element.googleFonts = false;
    element.emailProvider = false;
    // 수정내역과 메모의 작성자
    element.reviewAuthor = authorName();
    const editor = new WordEditor(binding);
    try {
      await binding.load(await openTracks(new Uint8Array(data)));
      binding.setView('print');
      const { view } = element as unknown as { view: EditorView };
      followKoreanFonts(view);
      keepRecording(view);
      keepLookOnEnter(view, (style) => element.documentModel?.paragraphStyles?.styles?.[style]?.next);
      // 수정내역이 든 문서는 목록을 펼쳐 둔다.
      host.after(editor.changes.host);
      editor.changes.read();
      if (editor.changes.any) editor.changes.toggle(true);
      return editor;
    } catch (error) {
      editor.close();
      throw error;
    }
  }

  private get view(): EditorView {
    return (this.binding.element as unknown as { view: EditorView }).view;
  }

  private get canvas(): HTMLElement {
    return this.binding.element.shadowRoot!.querySelector('.dve-canvas')!;
  }

  /** 커서가 보이면 그 자리, 다른 곳으로 넘겨 보고 있으면 화면 가운데의 글 */
  get spot(): Spot {
    const { view } = this;
    const { left, right, top, bottom } = this.canvas.getBoundingClientRect();
    const { doc, selection } = view.state;
    const caret = view.coordsAtPos(selection.from);
    const seen = caret.bottom > top && caret.top < bottom;
    const at = (seen ? undefined : view.posAtCoords({ left: (left + right) / 2, top: (top + bottom) / 2 })?.pos) ?? selection.from;
    return { page: this.binding.getPage() - 1, before: solid(doc.textBetween(0, at)) / (solid(doc.textContent) || 1) };
  }

  /** 그 자리의 글에 커서를 둔다. 그대로 쓰면 보던 곳에 들어간다. */
  async goTo({ page, before }: Spot): Promise<void> {
    if (!page || before === undefined) return;
    const { view } = this;
    const { doc, selection, tr } = view.state;
    let left = Math.ceil(solid(doc.textContent) * before);
    let at: number | undefined;
    let end: number | undefined;
    doc.descendants((node, pos) => {
      if (at !== undefined || !node.isText) return at === undefined;
      const size = solid(node.text!);
      if (size > left) {
        let into = 0;
        for (let rest = left; rest > 0 || /\s/.test(node.text![into]); into++) if (!/\s/.test(node.text![into])) rest--;
        at = pos + into;
      }
      left -= size;
      if (size) end = pos + node.nodeSize;
      return true;
    });
    // 그림만 있는 마지막 페이지를 보고 있었으면 뒤에 글이 없다. 마지막 글로 간다.
    at ??= end;
    if (at === undefined) throw new Error('보던 자리의 글이 없음');
    // 부품과 같은 prosemirror 의 것을 써야 해서 지금 고른 것의 종류에서 얻는다.
    const kind = selection.constructor as unknown as { near(at: unknown): typeof selection };
    view.dispatch(tr.setSelection(kind.near(doc.resolve(at))));
    const { canvas } = this;
    // 부품이 페이지를 나누는 동안에는 자리가 밀리므로, 멈출 때까지 맞춘다.
    for (let still = 0, tries = 0; still < 2 && tries < 20; tries++) {
      await new Promise((done) => setTimeout(done, 50));
      const before = canvas.scrollTop;
      canvas.scrollTop += view.coordsAtPos(at).top - canvas.getBoundingClientRect().top - canvas.clientHeight / 4;
      still = Math.abs(canvas.scrollTop - before) < 2 ? still + 1 : 0;
    }
  }

  tools(host: HTMLElement): () => void {
    const bar = new WordBar(host, this.controls, this.changes, () => this.focus());
    this.changes.onToggle = () => bar.refresh();
    return () => bar.refresh();
  }

  get state(): EditState {
    return {
      dirty: this.binding.dirty,
      place: `${this.binding.getPage()} / ${this.binding.getPageCount()}페이지`,
      zoom: this.binding.getZoom(),
      canUndo: this.binding.canUndo(),
      canRedo: this.binding.canRedo(),
    };
  }

  get dirty(): boolean {
    return this.binding.dirty;
  }

  async bytes(): Promise<Uint8Array> {
    const data = new Uint8Array(await (await this.binding.save()).arrayBuffer());
    this.changes.read();
    return this.changes.any ? tidyTracks(data, this.authors) : data;
  }

  async checked(missing: Set<string>): Promise<Uint8Array> {
    const data = await this.bytes();
    const shown = tally(this.binding.element.documentModel);
    await checkPackage(data, 'word/document.xml', missing);
    const saved = tally((await loadDocument(data)).model);
    if (saved.text !== shown.text) throw new Error(`글이 달라짐: ${shown.text.length} → ${saved.text.length}`);
    if (saved.tables !== shown.tables || saved.drawings !== shown.drawings) {
      throw new Error(`표 ${shown.tables} → ${saved.tables}, 그림 ${shown.drawings} → ${saved.drawings}`);
    }
    return data;
  }

  concern(): undefined {}

  saved(): void {
    this.binding.markClean();
  }

  rename(name: string): void {
    this.binding.element.fileName = name;
  }

  undo = () => this.binding.undo();
  redo = () => this.binding.redo();
  zoom = (percent: number) => this.binding.setZoom(percent);

  async settle(): Promise<undefined> {
    const at = this.binding.element.shadowRoot!.activeElement;
    if (!(at instanceof HTMLElement)) return;
    at.blur();
    await new Promise((done) => setTimeout(done, 60));
    at.focus({ preventScroll: true });
  }

  focus(): void {
    const at = this.writing?.isConnected ? this.writing : this.binding.element.shadowRoot!.querySelector<HTMLElement>('[contenteditable="true"]');
    at?.focus({ preventScroll: true });
  }

  close(): void {
    this.changes.close();
    this.stop();
    this.binding.destroy();
  }

  /** 부품이 스스로 저장하거나 인쇄하거나 도움말을 띄우는 것도 막는다. */
  unwanted({ ctrlKey, altKey, shiftKey, code, key }: KeyboardEvent): boolean {
    if (/^F\d+$/.test(key)) return true;
    if (altKey) return key.length === 1;
    if (!ctrlKey || !code.startsWith('Key')) return false;
    return shiftKey ? !['KeyZ', 'KeyV'].includes(code) : !PASSED.has(code);
  }
}
