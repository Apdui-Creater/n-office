/**
 * 편집 부품은 자기 명령을 화면의 단추와 고르는 칸으로만 내놓는다. 그 화면은 감추고, N-Vkit 의 도구 줄이 대신 누른다.
 * 부품의 버전을 고정해 쓰므로 이름이 바뀌지 않는다. 버전을 올리면 tests/smoke.ts 로 확인한다.
 */
export type Action = { type: string } & Record<string, string | boolean>;

export class Controls {
  private root: ShadowRoot;
  /** 글을 칠 때마다 찾으면 느려서, 찾은 단추를 기억한다. */
  private known = new Map<Action, HTMLButtonElement>();

  constructor(root: ShadowRoot) {
    this.root = root;
  }

  button(action: Action): HTMLButtonElement | null {
    const known = this.known.get(action);
    if (known?.isConnected) return known;
    // 적힌 차례가 달라도 찾는다.
    const same = (text: string) => {
      const found = JSON.parse(text) as Action;
      const keys = Object.keys(action);
      return keys.length === Object.keys(found).length && keys.every((key) => found[key] === action[key]);
    };
    const found = [...this.root.querySelectorAll<HTMLButtonElement>('button[data-action^="{"]')].find((each) => same(each.dataset.action!)) ?? null;
    if (found) this.known.set(action, found);
    return found;
  }

  /** 이름은 부품의 영어 이름이다. 화면 말을 바꿔도 그대로다. */
  named<T extends HTMLElement>(tag: 'select' | 'input' | 'button', label: string): T | null {
    return this.root.querySelector<T>(`${tag}[data-localearialabel="${label}"]`);
  }

  press(action: Action): void {
    this.button(action)?.click();
  }

  choose(label: string, value: string): void {
    const select = this.named<HTMLSelectElement>('select', label);
    if (!select || select.disabled) return;
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  }

  /** 적어 넣는 칸(글꼴, 크기)에 값을 넣는다. */
  type(label: string, value: string): void {
    const input = this.named<HTMLInputElement>('input', label);
    if (!input || input.disabled) return;
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }));
  }

  /** 색 단추는 마지막에 고른 색을 칠한다. 그 색을 바꿔 놓고 누른다. */
  paint(label: string, value: string): void {
    const made = this.named<HTMLButtonElement>('button', label);
    if (!made || made.disabled) return;
    made.dataset.value = value;
    made.click();
  }

  startSearch(): void {
    setTimeout(() => {
      const find = this.named<HTMLInputElement>('input', 'Find text');
      find?.focus();
      find?.select();
    });
  }

  get paragraphStyles(): HTMLSelectElement | null {
    return this.root.querySelector('select[data-paragraph-styles]');
  }

  setParagraphStyle(value: string): void {
    const select = this.paragraphStyles;
    if (!select) return;
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  }
}
