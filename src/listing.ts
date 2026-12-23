import { button, element } from './dom.ts';
import { drawIcons } from './icons.ts';

/** 홈의 표. 줄이 많으면 표 안에서 스크롤하고 머리글은 남는다. 줄은 어디를 눌러도 첫 단추를 누른 것과 같다. */
export function listing(label: string, heads: [text: string, className: string][], rows: HTMLTableRowElement[]): HTMLElement {
  const table = element(
    'table',
    { ariaLabel: label },
    element('thead', {}, element('tr', {}, ...heads.map(([text, className]) => element('th', { scope: 'col', className }, text)))),
    element('tbody', {}, ...rows),
  );
  drawIcons(table);
  return element('div', { className: 'listing' }, table);
}

export function listRow(...cells: (Node | string)[]): HTMLTableRowElement {
  const row = element('tr', {}, ...cells.map((cell) => element('td', {}, cell)));
  row.onclick = ({ target }) => {
    if (!(target as Element).closest('button')) row.querySelector('button')?.click();
  };
  return row;
}

/** 줄 끝에 두는 작은 그림 단추 */
export function rowButton(icon: string, label: string, title: string, press: () => void): HTMLButtonElement {
  const made = button('', press, { className: 'row-button', ariaLabel: label, title });
  made.dataset.icon = icon;
  return made;
}
