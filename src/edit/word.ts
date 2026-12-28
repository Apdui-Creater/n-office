import type { EditorView } from 'prosemirror-view';
import { createWordEditorState, loadDocument, mountEditor, type EditorBinding } from 'docx-vanilla-viewer';
import { Controls } from './controls.ts';
import { keepLookOnEnter } from './enter.ts';
import { followKoreanFonts } from './fonts.ts';
import { checkPackage, tally } from './guard.ts';

export interface EditState {
  dirty: boolean;
  /** 1부터 */
  page: number;
  pageCount: number;
  /** 퍼센트 */
  zoom: number;
  canUndo: boolean;
  canRedo: boolean;
}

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
export class WordEditor {
  readonly controls: Controls;
  /** 글을 고르거나 고칠 때마다 불린다. */
  onChange?: (state: EditState) => void;
  /** 문서가 바뀔 때마다 불린다. */
  onEdit?: () => void;
  private binding: EditorBinding;
  private stop: () => void;
  /** 마지막으로 글을 쓰던 자리. 본문과 머리말, 표가 저마다 다른 칸일 수 있다. */
  private writing: HTMLElement | undefined;

  private constructor(binding: EditorBinding) {
    this.binding = binding;
    const root = binding.element.shadowRoot!;
    const style = document.createElement('style');
    style.textContent = HIDE;
    root.append(style);
    root.addEventListener('focusin', ({ target }) => {
      if (target instanceof HTMLElement && target.isContentEditable) this.writing = target;
    });
    this.controls = new Controls(root);
    const state = createWordEditorState(binding.element);
    const stop = state.subscribe((now) => now && this.onChange?.(now));
    this.stop = () => (stop(), state.dispose());
    binding.element.addEventListener('document-change', () => this.onEdit?.());
  }

  static async open(host: HTMLElement, data: ArrayBuffer | Uint8Array, name: string): Promise<WordEditor> {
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
    // 오른쪽 단추로 단 메모의 작성자
    element.reviewAuthor = 'N-Vkit 사용자';
    const editor = new WordEditor(binding);
    try {
      await binding.load(data);
      binding.setView('print');
      const { view } = element as unknown as { view: EditorView };
      followKoreanFonts(view);
      keepLookOnEnter(view, (style) => element.documentModel?.paragraphStyles?.styles?.[style]?.next);
      return editor;
    } catch (error) {
      editor.close();
      throw error;
    }
  }

  get state(): EditState {
    return {
      dirty: this.binding.dirty,
      page: this.binding.getPage(),
      pageCount: this.binding.getPageCount(),
      zoom: this.binding.getZoom(),
      canUndo: this.binding.canUndo(),
      canRedo: this.binding.canRedo(),
    };
  }

  get dirty(): boolean {
    return this.binding.dirty;
  }

  /** 초안으로 적을 내용. 확인은 하지 않는다. */
  async bytes(): Promise<Uint8Array> {
    return new Uint8Array(await (await this.binding.save()).arrayBuffer());
  }

  /** 저장할 내용. 다시 열어 화면의 문서와 견주어, 빠진 것이 있으면 내놓지 않는다. */
  async checked(): Promise<Uint8Array> {
    const data = await this.bytes();
    const shown = tally(this.binding.element.documentModel);
    await checkPackage(data);
    const saved = tally((await loadDocument(data)).model);
    if (saved.text !== shown.text) throw new Error(`글이 달라짐: ${shown.text.length} → ${saved.text.length}`);
    if (saved.tables !== shown.tables || saved.drawings !== shown.drawings) {
      throw new Error(`표 ${shown.tables} → ${saved.tables}, 그림 ${shown.drawings} → ${saved.drawings}`);
    }
    return data;
  }

  saved(): void {
    this.binding.markClean();
  }

  rename(name: string): void {
    this.binding.element.fileName = name;
  }

  undo = () => this.binding.undo();
  redo = () => this.binding.redo();
  zoom = (percent: number) => this.binding.setZoom(percent);
  goTo = (page: number) => this.binding.goToPage(page);

  /** 조합하던 한글을 문서에 넣는다. */
  async settle(): Promise<void> {
    const at = this.binding.element.shadowRoot!.activeElement;
    if (!(at instanceof HTMLElement)) return;
    at.blur();
    await new Promise((done) => setTimeout(done, 30));
    at.focus({ preventScroll: true });
  }

  focus(): void {
    const at = this.writing?.isConnected ? this.writing : this.binding.element.shadowRoot!.querySelector<HTMLElement>('[contenteditable="true"]');
    at?.focus({ preventScroll: true });
  }

  close(): void {
    this.stop();
    this.binding.destroy();
  }
}
