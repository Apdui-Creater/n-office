import { button, element } from './dom.ts';

/** 도구 오른쪽 칸을 이루는 것들 */
export const heading = (text: string): HTMLElement => element('h3', {}, text);
export const note = (text: string): HTMLElement => element('p', { className: 'side-note' }, text);

/** 하나를 고르는 단추들 */
export const pills = <T>(name: string, items: readonly (readonly [string, T])[], now: T, set: (value: T) => void): HTMLElement =>
  element(
    'div',
    { className: 'tool-pills', role: 'group', ariaLabel: name },
    ...items.map(([text, value]) => button(text, () => set(value), { ariaPressed: String(value === now) })),
  );

export const labelled = (text: string, ...inside: (Node | string)[]): HTMLElement => element('label', { className: 'tool-field' }, element('span', {}, text), ...inside);

/** 글 한 줄. set 은 쓸 수 있게 다듬은 값을 돌려준다. */
export function textField(text: string, value: string, set: (value: string) => string, { placeholder = '', unit = '', maxLength = 200 } = {}): HTMLElement {
  const field = element('input', { type: 'text', value, placeholder, maxLength });
  field.oninput = () => {
    const clean = set(field.value);
    if (clean !== field.value) field.value = clean;
  };
  return labelled(text, field, element('small', {}, unit));
}

export function slider(text: string, value: number, min: number, max: number, set: (value: number) => void, unit = '%'): HTMLElement {
  const shown = element('output', {}, `${value}${unit}`);
  const input = element('input', { type: 'range', min: String(min), max: String(max), value: String(value) });
  input.oninput = () => {
    shown.textContent = `${input.value}${unit}`;
    set(Number(input.value));
  };
  return element('label', { className: 'tool-field slider' }, element('span', {}, text, shown), input);
}

export function check(text: string, value: boolean, set: (value: boolean) => void): HTMLElement {
  const input = element('input', { type: 'checkbox', checked: value });
  input.onchange = () => set(input.checked);
  return element('label', { className: 'setting check' }, input, text);
}

const PLACES = ['왼쪽 위', '가운데 위', '오른쪽 위', '왼쪽', '가운데', '오른쪽', '왼쪽 아래', '가운데 아래', '오른쪽 아래'];

/** 3×3 칸에서 자리를 고른다. only 를 주면 그 자리만 고를 수 있다. */
export const places = (now: unknown, set: (place: number) => void, only = PLACES.map((_, i) => i)): HTMLElement =>
  element(
    'div',
    { className: 'tool-places', role: 'group', ariaLabel: '자리' },
    ...PLACES.map((name, i) => button('', () => set(i), { ariaLabel: name, title: name, ariaPressed: String(now === i), disabled: !only.includes(i) })),
  );

/** 그림 파일을 고르는 단추 */
export function imagePick(text: string, set: (image: Blob) => void): Node[] {
  const input = element('input', { type: 'file', accept: 'image/*', hidden: true });
  input.onchange = () => input.files?.[0] && set(input.files[0]);
  return [input, button(text, () => input.click())];
}
