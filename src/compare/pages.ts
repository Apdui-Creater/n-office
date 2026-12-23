import type { Content } from '../content.ts';
import { button, element } from '../dom.ts';
import type { Engine } from '../engines/types.ts';
import { drawIcons } from '../icons.ts';
import type { Clause } from './clauses.ts';
import type { Range } from './diff.ts';

export interface Version {
  title: string;
  engine: Engine;
  content: Content;
  clause?: Clause;
  ranges: Range[];
}

/** 원본 페이지에 바뀐 자리를 칠해 보여 준다. */
class Leaf {
  readonly root: HTMLElement;
  private version: Version;
  private stage = element('div', { className: 'versus-stage', tabIndex: 0 });
  private label = element('span');
  private pages: number[];
  private at = 0;
  private release: () => void = () => {};
  private closed = false;

  constructor(version: Version) {
    this.version = version;
    this.pages = [...new Set(version.clause?.pieces.map(({ page }) => page))];
    const step = (icon: string, name: string, by: number) => {
      const made = button('', () => void this.go(this.at + by), { ariaLabel: name, title: name });
      made.dataset.icon = icon;
      return made;
    };
    this.root = element(
      'section',
      { ariaLabel: version.title },
      element('header', {}, element('b', {}, version.title), ...(this.pages.length ? [step('previous', '이전 페이지', -1), this.label, step('next', '다음 페이지', 1)] : [])),
      this.stage,
    );
    if (!this.pages.length) this.stage.append(element('p', {}, '이 문서에는 없습니다.'));
  }

  /** 처음 바뀐 곳이 있는 페이지부터 보여 준다. */
  start(): Promise<void> {
    const first = this.version.ranges[0]?.[0] ?? 0;
    const page = this.version.clause?.pieces.findLast(({ at }) => at <= first)?.page;
    return this.go(page === undefined ? 0 : this.pages.indexOf(page));
  }

  close(): void {
    this.closed = true;
    this.release();
  }

  private async go(at: number): Promise<void> {
    const page = this.pages[at];
    if (page === undefined) return;
    this.at = at;
    const { engine, content, clause, ranges } = this.version;
    this.label.textContent = `${page + 1}페이지`;
    const { width, height } = engine.pages[page];
    const scale = Math.max(0.3, (this.stage.clientWidth - 32) / width);
    const inner = element('div', { className: 'versus-page' });
    const sheet = element('div', { className: 'page' }, inner);
    sheet.style.cssText = `width:${width * scale}px;height:${height * scale}px`;
    this.release();
    this.release = () => {};
    this.stage.replaceChildren(sheet);
    this.stage.scrollTop = 0;
    try {
      const release = await engine.render(page, inner, scale);
      if (this.closed || this.at !== at) return release();
      this.release = release;
      const text = await content.textOf(page);
      if (this.closed || this.at !== at) return;
      const boxes = clause!.pieces
        .filter((piece) => piece.page === page)
        .flatMap(({ at, length, from }) => ranges.map(([a, b]) => [Math.max(a, at) - at + from, Math.min(b, at + length) - at + from]))
        .filter(([from, to]) => from < to)
        .flatMap(([from, to]) => text.boxes(from, to));
      const layer = element('div', { className: 'marks' });
      for (const { x, y, w, h } of boxes) {
        const mark = element('div', { className: 'mark' });
        mark.style.cssText = `left:${x * scale}px;top:${y * scale}px;width:${w * scale}px;height:${h * scale}px`;
        layer.append(mark);
      }
      sheet.append(layer);
      if (boxes.length) this.stage.scrollTop = Math.max(0, Math.min(...boxes.map(({ y }) => y)) * scale - 80);
    } catch (error) {
      if (this.closed) return;
      console.error(error);
      inner.replaceChildren(element('p', { className: 'page-error' }, '이 페이지를 표시하지 못했습니다.'));
    }
  }
}

/** 조문이 있는 원본 페이지를 나란히 띄운다. */
export function showPages(title: string, versions: Version[]): void {
  const leaves = versions.map((version) => new Leaf(version));
  const close = () => {
    for (const leaf of leaves) leaf.close();
    dialog.remove();
  };
  const shut = button('닫기', close);
  const dialog = element(
    'dialog',
    { className: 'compare versus-pages', ariaLabel: title },
    element('header', {}, element('h2', {}, title), shut),
    element('div', { className: 'versus-leaves' }, ...leaves.map(({ root }) => root)),
  );
  dialog.oncancel = close;
  drawIcons(dialog);
  document.body.append(dialog);
  dialog.showModal();
  shut.focus();
  for (const leaf of leaves) void leaf.start();
}
