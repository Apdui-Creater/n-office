import { element } from '../dom.ts';
import type { ChangesPane } from './changes.ts';
import type { Action, Controls } from './controls.ts';
import { COLORS, fonts, Toolbar, type Deed, type Swatch } from './tools.ts';

const SIZES = [8, 9, 10, 10.5, 11, 12, 13, 14, 16, 18, 20, 22, 24, 28, 32, 36, 48, 72];
/** 파일에는 이 이름으로 적힌다. 정해진 색만 쓸 수 있다. */
const LIGHTS: Swatch[] = [
  ['노랑', 'yellow', '#ffff00'], ['연두', 'green', '#00ff00'], ['하늘', 'cyan', '#00ffff'], ['분홍', 'magenta', '#ff00ff'], ['파랑', 'blue', '#0000ff'], ['빨강', 'red', '#ff0000'], ['회색', 'lightGray', '#c0c0c0'], ['없음', 'none', 'transparent'],
];

/** Word 문서의 글자와 문단 모양을 고치는 도구 줄. 부품의 감춘 단추를 대신 누르고, 그 단추의 상태를 따라 보여 준다. */
export class WordBar extends Toolbar {
  private controls: Controls;

  constructor(host: HTMLElement, controls: Controls, changes: ChangesPane, back: () => void) {
    super(back);
    this.controls = controls;
    const track = this.deed({ type: 'review', key: 'trackChanges' }, true);
    this.fill(
      host,
      this.styles(),
      this.combo('font-name', '글꼴', fonts(), () => controls.named<HTMLInputElement>('input', 'Font family')?.value ?? '', (value) => controls.type('Font family', value)),
      this.combo('font-size', '글자 크기(pt)', SIZES, () => controls.named<HTMLInputElement>('input', 'Font size')?.value ?? '', (value) => controls.type('Font size', value)),
      this.group(
        this.press('bold', '굵게 (Ctrl+B)', this.deed({ type: 'format', key: 'bold' }, true)),
        this.press('italic', '기울임 (Ctrl+I)', this.deed({ type: 'format', key: 'italic' }, true)),
        this.press('underline', '밑줄 (Ctrl+U)', this.deed({ type: 'format', key: 'underline' }, true)),
        this.press('strike', '취소선', this.deed({ type: 'format', key: 'strike' }, true)),
        this.palette('ink', '글자 색', COLORS.map(([name, value]) => [name, value, value]), (value) => controls.paint('Font color', value)),
        this.palette('write', '글자 배경색', LIGHTS, (value) => controls.paint('Text highlight', value)),
        this.press('erase-format', '글자 모양 지우기', this.deed({ type: 'clear' })),
      ),
      this.group(
        this.press('left', '왼쪽 맞춤 (Ctrl+L)', this.deed({ type: 'align', value: 'left' }, true)),
        this.press('center', '가운데 맞춤 (Ctrl+E)', this.deed({ type: 'align', value: 'center' }, true)),
        this.press('right', '오른쪽 맞춤 (Ctrl+R)', this.deed({ type: 'align', value: 'right' }, true)),
        this.press('justify', '양쪽 맞춤 (Ctrl+J)', this.deed({ type: 'align', value: 'justify' }, true)),
        this.spacing(),
      ),
      this.group(
        this.press('bullets', '글머리 기호', this.deed({ type: 'list', key: 'bullet' }, true)),
        this.press('numbers', '번호 매기기', this.deed({ type: 'list', key: 'number' }, true)),
        this.press('outdent', '내어쓰기', this.deed({ type: 'paragraph', key: 'indent', value: 'decrease' })),
        this.press('indent', '들여쓰기', this.deed({ type: 'paragraph', key: 'indent', value: 'increase' })),
      ),
      this.group(
        this.press('letters', '글자 모양 자세히', this.deed({ type: 'formatDialog', kind: 'font' }), '글자', true),
        this.press('paragraph', '문단 모양 자세히', this.deed({ type: 'formatDialog', kind: 'paragraph' }), '문단', true),
        this.press('replace', '찾아 바꾸기 (Ctrl+H)', this.searching(), '찾아 바꾸기', true),
      ),
      this.group(
        this.press('track', '켜면 지금부터 고치는 것을 누가 언제 바꾸었는지 기록합니다', { ...track, run: () => (track.run(), track.pressed!() && changes.begin()) }, '변경 기록'),
        this.press('changes', '수정내역을 보고 적용하거나 버리기', { run: () => changes.toggle(), enabled: () => true, pressed: () => changes.shown }, '수정내역', true),
      ),
    );
  }

  /** 부품은 바꿀 내용부터 적게 한다. 찾을 내용부터 적게 한다. */
  private searching(): Deed {
    const deed = this.deed({ type: 'search', focus: 'replace' });
    return { ...deed, run: () => (deed.run(), this.controls.startSearch()) };
  }

  private deed(action: Action, held = false): Deed {
    const source = () => this.controls.button(action);
    return {
      run: () => this.controls.press(action),
      enabled: () => source()?.disabled === false,
      ...(held && { pressed: () => source()?.ariaPressed === 'true' }),
    };
  }

  /** 문서에 든 스타일을 그대로 보여 준다. */
  private styles(): HTMLElement {
    const list = () => this.controls.paragraphStyles;
    const made = this.select('문단 스타일', [], (value) => this.controls.setParagraphStyle(value));
    let drawn = '';
    this.watch.push(() => {
      const source = list();
      if (!source) return;
      const options = [...source.options].map(({ value, text }) => [value, text]);
      const next = JSON.stringify(options);
      if (next !== drawn) made.replaceChildren(...options.map(([value, text]) => element('option', { value }, text)));
      drawn = next;
      made.value = source.value;
      made.disabled = source.disabled;
    });
    return made;
  }

  private spacing(): HTMLElement {
    const label = 'Line spacing';
    const made = this.select('줄 간격', [['inherit', '줄 간격'], ...[240, 276, 360, 480, 600, 720].map((value): [string, string] => [`auto:${value}`, `${value / 240}줄`])], (value) => this.controls.choose(label, value));
    this.watch.push(() => {
      const source = this.controls.named<HTMLSelectElement>('select', label);
      made.value = source?.value ?? 'inherit';
      if (made.selectedIndex < 0) made.value = 'inherit';
    });
    return made;
  }
}
