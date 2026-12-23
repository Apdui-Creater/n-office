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

/** 시작 화면의 도구 단추. 그림은 도구 이름으로 찾는다. */
export function toolCards<T extends string>(tools: { tool: T; name: string; what: string; icon?: string }[], open: (tool: T) => void): HTMLElement[] {
  return tools.map(({ tool, name, what, icon }) => {
    const card = button('', () => open(tool), { className: 'tool-card', title: what });
    card.dataset.icon = icon ?? tool;
    card.append(element('span', {}, name));
    return card;
  });
}
