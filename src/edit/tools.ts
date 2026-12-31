import { button, element } from '../dom.ts';
import { drawIcons } from '../icons.ts';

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

export const fonts = (): string[] => [...OTHER_FONTS.filter(installed), ...OWN_FONTS];

export const COLORS: [name: string, value: string][] = [
  ['검정', '#000000'], ['진한 회색', '#404040'], ['회색', '#7f7f7f'], ['흰색', '#ffffff'], ['빨강', '#c00000'], ['주황', '#e36c09'], ['노랑', '#bf9000'], ['초록', '#00836d'],
  ['연두', '#76923c'], ['하늘', '#0099cc'], ['파랑', '#0044cc'], ['남색', '#1f3864'], ['보라', '#7030a0'], ['분홍', '#cc3377'], ['갈색', '#7f4a1e'],
];

/** 단추 하나가 하는 일 */
export interface Deed {
  run(): void;
  enabled(): boolean;
  pressed?(): boolean;
}

export type Swatch = [name: string, value: string, shown: string];

/** 고치는 화면의 도구 줄. 고른 자리가 바뀔 때마다 `refresh` 로 단추와 칸이 그 자리의 모양을 보여 준다. */
export class Toolbar {
  protected watch: (() => void)[] = [];
  /** 도구 줄에서 문서로 돌아갈 때 부른다. */
  private back: () => void;

  constructor(back: () => void) {
    this.back = back;
  }

  protected fill(host: HTMLElement, ...items: HTMLElement[]): void {
    host.replaceChildren(...items);
    drawIcons(host);
    this.refresh();
  }

  refresh(): void {
    for (const look of this.watch) look();
  }

  protected group(...items: HTMLElement[]): HTMLElement {
    return element('span', { className: 'edit-group' }, ...items);
  }

  /** 누른 뒤 글을 이어 쓸 수 있게 문서로 돌아간다. `stays` 면 창이 뜨므로 그대로 둔다. */
  protected press(icon: string, title: string, deed: Deed, label = '', stays = false): HTMLButtonElement {
    const made = button('', () => {
      deed.run();
      if (!stays) this.back();
      this.refresh();
    }, { title, ariaLabel: label || title });
    if (icon) made.dataset.icon = icon;
    if (label) made.append(element('span', {}, label));
    // 누르는 동안 문서에서 고른 자리가 풀리지 않게 한다.
    made.onmousedown = (event) => event.preventDefault();
    this.watch.push(() => (made.disabled = !deed.enabled()));
    const { pressed } = deed;
    if (pressed) this.watch.push(() => (made.ariaPressed = String(pressed())));
    return made;
  }

  protected select(title: string, options: [value: string, name: string][], choose: (value: string) => void): HTMLSelectElement {
    const made = element('select', { title, ariaLabel: title }, ...options.map(([value, name]) => element('option', { value }, name)));
    made.onchange = () => {
      choose(made.value);
      this.back();
      this.refresh();
    };
    return made;
  }

  /** 목록에 없는 이름도 적을 수 있다. */
  protected combo(id: string, title: string, values: readonly (string | number)[], read: () => string, write: (value: string) => void): HTMLElement {
    const list = element('datalist', { id: `${id}-list` }, ...values.map((value) => element('option', { value: String(value) })));
    const input = element('input', { id, title, ariaLabel: title, autocomplete: 'off', spellcheck: false });
    input.setAttribute('list', list.id);
    let shown = '';
    const apply = () => {
      const value = input.value.trim();
      if (value && value !== shown) write(value);
      this.back();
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
      } else if (event.key === 'Escape') this.back();
    };
    this.watch.push(() => {
      shown = read();
      if (document.activeElement !== input) input.value = shown;
    });
    return element('span', { className: `edit-${id}` }, input, list);
  }

  /** 누르면 아래로 펼쳐지는 칸. 안에서 고르면 닫힌다. */
  protected opens(icon: string, title: string, label: string, panel: HTMLElement, enabled?: () => boolean): HTMLElement {
    panel.popover = 'auto';
    const opener = button('', () => undefined, { title, ariaLabel: label || title, ariaHasPopup: 'true' });
    // 이어 두지 않으면, 펼친 채로 다시 누를 때 닫혔다가 바로 다시 열린다.
    opener.popoverTargetElement = panel;
    opener.onclick = (event) => {
      event.preventDefault();
      if (!panel.togglePopover()) return;
      const { left, bottom } = opener.getBoundingClientRect();
      panel.style.left = `${Math.min(left, innerWidth - panel.offsetWidth - 8)}px`;
      panel.style.top = `${bottom + 4}px`;
    };
    opener.dataset.icon = icon;
    if (label) opener.append(element('span', {}, label));
    opener.onmousedown = (event) => event.preventDefault();
    if (enabled) this.watch.push(() => (opener.disabled = !enabled()));
    return element('span', {}, opener, panel);
  }

  protected palette(icon: string, title: string, colors: Swatch[], paint: (value: string) => void, label = '', enabled?: () => boolean): HTMLElement {
    const panel = element('span', { className: 'edit-palette' });
    panel.append(
      ...colors.map(([name, value, shown]) => {
        const made = button('', () => {
          panel.hidePopover();
          paint(value);
          this.back();
        }, { title: name, ariaLabel: `${title} ${name}`, className: value === 'none' ? 'none' : '' });
        made.style.background = shown;
        made.onmousedown = (event) => event.preventDefault();
        return made;
      }),
    );
    return this.opens(icon, title, label, panel, enabled);
  }

  /** 이름으로 고르는 목록. `stays` 인 것은 창을 띄운다. */
  protected menu(icon: string, title: string, label: string, items: [name: string, deed: Deed, stays?: boolean][]): HTMLElement {
    const panel = element('span', { className: 'edit-menu' });
    panel.append(...items.map(([name, deed, stays]) => this.press('', name, { ...deed, run: () => (panel.hidePopover(), deed.run()) }, name, stays)));
    return this.opens(icon, title, label, panel, () => items.some(([, deed]) => deed.enabled()));
  }
}
