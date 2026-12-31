import { PptxHandler } from 'ooxml-core/pptx';
import { createPptxViewer, loadPresentation, revokeBlobUrls, type PptxViewerInstance } from 'pptx-vanilla-viewer';
import { translationsKo } from 'pptx-vanilla-viewer/i18n/ko';
import look from 'pptx-vanilla-viewer/styles.css?inline';
import type { Editor, EditState, Spot } from './editor.ts';
import { checkPackage, tallySlides } from './guard.ts';
import { Board, BOARD_LOOK } from './board.ts';
import { SlideBar } from './slide-bar.ts';
import { followLayout, fontPairs, isBullet, tidyDeck, withBullets } from './slide-fix.ts';
import { mendStore } from './slide-store.ts';

/** 부품의 제목 줄과 도구 줄, 상태 줄은 보이지 않게 둔다. 명령은 SlideBar 가 도구 줄에 대신 전하므로 지우지는 않는다. */
const HIDE = `
  .pptxv-titlebar, .pptxv-statusbar, .pptxv-qat-row, .pptxv-mobile-toolbar { display: none !important; }
  .pptxv-ribbon { position: absolute !important; inset: 0 auto auto 0; width: 1600px; height: 0 !important; min-height: 0 !important; overflow: hidden; visibility: hidden !important; pointer-events: none; }
  [aria-label="${translationsKo['pptx.notes.printNotes']}"] { display: none !important; }
  .pptxv-inline-editing-source .pptxv-placeholder-prompt { visibility: hidden; }
  .pptxv-thumb a, .pptxv-thumb [data-element-id] { pointer-events: none !important; }
  .pptxv-ribbon * { visibility: hidden !important; }
  .pptxv-findreplace:not([hidden]) { position: absolute; z-index: 30; top: 12px; right: 24px; width: 440px; box-sizing: border-box; padding: 14px; border: 1px solid #dfe5e3; border-radius: 12px; background: #fff; box-shadow: 0 8px 28px #0003; }
`;

/** 부품은 화면의 모양 일부를 문서의 head 에, 창 일부를 body 에 적는다. 따로 둔 곳으로 옮긴다. 끊는 함수를 돌려준다. */
function followStyles(root: ShadowRoot): () => void {
  const move = () => {
    for (const style of document.head.querySelectorAll('style[id^="pptx-"]')) if (!root.getElementById(style.id)) root.append(style.cloneNode(true));
    const host = root.querySelector('.pptxv');
    for (const dialog of host ? document.querySelectorAll<HTMLElement>('body > [class^="pptxv-"]') : []) {
      const at = document.activeElement;
      host!.append(dialog);
      if (at instanceof HTMLElement && dialog.contains(at)) at.focus();
    }
  };
  move();
  const watcher = new MutationObserver(move);
  for (const place of [document.head, document.body]) watcher.observe(place, { childList: true });
  return () => watcher.disconnect();
}

/** 왼쪽 목록에서 Delete 를 누르면 고른 슬라이드를 지운다. 무엇을 골랐는지는 부품만 알아서 오른쪽 단추 메뉴를 거친다. */
function removeSlides(event: Event): void {
  const { key, target } = event as KeyboardEvent;
  const slide = key === 'Delete' && target instanceof HTMLElement ? target.closest<HTMLElement>('[data-slide-index]') : undefined;
  if (!slide) return;
  event.preventDefault();
  event.stopPropagation();
  slide.dispatchEvent(new MouseEvent('contextmenu', { cancelable: true }));
  (slide.getRootNode() as ShadowRoot).querySelector('pptx-ui-context-menu')?.dispatchEvent(new CustomEvent('menu-request', { detail: { id: 'delete' } }));
}

/** 슬라이드 크기를 고르면 나오는 물음이 화면 아래에 가려지지 않게 한다. */
function showQuestion({ currentTarget, target }: Event): void {
  const question = (currentTarget as ShadowRoot).querySelector<HTMLElement>('.pptxv-slide-size-rescale:not([hidden])');
  if (question?.parentElement!.contains(target as Node)) question.scrollIntoView({ block: 'nearest' });
}

/** 오른쪽 단추 메뉴에서 뺄 것. 그림으로 저장하기는 브라우저의 내려받기를 써서 여기서는 되지 않는다. */
const spareMenu = (): void => {
  const menu = customElements.get('pptx-ui-context-menu') as { elementStyles: unknown[] } | undefined;
  if (!menu || menu.elementStyles.includes(SPARED)) return;
  menu.elementStyles = [...menu.elementStyles, SPARED];
};
const SPARED = new CSSStyleSheet();
SPARED.replaceSync('[data-item-id="save-as-picture"] { display: none; }');

/** 부품으로 넘기는 Ctrl 단축키. D 는 똑같이 하나 더, G 는 묶기 */
const PASSED = new Set([...'ZYXCVABIULERJDGH'].map((letter) => `Key${letter}`));

/**
 * 부품은 비어 있는 제목과 내용 자리를 연 파일에서는 투명한 도형으로 다루어, 안내 글도 없고 누를 수도 없다.
 * 새로 넣은 슬라이드의 것과 같은 모양으로 바꾸면 안내 글이 보이고 글을 쓸 수 있다.
 */
const { load } = PptxHandler.prototype;
PptxHandler.prototype.load = async function (...given) {
  const deck = await load.apply(this, given);
  for (const { elements } of deck.slides) {
    for (const element of elements) {
      if (!('promptText' in element) || !element.promptText || element.textSegments?.some((each) => each.text.trim() && !isBullet(each))) continue;
      delete element.textSegments;
      element.text = '';
      if (element.type === 'shape') Object.assign(element, { type: 'text' });
      followLayout(element);
    }
  }
  return deck;
};

/** 새로 넣은 자리의 글꼴과 색은 서식에서 온 것이다. 그렇게 적어 두지 않으면 부품이 파일에 하나하나 적어, 테마를 바꾸어도 따라가지 않는다. */
const { applyLayoutToSlide } = PptxHandler.prototype;
PptxHandler.prototype.applyLayoutToSlide = async function (...given) {
  const slide = await applyLayoutToSlide.apply(this, given);
  for (const element of slide.elements) if ('promptText' in element) followLayout(element);
  return slide;
};

/** 발표 자료 편집 부품을 감싼 틀. 인터넷을 쓰는 기능(공유, 글꼴 내려받기, 클라우드, 자막)은 켜지 않은 채로 띄운다. */
export class SlideEditor implements Editor {
  onChange?: (state: EditState) => void;
  onEdit?: () => void;
  private viewer: PptxViewerInstance;
  private root: ShadowRoot;
  /** 마지막으로 꺼낸 내용의 번호. 저장이 끝나면 그 번호까지 저장했다고 알린다. */
  private taken = 0;
  /** 줄 앞의 점을 붙인 자리 */
  private pointed = new Set<string>();

  private pairs: ReadonlySet<string>;
  private unfollow: () => void;
  private size: () => { width: number; height: number };
  private board: Board;
  /** 글을 적고 있는 칸. 그 글은 문서에 아직 들어가지 않았다. */
  private typed: HTMLElement | undefined;

  private constructor(viewer: PptxViewerInstance, root: ShadowRoot, pairs: ReadonlySet<string>) {
    this.pairs = pairs;
    this.viewer = viewer;
    this.root = root;
    this.size = mendStore(viewer);
    this.board = new Board(root, viewer, this.size);
    this.unfollow = followStyles(root);
    root.addEventListener('keydown', removeSlides);
    for (const kind of ['click', 'change']) root.addEventListener(kind, showQuestion);
    let pressed = { x: 0, y: 0 };
    root.addEventListener('pointerdown', (event) => (pressed = event as PointerEvent), { capture: true });
    // 쓰던 칸이 닫히며 화면을 다시 그리면 click 은 오지 않는다.
    root.addEventListener('pointerup', (event) => {
      const { clientX, clientY, button } = event as PointerEvent;
      if (!button && Math.hypot(clientX - pressed.x, clientY - pressed.y) < 4) setTimeout(() => this.writeAt(clientX, clientY, true)); // 쓰던 칸이 닫힌 뒤에
    });
    root.addEventListener('input', () => {
      const { writing } = this;
      if (!writing || writing === this.typed) return;
      this.typed = writing;
      this.onChange?.(this.state);
      // 다 쓰면 부품이 칸을 없애므로, 밖에서는 focusout 을 듣지 못한다.
      writing.addEventListener('blur', () => {
        this.typed = undefined;
        queueMicrotask(() => this.onChange?.(this.state));
      }, { once: true });
    });
  }

  static async open(host: HTMLElement, data: ArrayBuffer | Uint8Array, name: string): Promise<SlideEditor> {
    const pairs = await fontPairs(data);
    // N-Vkit 의 단추 모양이 부품에 섞이지 않게 따로 둔다.
    const root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `${look}\n${HIDE}\n${BOARD_LOOK}`;
    const place = document.createElement('div');
    place.style.height = '100%';
    root.append(style, place);
    let editor: SlideEditor | undefined;
    const tell = () => {
      editor?.board.refresh();
      editor?.onChange?.(editor.state);
    };
    let settle!: { resolve: () => void; reject: (error: unknown) => void };
    const opened = new Promise<void>((resolve, reject) => (settle = { resolve, reject }));
    const viewer = createPptxViewer(place, {
      editable: true,
      fileName: name,
      locale: 'ko',
      messages: { ko: { ...translationsKo, 'pptx.slideSize.rescaleMaximize': '내용을 크게', 'pptx.slideSize.rescaleEnsureFit': '모두 들어가게', 'pptx.transition.spokes': '바퀴살 수' } },
      theme: { colors: { primary: '#00836d', ring: '#00836d' } },
      authorName: 'N-Vkit 사용자',
      googleFonts: false,
      allowExternalContent: false,
      autosave: false,
      showCompatibilityToasts: false,
      inspectorInitiallyOpen: false,
      customization: {
        disabledFeatures: ['ai', 'collaboration', 'presentMode', 'copyBetweenWindows', 'recordNarration'],
        hiddenPanels: ['titleBar', 'statusBar', 'quickAccessToolbar', 'accessibilityPane', 'comparePane'],
        hiddenDialogs: ['options', 'share', 'broadcast', 'print', 'export', 'slideTemplates', 'passwordProtection', 'signatures'],
        captions: { enabled: false },
        coach: { enabled: false },
      },
      onLoad: () => settle.resolve(),
      onError: (error) => settle.reject(error),
      onSelectionChange: tell,
      onSlideChange: tell,
      onZoomChange: tell,
      onDirtyChange: tell,
      onChange: () => {
        editor?.onEdit?.();
        editor?.showBullets();
        tell();
      },
    });
    editor = new SlideEditor(viewer, root, pairs);
    spareMenu();
    try {
      viewer.loadFile(new Uint8Array(data.slice(0))).catch(settle.reject);
      await opened;
      // 찾아 바꾸기 창은 감춘 도구 줄 안에 있어 밖으로 꺼내야 보인다.
      const find = root.querySelector('.pptxv-findreplace');
      if (find) root.querySelector('.pptxv')?.append(find);
      editor.board.refresh();
      return editor;
    } catch (error) {
      editor.close();
      throw error;
    }
  }

  /** 부품은 두 번 눌러야 글을 쓰게 한다. `blank` 면 비어 있는 자리("제목을 입력하세요")일 때만 쓰게 한다. */
  private writeAt(clientX: number, clientY: number, blank = false): void {
    if (this.writing) return;
    const node = this.root.elementFromPoint(clientX, clientY);
    const id = node?.closest<HTMLElement>('.pptxv-element')?.dataset.elementId;
    const element = this.viewer.getElements().find((each) => each.id === id);
    if (!element || (blank && !(('promptText' in element) && element.promptText && !element.text?.trim()))) return;
    node!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, composed: true, clientX, clientY, detail: 2 }));
  }

  /** 새 자리에 처음 글을 쓴 뒤에 한 번만 붙인다. 사용자가 점을 지우면 그대로 둔다. */
  private showBullets(): void {
    for (const element of this.viewer.getElements()) {
      if (this.pointed.has(element.id)) continue;
      const change = withBullets(element);
      if (!change) continue;
      this.pointed.add(element.id);
      queueMicrotask(() => this.viewer.updateElement(element.id, change));
    }
  }

  get spot(): Spot {
    return { page: this.viewer.getCurrentSlide() };
  }

  goTo({ page }: Spot): void {
    if (page) this.viewer.goToSlide(Math.min(page, this.viewer.getSlideCount() - 1));
  }

  tools(host: HTMLElement): () => void {
    const bar = new SlideBar(host, this.viewer, this.root, this.size, this.board, () => this.focus());
    return () => bar.refresh();
  }

  /** 글을 쓰고 있는 칸. 부품은 다 쓴 뒤에 문서에 넣는다. */
  private get writing(): HTMLElement | undefined {
    const at = this.root.activeElement;
    return at instanceof HTMLElement && at.isContentEditable ? at : undefined;
  }

  get state(): EditState {
    return {
      dirty: this.dirty,
      place: `${this.viewer.getCurrentSlide() + 1} / ${this.viewer.getSlideCount()}페이지`,
      zoom: this.viewer.getZoom() * 100,
      canUndo: this.viewer.canUndo(),
      canRedo: this.viewer.canRedo(),
    };
  }

  get dirty(): boolean {
    return this.viewer.isDirty() || !!this.typed;
  }

  async bytes(): Promise<Uint8Array | undefined> {
    // 꺼내면 쓰던 칸이 닫힌다.
    return this.writing ? undefined : tidyDeck((await this.viewer.getSaveSnapshot()).content, this.pairs);
  }

  async checked(missing: Set<string>): Promise<Uint8Array> {
    const shown = tallySlides(this.viewer.getSlides());
    const { revision, content: made, keepOriginal } = await this.viewer.getSaveSnapshot();
    if (keepOriginal) throw new Error('원본에 있던 기능이 빠짐');
    const content = await tidyDeck(made, this.pairs);
    await checkPackage(content, 'ppt/presentation.xml', missing);
    const again = await loadPresentation(content.slice().buffer);
    const saved = tallySlides(again.slides);
    again.handler.dispose?.();
    revokeBlobUrls(again.blobUrls ?? []);
    const lost = shown.findIndex((line, index) => line !== saved[index]);
    if (lost >= 0 || shown.length !== saved.length) throw new Error(`저장한 것이 다름: ${shown[lost]} → ${saved[lost]}`);
    this.taken = revision;
    return content;
  }

  concern(): undefined {}

  async settle(): Promise<undefined> {
    this.writing?.blur();
    await new Promise((done) => setTimeout(done, 30));
  }

  saved(): void {
    this.viewer.acknowledgeSave(this.taken);
  }

  rename(): void {}

  undo = () => this.viewer.undo();
  redo = () => this.viewer.redo();
  zoom = (percent: number) => this.viewer.setZoom(Math.min(400, Math.max(10, percent)) / 100);

  focus(): void {
    if (!this.writing) this.root.querySelector<HTMLElement>('.pptxv')?.focus({ preventScroll: true });
  }

  close(): void {
    this.board.close();
    this.unfollow();
    this.viewer.destroy();
  }

  unwanted({ ctrlKey, altKey, shiftKey, code, key }: KeyboardEvent): boolean {
    if (/^F\d+$/.test(key)) return key !== 'F2';
    if (altKey) return key.length === 1;
    if (!ctrlKey || !code.startsWith('Key')) return false;
    return shiftKey ? !['KeyZ', 'KeyV', 'KeyG'].includes(code) : !PASSED.has(code);
  }
}

