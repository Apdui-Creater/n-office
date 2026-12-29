/** 부품이 띄우는 창의 제목을 도구 줄의 단추 이름과 맞춘다. `names` 는 창의 data-dialog 나 class 로 찾는다. 끊는 함수를 돌려준다. */
export function nameDialogs(root: ShadowRoot, names: Record<string, string>): () => void {
  const name = () => {
    for (const dialog of root.querySelectorAll<HTMLElement & { heading?: string }>('office-ui-dialog')) {
      const heading = Object.entries(names).find(([key]) => dialog.dataset.dialog === key || dialog.classList.contains(key))?.[1];
      if (heading && dialog.heading !== heading) dialog.heading = heading;
    }
  };
  const watcher = new MutationObserver(name);
  watcher.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'heading'] });
  return () => watcher.disconnect();
}
