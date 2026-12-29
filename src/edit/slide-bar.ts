import type { PptxViewerInstance } from 'pptx-vanilla-viewer';
import { translationsKo } from 'pptx-vanilla-viewer/i18n/ko';
import { blankTable } from './slide-fix.ts';
import { COLORS, fonts, Toolbar, type Deed, type Swatch } from './tools.ts';

const SIZES = [8, 10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 44, 48, 54, 60, 72, 96];
const FILLS: Swatch[] = [
  ...COLORS.map(([name, value]): Swatch => [name, value, value]),
  ['연한 초록', '#d8eee8', '#d8eee8'], ['연한 파랑', '#ddebf7', '#ddebf7'], ['연한 노랑', '#fff2cc', '#fff2cc'], ['연한 분홍', '#fadbe5', '#fadbe5'], ['연한 회색', '#f2f2f2', '#f2f2f2'],
];
/** 영어로 만든 문서의 모양 이름. 한국어로 만든 문서에는 우리말 이름이 들어 있다. */
const LAYOUTS: Record<string, string> = {
  'Title Slide': '제목 슬라이드', 'Title and Content': '제목과 내용', 'Section Header': '구역 제목', 'Two Content': '내용 두 개', Comparison: '비교', 'Title Only': '제목만', Blank: '빈 화면',
  'Content with Caption': '내용과 설명', 'Picture with Caption': '그림과 설명', 'Title and Vertical Text': '제목과 세로 글', 'Vertical Title and Text': '세로 제목과 글',
};
const SHAPES: [name: string, shape: string][] = [
  ['네모', 'rect'], ['둥근 네모', 'roundRect'], ['동그라미', 'ellipse'], ['세모', 'triangle'], ['마름모', 'diamond'], ['오른쪽 화살표', 'rightArrow'], ['왼쪽 화살표', 'leftArrow'], ['위쪽 화살표', 'upArrow'], ['아래쪽 화살표', 'downArrow'], ['선', 'line'], ['별', 'star5'],
];
const TABLES: [columns: number, rows: number][] = [[2, 2], [2, 4], [3, 3], [3, 5], [4, 4], [4, 6], [5, 5], [6, 8]];

/**
 * 발표 자료를 고치는 도구 줄. 부품의 도구 줄은 단추를 누르면 `home-request` 와 `insert-request` 라는 이름의 일을 알리고 부품이 그것을 받아 한다.
 * 그 일을 대신 알리고, 켜짐과 꺼짐은 감춘 도구 줄에서 읽는다. 이름은 tests/smoke.ts 가 확인한다.
 */
export class SlideBar extends Toolbar {
  private root: ShadowRoot;
  private known = new Map<string, HTMLElement>();

  constructor(host: HTMLElement, viewer: PptxViewerInstance, root: ShadowRoot, size: () => { width: number; height: number }, back: () => void) {
    super(back);
    this.root = root;
    const insertTable = (columns: number, rows: number) => {
      const made = blankTable(columns, rows, size().width, size().height);
      viewer.addElement(made);
      viewer.selectElements([made.id]);
    };
    const skipped = () => !!viewer.getSlides()[viewer.getCurrentSlide()]?.hidden;
    const some = () => viewer.getSelectedElementIds().length > 0;
    const arrange = (name: string, value: string, least = 1): [string, Deed] => [name, { ...this.deed('home.drawing.arrange', value), enabled: () => viewer.getSelectedElementIds().length >= least }];
    const slide = (name: string, run: (at: number) => void, enabled = () => true): [string, Deed] => [name, { run: () => run(viewer.getCurrentSlide()), enabled }];
    this.fill(
      host,
      this.group(
        this.menu('new-slide', '새 슬라이드', '새 슬라이드', this.layouts('home.slides.newSlide')),
        this.menu('slides', '이 슬라이드', '이 슬라이드', [
          slide('똑같이 하나 더', (at) => viewer.duplicateSlides([at])),
          slide('위로 옮기기', (at) => (viewer.moveSlide(at, at - 1), viewer.goToSlide(at - 1)), () => viewer.getCurrentSlide() > 0),
          slide('아래로 옮기기', (at) => (viewer.moveSlide(at, at + 1), viewer.goToSlide(at + 1)), () => viewer.getCurrentSlide() < viewer.getSlideCount() - 1),
          slide('발표할 때 건너뛰기', (at) => viewer.toggleHideSlides([at]), () => !skipped()),
          slide('발표할 때 다시 보이기', (at) => viewer.toggleHideSlides([at]), skipped),
          slide('지우기', (at) => viewer.deleteSlides([at]), () => viewer.getSlideCount() > 1),
          ...this.layouts('home.slides.layout').map(([name, deed]): [string, Deed] => [`모양: ${name}`, deed]),
        ]),
      ),
      this.group(
        this.press('text', '글 상자 넣기', { run: () => this.insert({ kind: 'command', value: 'textBox' }), enabled: () => true }, '글 상자'),
        this.menu('shape', '도형 넣기', '도형', SHAPES.map(([name, shape]) => [name, { run: () => this.ask('home.drawing.shapes', shape), enabled: () => true }])),
        this.press('picture', '이 PC 의 그림 넣기', { run: () => this.insert({ kind: 'command', value: 'image' }), enabled: () => true }, '그림', true),
        this.menu('grid', '표 넣기', '표', TABLES.map(([columns, rows]) => [`${columns}열 ${rows}행`, { run: () => insertTable(columns, rows), enabled: () => true }])),
      ),
      this.combo('font-name', '글꼴', fonts(), () => this.value('home.font.fontFamily'), (value) => this.ask('home.font.fontFamily', value)),
      this.combo('font-size', '글자 크기(pt)', SIZES, () => this.value('home.font.fontSize'), (value) => Number(value) > 0 && this.ask('home.font.fontSize', Number(value))),
      this.group(
        this.press('bold', '굵게 (Ctrl+B)', this.held('home.font.bold')),
        this.press('italic', '기울임 (Ctrl+I)', this.held('home.font.italic')),
        this.press('underline', '밑줄 (Ctrl+U)', this.held('home.font.underline')),
        this.press('strike', '취소선', this.held('home.font.strikethrough')),
        this.palette('ink', '글자 색', COLORS.map(([name, value]) => [name, value, value]), (value) => this.ask('home.font.fontColor', value), '', some),
        this.press('erase-format', '글자 모양 지우기', this.deed('home.font.clearFormatting')),
      ),
      this.group(
        this.press('left', '왼쪽 맞춤 (Ctrl+L)', this.held('home.paragraph.alignLeft')),
        this.press('center', '가운데 맞춤 (Ctrl+E)', this.held('home.paragraph.alignCenter')),
        this.press('right', '오른쪽 맞춤 (Ctrl+R)', this.held('home.paragraph.alignRight')),
        this.press('bullets', '글머리 기호', this.held('home.paragraph.bullets')),
        this.press('numbers', '번호 매기기', this.held('home.paragraph.numbering')),
        this.press('outdent', '내어쓰기', this.deed('home.paragraph.decreaseIndent')),
        this.press('indent', '들여쓰기', this.deed('home.paragraph.increaseIndent')),
      ),
      this.group(
        this.palette('fill', '도형 안의 색', FILLS, (value) => this.ask('home.drawing.shapeFill', value), '채우기', some),
        this.palette('outline', '도형 테두리 색', FILLS, (value) => this.ask('home.drawing.shapeOutline', value), '테두리', some),
        this.menu('arrange', '겹친 차례와 줄 맞추기', '배치', [
          arrange('맨 앞으로', 'front'), arrange('앞으로', 'forward'), arrange('뒤로', 'backward'), arrange('맨 뒤로', 'back'),
          arrange('왼쪽 끝 맞추기', 'left'), arrange('가로 가운데 맞추기', 'centerH'), arrange('오른쪽 끝 맞추기', 'right'), arrange('위쪽 끝 맞추기', 'top'), arrange('세로 가운데 맞추기', 'middle'), arrange('아래쪽 끝 맞추기', 'bottom'),
          arrange('가로 사이를 같게', 'distribute-horizontal', 3), arrange('세로 사이를 같게', 'distribute-vertical', 3),
          arrange('묶기', 'group', 2), arrange('묶음 풀기', 'ungroup'), arrange('오른쪽으로 90도 돌리기', 'rotate-right'), arrange('왼쪽으로 90도 돌리기', 'rotate-left'),
        ]),
        this.press('trash', '고른 것 지우기 (Delete)', { run: () => viewer.deleteElements(viewer.getSelectedElementIds()), enabled: some }),
      ),
      this.group(
        this.press('panel', '속성 창 (크기와 자리, 색, 애니메이션)', { run: () => this.inspector?.click(), enabled: () => true, pressed: () => this.inspector?.ariaPressed === 'true' }, '속성', true),
        this.press('replace', '찾아 바꾸기 (Ctrl+H)', { run: () => this.ask('home.editing.replace'), enabled: () => true }, '찾아 바꾸기', true),
      ),
    );
  }

  /** 감춘 도구 줄에서 그 일을 맡은 것. 단추이거나 값을 고르는 칸이다. */
  private source(id: string): HTMLElement | undefined {
    const known = this.known.get(id);
    if (known?.isConnected) return known;
    const found = this.root.querySelector<HTMLElement>(`[data-ribbon-control="${id}"]`);
    const made = (found?.matches('div') ? found.querySelector<HTMLElement>('button') : found) ?? undefined;
    if (made) this.known.set(id, made);
    return made;
  }

  private get inspector(): HTMLElement | null {
    return this.root.querySelector(`button[aria-label="${translationsKo['pptx.toolbar.toggleInspector']}"]`);
  }

  private ask(id: string, value?: unknown): void {
    this.source(id)?.dispatchEvent(new CustomEvent('home-request', { bubbles: true, composed: true, detail: { id, value } }));
  }

  private insert(detail: object): void {
    this.root.querySelector('pptx-ui-ribbon-insert')?.dispatchEvent(new CustomEvent('insert-request', { bubbles: true, composed: true, detail }));
  }

  private value(id: string): string {
    return (this.source(id) as HTMLElement & { value?: string } | undefined)?.value ?? '';
  }

  private deed(id: string, value?: unknown): Deed {
    return { run: () => this.ask(id, value), enabled: () => (this.source(id) as HTMLButtonElement | undefined)?.disabled === false };
  }

  private held(id: string): Deed {
    return { ...this.deed(id), pressed: () => this.source(id)?.ariaPressed === 'true' };
  }

  /** 문서에 든 슬라이드 모양 */
  private layouts(id: string): [name: string, deed: Deed][] {
    return [...this.root.querySelectorAll<HTMLElement>('[data-insert-item^="ppt/slideLayouts/"]')].map((item) => {
      const name = item.textContent.trim();
      return [LAYOUTS[name] ?? name, { run: () => this.ask(id, item.dataset.insertItem), enabled: () => true }];
    });
  }
}
