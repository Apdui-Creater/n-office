import { button, element } from './dom.ts';
import { drawIcons } from './icons.ts';
import { ranges } from './pdf/order.ts';

type Which = 'current' | 'all' | 'chosen';

export interface TurnTarget {
  readonly pageCount: number;
  readonly current: number;
  /** 돌린 페이지가 있는가 */
  readonly turned: boolean;
  /** by 는 오른쪽으로 90도씩 몇 번. pages 가 없으면 문서 전체 */
  turn(by: number, pages?: number[]): void;
  reset(): void;
  save(): void;
}

/** 연 문서를 돌리는 창. 단추를 눌러도 닫히지 않아 이어서 돌릴 수 있다. */
export class TurnMenu {
  private which: Which = 'all';
  private host: HTMLElement;
  private target: TurnTarget;
  private range = element('input', { type: 'text', placeholder: '예: 2, 5-8', ariaLabel: '돌릴 페이지', autocomplete: 'off', spellcheck: false });
  private problem = element('p', { className: 'hint', role: 'status' });
  private choices = new Map<Which, HTMLButtonElement>();
  private undo = button('원래대로', () => this.act(() => this.target.reset()));
  private save = button('돌린 대로 저장', () => {
    this.host.hidePopover();
    this.target.save();
  }, { className: 'primary' });

  constructor(host: HTMLElement, target: TurnTarget) {
    this.host = host;
    this.target = target;
    const which = element('div', { className: 'turn-which', role: 'group', ariaLabel: '돌릴 페이지' });
    for (const [value, label] of [['all', '문서 전체'], ['current', '지금 페이지'], ['chosen', '고른 페이지']] as [Which, string][]) {
      const choice = button(label, () => this.choose(value));
      this.choices.set(value, choice);
      which.append(choice);
    }
    const way = (label: string, by: number, icon: string) => {
      const made = button('', () => this.turn(by));
      made.dataset.icon = icon;
      made.append(element('span', {}, label));
      return made;
    };
    this.range.onkeydown = (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      this.turn(1);
    };
    host.replaceChildren(
      element('h2', {}, '돌리기'),
      which,
      this.range,
      element('div', { className: 'turn-ways' }, way('왼쪽으로', -1, 'turn-left'), way('오른쪽으로', 1, 'turn')),
      this.problem,
      element('div', { className: 'buttons' }, this.undo, this.save),
      element('p', { className: 'hint' }, '원본은 그대로 두고 새 PDF로 저장합니다.'),
    );
    drawIcons(host);
    this.choose('all');
  }

  refresh(): void {
    this.undo.disabled = this.save.disabled = !this.target.turned;
  }

  private choose(which: Which): void {
    this.which = which;
    for (const [value, choice] of this.choices) choice.ariaPressed = String(value === which);
    this.range.hidden = which !== 'chosen';
    this.problem.textContent = '';
    if (which === 'chosen') this.range.focus();
    this.refresh();
  }

  private turn(by: number): void {
    if (this.which === 'all') return this.act(() => this.target.turn(by));
    if (this.which === 'current') return this.act(() => this.target.turn(by, [this.target.current]));
    const groups = this.range.value.trim() ? ranges(this.range.value, this.target.pageCount) : '돌릴 페이지를 적어 주세요. 예: 2, 5-8';
    if (typeof groups === 'string') {
      this.problem.textContent = groups;
      return this.range.focus();
    }
    // 두 번 적은 페이지를 두 번 돌리지 않는다.
    this.act(() => this.target.turn(by, [...new Set(groups.flatMap(({ at }) => at))]));
  }

  private act(change: () => void): void {
    this.problem.textContent = '';
    change();
    this.refresh();
  }
}
