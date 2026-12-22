import { button, element } from './dom.ts';

/** 창 가운데에 묻고, 고른 단추의 차례를 돌려준다. Esc 를 누르면 undefined. */
export function ask(title: string, text: string, ...choices: string[]): Promise<number | undefined> {
  return new Promise((resolve) => {
    const dialog = element('dialog', { className: 'ask' }, element('h2', {}, title), element('p', {}, text));
    const close = (choice?: number) => {
      dialog.remove();
      resolve(choice);
    };
    dialog.append(element('div', { className: 'buttons' }, ...choices.map((label, i) => button(label, () => close(i)))));
    dialog.oncancel = () => close();
    document.body.append(dialog);
    dialog.showModal();
  });
}

export const dialogOpen = (): boolean => !!document.querySelector('dialog[open]');
