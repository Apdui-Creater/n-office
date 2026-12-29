import { button, element } from './dom.ts';

/** 창 가운데에 묻고, 고른 단추의 차례를 돌려준다. Esc 를 누르면 undefined. Enter 는 첫 단추를 누른다. */
export const ask = (title: string, text: string, ...choices: string[]): Promise<number | undefined> => askAt(0, title, text, ...choices);

/** Enter 가 누를 단추를 정해서 묻는다. */
export function askAt(first: number, title: string, text: string, ...choices: string[]): Promise<number | undefined> {
  return new Promise((resolve) => {
    const dialog = element('dialog', { className: 'ask' }, element('h2', {}, title), element('p', {}, text));
    const close = (choice?: number) => {
      dialog.remove();
      resolve(choice);
    };
    const made = choices.map((label, i) => button(label, () => close(i), { className: first && i === first ? 'primary' : '' }));
    dialog.append(element('div', { className: 'buttons' }, ...made));
    dialog.oncancel = () => close();
    document.body.append(dialog);
    dialog.showModal();
    made[first].focus();
  });
}

/** 암호를 묻는다. 그만두면 undefined. */
export function askSecret(title: string, text: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const input = element('input', { type: 'password', autocomplete: 'off', ariaLabel: '암호' });
    const close = (answer?: string) => {
      dialog.remove();
      resolve(answer);
    };
    const form = element(
      'form',
      {},
      input,
      element('div', { className: 'buttons' }, button('취소', () => close()), element('button', { type: 'submit', className: 'primary' }, '열기')),
    );
    form.onsubmit = (event) => {
      event.preventDefault();
      close(input.value);
    };
    const dialog = element('dialog', { className: 'ask' }, element('h2', {}, title), element('p', {}, text), form);
    dialog.oncancel = () => close();
    document.body.append(dialog);
    dialog.showModal();
    input.focus();
  });
}

export const dialogOpen = (): boolean => !!document.querySelector('dialog[open]');
