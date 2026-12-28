import { button, element } from '../dom.ts';
import { drawIcons } from '../icons.ts';
import type { Action, Controls } from './controls.ts';

/** 프로그램에 넣은 글꼴은 어느 PC 에서나 보인다. 나머지는 PC 에 있을 때만 목록에 넣는다. */
const OWN_FONTS = ['Pretendard', 'Noto Sans KR', '나눔고딕', '나눔명조', 'Arimo', 'Tinos', 'Carlito', 'Caladea'];
const OTHER_FONTS = ['맑은 고딕', '바탕', '돋움', '굴림', '궁서', '함초롬바탕', '함초롬돋움', 'Arial', 'Calibri', 'Cambria', 'Georgia', 'Tahoma', 'Times New Roman', 'Verdana', 'Courier New'];

/** 없는 글꼴은 뒤에 적은 글꼴의 폭을 그대로 따른다. */
function installed(font: string): boolean {
  const pen = document.createElement('canvas').getContext('2d')!;
  const width = (family: string) => {
    pen.font = `40px ${family}`;
    return pen.measureText('mmWWiill 가나').width;
  };
  return ['monospace', 'serif', 'sans-serif'].every((other) => width(`"${font}", ${other}`) !== width(other));
}

const SIZES = [8, 9, 10, 10.5, 11, 12, 13, 14, 16, 18, 20, 22, 24, 28, 32, 36, 48, 72];
const COLORS: [name: string, value: string][] = [
  ['검정', '#000000'], ['진한 회색', '#404040'], ['회색', '#7f7f7f'], ['흰색', '#ffffff'], ['빨강', '#c00000'], ['주황', '#e36c09'], ['노랑', '#bf9000'], ['초록', '#00836d'],
  ['연두', '#76923c'], ['하늘', '#0099cc'], ['파랑', '#0044cc'], ['남색', '#1f3864'], ['보라', '#7030a0'], ['분홍', '#cc3377'], ['갈색', '#7f4a1e'],
];
/** 파일에는 이 이름으로 적힌다. 정해진 색만 쓸 수 있다. */
const LIGHTS: [name: string, value: string, shown: string][] = [
  ['노랑', 'yellow', '#ffff00'], ['연두', 'green', '#00ff00'], ['하늘', 'cyan', '#00ffff'], ['분홍', 'magenta', '#ff00ff'], ['파랑', 'blue', '#0000ff'], ['빨강', 'red', '#ff0000'], ['회색', 'lightGray', '#c0c0c0'], ['없음', 'none', 'transparent'],
];

/** 도구 줄에서 문서로 돌아갈 때 부른다. */
interface Desk {
  controls: Controls;
  focus(): void;
}

/** 글자와 문단의 모양을 고치는 도구 줄. 부품의 감춘 단추를 대신 누르고, 그 단추의 상태를 따라 보여 준다. */
export class FormatBar {
  private desk: Desk;
  private watch: (() => void)[] = [];

  constructor(host: HTMLElement, desk: Desk) {
    this.desk = desk;
    host.replaceChildren(
      this.styles(),
      this.font(),
      this.size(),
      this.group(
        this.toggle('bold', '굵게 (Ctrl+B)', { type: 'format', key: 'bold' }),
        this.toggle('italic', '기울임 (Ctrl+I)', { type: 'format', key: 'italic' }),
        this.toggle('underline', '밑줄 (Ctrl+U)', { type: 'format', key: 'underline' }),
        this.toggle('strike', '취소선', { type: 'format', key: 'strike' }),
        this.palette('ink', '글자 색', 'Font color', COLORS.map(([name, value]) => [name, value, value])),
        this.palette('write', '글자 배경색', 'Text highlight', LIGHTS),
        this.press('erase-format', '글자 모양 지우기', { type: 'clear' }),
      ),
      this.group(
        this.toggle('left', '왼쪽 맞춤 (Ctrl+L)', { type: 'align', value: 'left' }),
        this.toggle('center', '가운데 맞춤 (Ctrl+E)', { type: 'align', value: 'center' }),
        this.toggle('right', '오른쪽 맞춤 (Ctrl+R)', { type: 'align', value: 'right' }),
        this.toggle('justify', '양쪽 맞춤 (Ctrl+J)', { type: 'align', value: 'justify' }),
        this.spacing(),
      ),
      this.group(
        this.toggle('bullets', '글머리 기호', { type: 'list', key: 'bullet' }),
        this.toggle('numbers', '번호 매기기', { type: 'list', key: 'number' }),
        this.press('outdent', '내어쓰기', { type: 'paragraph', key: 'indent', value: 'decrease' }),
        this.press('indent', '들여쓰기', { type: 'paragraph', key: 'indent', value: 'increase' }),
      ),
      this.group(
        this.press('letters', '글자 모양 자세히', { type: 'formatDialog', kind: 'font' }, '글자', true),
        this.press('paragraph', '문단 모양 자세히', { type: 'formatDialog', kind: 'paragraph' }, '문단', true),
        this.press('replace', '찾아 바꾸기 (Ctrl+H)', { type: 'search', focus: 'replace' }, '찾아 바꾸기', true),
      ),
    );
    drawIcons(host);
    this.refresh();
  }

  /** 고른 글이 바뀌면 단추와 칸이 그 글의 모양을 보여 준다. */
  refresh(): void {
    for (const look of this.watch) look();
  }

  private group(...items: HTMLElement[]): HTMLElement {
    return element('span', { className: 'edit-group' }, ...items);
  }

  /** 누른 뒤 글을 이어 쓸 수 있게 문서로 돌아간다. `stays` 면 부품이 창을 띄우므로 그대로 둔다. */
  private press(icon: string, title: string, action: Action, label = '', stays = false): HTMLButtonElement {
    const made = button('', () => {
      this.desk.controls.press(action);
      if (!stays) this.desk.focus();
      this.refresh();
    }, { title, ariaLabel: label || title });
    made.dataset.icon = icon;
    if (label) made.append(element('span', {}, label));
    // 누르는 동안 문서에서 고른 글이 풀리지 않게 한다.
    made.onmousedown = (event) => event.preventDefault();
    this.watch.push(() => (made.disabled = this.desk.controls.button(action)?.disabled ?? true));
    return made;
  }

  private toggle(icon: string, title: string, action: Action): HTMLButtonElement {
    const made = this.press(icon, title, action);
    this.watch.push(() => (made.ariaPressed = this.desk.controls.button(action)?.ariaPressed ?? 'false'));
    return made;
  }

  private select(title: string, options: [value: string, name: string][], choose: (value: string) => void): HTMLSelectElement {
    const made = element('select', { title, ariaLabel: title }, ...options.map(([value, name]) => element('option', { value }, name)));
    made.onchange = () => {
      choose(made.value);
      this.desk.focus();
      this.refresh();
    };
    return made;
  }

  /** 문서에 든 스타일을 그대로 보여 준다. */
  private styles(): HTMLElement {
    const list = () => this.desk.controls.paragraphStyles;
    const made = this.select('문단 스타일', [], (value) => this.desk.controls.setParagraphStyle(value));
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

  /** 목록에 없는 이름도 적을 수 있다. */
  private combo(id: string, title: string, label: string, values: readonly (string | number)[]): HTMLElement {
    const list = element('datalist', { id: `${id}-list` }, ...values.map((value) => element('option', { value: String(value) })));
    const input = element('input', { id, title, ariaLabel: title, autocomplete: 'off', spellcheck: false });
    input.setAttribute('list', list.id);
    let shown = '';
    const apply = () => {
      const value = input.value.trim();
      if (value && value !== shown) this.desk.controls.type(label, value);
      this.desk.focus();
      this.refresh();
    };
    // 목록은 적힌 글자로 걸러지므로, 누르면 비워서 모두 보여 준다. 고르지 않고 나가면 되살린다.
    input.onfocus = () => {
      input.placeholder = shown;
      input.value = '';
    };
    input.onblur = () => (input.value = shown);
    input.oninput = (event) => {
      if (!(event instanceof InputEvent) || event.inputType === 'insertReplacementText') apply();
    };
    input.onkeydown = (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        apply();
      } else if (event.key === 'Escape') this.desk.focus();
    };
    this.watch.push(() => {
      shown = this.desk.controls.named<HTMLInputElement>('input', label)?.value ?? '';
      if (document.activeElement !== input) input.value = shown;
    });
    return element('span', { className: `edit-${id}` }, input, list);
  }

  private font = () => this.combo('font-name', '글꼴', 'Font family', [...OTHER_FONTS.filter(installed), ...OWN_FONTS]);
  private size = () => this.combo('font-size', '글자 크기(pt)', 'Font size', SIZES);

  private spacing(): HTMLElement {
    const label = 'Line spacing';
    const made = this.select('줄 간격', [['inherit', '줄 간격'], ...[240, 276, 360, 480, 600, 720].map((value): [string, string] => [`auto:${value}`, `${value / 240}줄`])], (value) => this.desk.controls.choose(label, value));
    this.watch.push(() => {
      const source = this.desk.controls.named<HTMLSelectElement>('select', label);
      made.value = source?.value ?? 'inherit';
      if (made.selectedIndex < 0) made.value = 'inherit';
    });
    return made;
  }

  /** 누르면 색이 펼쳐진다. */
  private palette(icon: string, title: string, label: string, colors: [name: string, value: string, shown: string][]): HTMLElement {
    const panel = element('span', { className: 'edit-palette', popover: 'auto' });
    panel.append(
      ...colors.map(([name, value, shown]) => {
        const made = button('', () => {
          panel.hidePopover();
          this.desk.controls.paint(label, value);
          this.desk.focus();
        }, { title: name, ariaLabel: `${title} ${name}`, className: value === 'none' ? 'none' : '' });
        made.style.background = shown;
        made.onmousedown = (event) => event.preventDefault();
        return made;
      }),
    );
    const opener = button('', () => {
      panel.togglePopover();
      const { left, bottom } = opener.getBoundingClientRect();
      panel.style.left = `${Math.min(left, innerWidth - panel.offsetWidth - 8)}px`;
      panel.style.top = `${bottom + 4}px`;
    }, { title, ariaLabel: title, ariaHasPopup: 'true' });
    opener.dataset.icon = icon;
    opener.onmousedown = (event) => event.preventDefault();
    return element('span', {}, opener, panel);
  }
}
