import { loadEditorStrings, type EditorContext } from 'ooxml-core/xlsx/ui';
import { createSpreadsheetEditorState, loadWorkbook, mountEditor, type EditorBinding } from 'xlsx-vanilla-viewer';
import type { Editor, EditState, Spot } from './editor.ts';
import { checkPackage, emptyHeaders, errorsIn, lockedCells, tallySheets } from './guard.ts';
import { nameDialogs } from './dialogs.ts';
import { SheetBar } from './sheet-bar.ts';

/** 부품의 제목 줄과 도구 줄, 상태 줄은 쓰지 않는다. 수식 줄과 시트 탭은 그대로 쓴다. */
const HIDE = `
  .xve-titlebar, .xve-ribbon, office-ui-status-bar { display: none !important; }
`;

const LOCKED = '잠긴 칸이 있는 시트라 고치지 않았습니다';

/** 부품으로 넘기는 Ctrl 단축키 */
const PASSED = new Set([...'ZYXCVABIUDRFHG'].map((letter) => `Key${letter}`));

/** 엑셀 편집 부품을 감싼 틀. 인터넷을 쓰는 기능(공유, 글꼴 내려받기, 클라우드)은 켜지 않은 채로 띄운다. */
export class SheetEditor implements Editor {
  onChange?: (state: EditState) => void;
  onEdit?: () => void;
  private binding: EditorBinding;
  private stop: () => void;
  private known: Set<string>;
  private sums: HTMLElement | null;
  /** 잠근 시트마다, 잠긴 칸에 적혀 있어야 하는 것 */
  private locked = new Map<string, string>();
  private refused: string | undefined;
  /** 고치기 전에 보던 페이지 */
  private from = 0;
  /** 되돌린 횟수 */
  private refusals = 0;
  /** 마지막으로 받아들인 뒤에 저장하지 않은 것이 있었는가 */
  private wasDirty = false;

  private constructor(binding: EditorBinding, known: Set<string>) {
    this.binding = binding;
    this.known = known;
    const root = binding.element.shadowRoot!;
    const style = document.createElement('style');
    style.textContent = HIDE;
    root.append(style);
    const unname = nameDialogs(root, { 'format-cells': '칸 모양', 'insert-cells': '칸 넣기', 'delete-cells': '칸 지우기', 'find-replace': '찾아 바꾸기' });
    const tell = () => this.onChange?.(this.state);
    // 고른 칸의 합계는 부품이 잠시 뒤에 셈해 상태 줄에 적는다.
    this.sums = root.querySelector('.xve-status-stats');
    const watcher = new MutationObserver(tell);
    if (this.sums) watcher.observe(this.sums, { childList: true, characterData: true, subtree: true });
    const state = createSpreadsheetEditorState(binding);
    const stop = state.subscribe(tell);
    this.stop = () => (unname(), watcher.disconnect(), stop(), state.dispose());
    binding.element.addEventListener('workbook-change', () => this.changed(tell));
  }

  static async open(host: HTMLElement, data: ArrayBuffer | Uint8Array, name: string): Promise<SheetEditor> {
    // 처음부터 있던 오류는 저장할 때 알리지 않는다.
    const known = errorsIn((await loadWorkbook(new Uint8Array(data.slice(0)))));
    // 부품은 화면을 만든 뒤에 우리말을 받아 와서, 먼저 만든 수식 줄과 시트 줄의 이름이 영어로 남는다.
    await loadEditorStrings('ko');
    const binding = mountEditor(host, {
      fileName: name,
      locale: 'ko',
      theme: 'light',
      authorName: 'N-Vkit 사용자',
      themeColors: { primary: '#00836d' },
      collaboration: null,
      fileProviders: null,
      googleFonts: false,
      // 단축키로 부품이 스스로 저장하거나 인쇄하지 않게 한다.
      onFileCommand: (event) => event.preventDefault(),
    });
    const editor = new SheetEditor(binding, known);
    try {
      await binding.load(new Uint8Array(data.slice(0)), name);
      // 부품은 쉬는 동안 수식의 관계를 미리 엮어 둔다. 그 뒤에 처음 고칠 때 모두 다시 셈하면(동적 배열이나 fullCalcOnLoad 가 든 문서) 엮어 둔 것만 보아,
      // 방금 적은 수식의 값이 빈다. 미리 엮지 않으면 처음 고칠 때 엮으므로 맞게 셈한다.
      editor.context.session()!.prepareCalculation = () => true;
      editor.keepsLocked();
      return editor;
    } catch (error) {
      editor.close();
      throw error;
    }
  }

  private changed(tell: () => void): void {
    // 부품은 잠긴 칸에도 적고 붙여 넣는다. 그러면 되돌린다.
    if (!this.keepsLocked()) {
      this.refused = LOCKED;
      this.refusals++;
      const { wasDirty } = this;
      queueMicrotask(() => {
        this.binding.undo();
        if (wasDirty) return;
        this.binding.markClean();
        this.wasDirty = false;
      });
      return;
    }
    this.wasDirty = this.binding.dirty;
    if (!this.refused) this.onEdit?.();
    tell();
    this.refused = undefined;
  }

  /** 잠근 시트의 잠긴 칸이 그대로인가 */
  private keepsLocked(): boolean {
    const book = this.binding.element.workbook!;
    const now = new Map(book.sheets.flatMap((sheet) => {
      const cells = lockedCells(sheet, (id = 0) => book.styles[id] ?? {});
      return cells === undefined ? [] : [[sheet.name, cells] as const];
    }));
    const kept = [...now].every(([name, cells]) => (this.locked.get(name) ?? cells) === cells);
    if (kept) this.locked = now;
    return kept;
  }

  private get context(): EditorContext {
    return (this.binding.element as unknown as { core: { ctx: EditorContext } }).core.ctx;
  }

  get spot(): Spot {
    return { page: this.from, sheet: this.binding.element.workbook?.sheets[this.binding.getActiveSheet()]?.name };
  }

  goTo({ page, sheet }: Spot): void {
    this.from = page;
    const at = this.binding.element.workbook!.sheets.findIndex(({ name }) => name === sheet);
    if (at >= 0) this.binding.setActiveSheet(at);
  }

  tools(host: HTMLElement): () => void {
    const bar = new SheetBar(host, this.context, () => this.focus());
    return () => bar.refresh();
  }

  get state(): EditState {
    const sums = this.sums?.textContent?.trim();
    return {
      dirty: this.binding.dirty,
      place: [this.binding.getSelection(), sums].filter(Boolean).join('   '),
      zoom: this.binding.getZoom(),
      canUndo: this.binding.canUndo(),
      canRedo: this.binding.canRedo(),
      refused: this.refused,
    };
  }

  get dirty(): boolean {
    return this.binding.dirty || !!this.context.grid()?.isEditing();
  }

  async bytes(): Promise<Uint8Array | undefined> {
    // 저장하면 쓰던 칸이 닫힌다.
    return this.context.grid()?.isEditing() ? undefined : this.binding.saveBytes('xlsx');
  }

  async checked(missing: Set<string>): Promise<Uint8Array> {
    const data = await this.binding.saveBytes('xlsx');
    await checkPackage(data, 'xl/workbook.xml', missing);
    const book = this.binding.element.workbook!;
    const blank = emptyHeaders(book);
    const shown = tallySheets(book, blank);
    const saved = tallySheets(await loadWorkbook(data), blank);
    const lost = shown.findIndex((line, index) => line !== saved[index]);
    if (lost >= 0 || shown.length !== saved.length) throw new Error(`저장한 것이 다름: ${shown[lost]} → ${saved[lost]}`);
    return data;
  }

  concern(): string | undefined {
    const found = [...errorsIn(this.binding.element.workbook!)].filter((each) => !this.known.has(each));
    if (!found.length) return undefined;
    return `${found.slice(0, 5).join(', ')}${found.length > 5 ? ` 외 ${found.length - 5}칸` : ''}`;
  }

  async settle(): Promise<string | undefined> {
    const at = this.binding.element.shadowRoot!.activeElement;
    const { refusals } = this;
    // 조합하던 한글을 먼저 칸에 넣는다.
    if (at instanceof HTMLElement && this.context.grid()?.isEditing()) {
      at.blur();
      await new Promise((done) => setTimeout(done, 30));
    }
    const done = this.binding.element.commitEdit();
    this.focus();
    await Promise.resolve();
    if (refusals !== this.refusals) return LOCKED;
    return done ? undefined : '쓰던 칸에 넣을 수 없는 값이 있습니다';
  }

  saved(): void {
    this.known = errorsIn(this.binding.element.workbook!);
    this.binding.markClean();
    this.wasDirty = false;
  }

  rename(name: string): void {
    this.binding.element.fileName = name;
  }

  undo = () => this.binding.undo();
  redo = () => this.binding.redo();
  zoom = (percent: number) => this.binding.setZoom(percent);
  focus = () => this.binding.element.focusGrid();

  close(): void {
    this.stop();
    this.binding.destroy();
  }

  unwanted({ ctrlKey, altKey, shiftKey, code, key }: KeyboardEvent): boolean {
    // F2 칸 고치기, F4 고정 참조와 되풀이, F9 다시 계산
    if (/^F\d+$/.test(key)) return !['F2', 'F4', 'F9'].includes(key) || shiftKey || ctrlKey || altKey;
    if (altKey) return key.length === 1 && key !== '=';
    if (!ctrlKey || !code.startsWith('Key')) return false;
    return shiftKey ? !['KeyZ', 'KeyV', 'KeyL'].includes(code) : !PASSED.has(code);
  }
}
