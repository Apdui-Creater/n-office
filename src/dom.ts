/** 문서에서 온 글자가 HTML 로 해석되지 않도록, 화면 요소는 모두 이 함수로 만든다. */
export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const made = Object.assign(document.createElement(tag), props);
  made.append(...children);
  return made;
}

export const button = (label: string, onclick: () => void, props: Partial<HTMLButtonElement> = {}): HTMLButtonElement =>
  element('button', { type: 'button', onclick, ...props }, label);
