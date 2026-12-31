import { renderAsync } from 'docx-preview';
import type { Heading } from '../outline.ts';
import { checkDocx, disarmLinks, keepOwnStyles } from './docx-safe.ts';
import { DomText, createStage, stagedText } from './dom-text.ts';
import type { Engine, OpenOptions, PageSize } from './types.ts';

/** 한 페이지에 들어갈 조각. 문단이 두 페이지에 걸치면 같은 문단이 두 페이지에 모두 들어간다. */
type Block = { element: HTMLElement; rows?: HTMLTableRowElement[] };

interface Page extends PageSize {
  section: HTMLElement;
  blocks: Block[];
  /** 첫 조각의 위에서 이만큼은 앞 페이지에 이미 나왔다(px) */
  skip: number;
  /** 본문에 보여 줄 높이(px) */
  visible: number;
  /** 이 페이지가 시작할 때의 번호 매기기 값 */
  counters: string;
}

/** 문단 안에서 limit 를 넘지 않는 마지막 줄의 아래쪽 */
function lastLineAbove(element: HTMLElement, limit: number): number | undefined {
  const range = document.createRange();
  range.selectNodeContents(element);
  let bottom: number | undefined;
  for (const rect of range.getClientRects()) {
    if (rect.height > 0 && rect.bottom <= limit && (bottom === undefined || rect.bottom > bottom)) bottom = rect.bottom;
  }
  return bottom;
}

/** 번호 매기기는 CSS 카운터라서, 페이지를 따로 그리면 1부터 다시 센다. 페이지마다 시작 값을 구해 둔다. */
class Counters {
  private values = new Map<string, number>();
  pass(root: HTMLElement): void {
    for (const element of [root, ...root.querySelectorAll<HTMLElement>('p')]) {
      const style = getComputedStyle(element);
      this.apply(style.counterReset, (_, value) => value);
      this.apply(style.counterIncrement, (old, value) => old + value);
      this.apply(style.counterSet, (_, value) => value);
    }
  }
  private apply(list: string, next: (old: number, value: number) => number): void {
    for (const [, name, value] of list.matchAll(/([^\s\d-][^\s]*) (-?\d+)/g)) {
      this.values.set(name, next(this.values.get(name) ?? 0, Number(value)));
    }
  }
  toString(): string {
    return [...this.values].map(([name, value]) => `${name} ${value}`).join(' ') || 'none';
  }
}

function paginate(section: HTMLElement, counters: Counters): Page[] {
  const article = section.querySelector('article')!;
  const style = getComputedStyle(section);
  const width = section.offsetWidth;
  const height = parseFloat(style.minHeight);
  const room = height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  const pages: Page[] = [];
  let start = article.getBoundingClientRect().top;
  let page: Page;

  const newPage = (firstTop: number) => {
    page = { section, width, height, blocks: [], skip: Math.max(0, start - firstTop), visible: room, counters: String(counters) };
    pages.push(page);
  };
  const breakAt = (y: number, firstTop: number) => {
    page.visible = Math.min(room, y - start);
    start = y;
    newPage(firstTop);
  };
  newPage(start);

  for (const element of [...article.children] as HTMLElement[]) {
    if (element instanceof HTMLTableElement) {
      let part: Block | undefined;
      for (const row of element.rows) {
        const { top, bottom } = row.getBoundingClientRect();
        if (bottom - start > room && (page!.blocks.length || part)) {
          breakAt(top, top);
          part = undefined;
        }
        if (!part) page!.blocks.push((part = { element, rows: [] }));
        part.rows!.push(row);
      }
    } else {
      const { top, bottom } = element.getBoundingClientRect();
      if (bottom - start > room && page!.blocks.length && lastLineAbove(element, start + room) === undefined) breakAt(top, top);
      page!.blocks.push({ element });
      while (bottom - start > room + 1) {
        // 한 줄도 못 들어가는 큰 그림은 페이지 높이만큼 잘라 이어 보여 준다.
        const line = lastLineAbove(element, start + room);
        const y = line !== undefined && line > start + 1 ? line : start + room;
        breakAt(y, top);
        page!.blocks.push({ element });
      }
    }
    counters.pass(element);
  }
  return pages;
}

function build(page: Page): { section: HTMLElement; clip: HTMLElement } {
  const section = page.section.cloneNode(false) as HTMLElement;
  const clip = document.createElement('div');
  section.style.height = `${page.height}px`;
  section.style.margin = '0';
  section.style.counterReset = page.counters;
  for (const child of page.section.children) {
    if (child.tagName !== 'ARTICLE') {
      section.append(child.cloneNode(true));
      continue;
    }
    clip.style.cssText = `height:${page.visible}px;margin-bottom:auto;overflow:hidden`;
    const article = child.cloneNode(false) as HTMLElement;
    article.style.marginTop = `${-page.skip}px`;
    for (const { element, rows } of page.blocks) {
      if (!rows) {
        article.append(element.cloneNode(true));
        continue;
      }
      const table = element.cloneNode(false) as HTMLElement;
      const columns = element.querySelector(':scope > colgroup');
      if (columns) table.append(columns.cloneNode(true));
      table.append(...rows.map((row) => row.cloneNode(true)));
      article.append(table);
    }
    clip.append(article);
    section.append(clip);
  }
  return { section, clip };
}

/** Word 는 구역에 머리말·꼬리말이 따로 없으면 앞 구역 것을 이어 쓴다. */
function inheritHeaders(sections: HTMLElement[]): void {
  for (const [i, section] of sections.entries()) {
    if (i === 0) continue;
    const from = sections[i - 1];
    const header = from.querySelector(':scope > header');
    const footer = from.querySelector(':scope > footer');
    if (header && !section.querySelector(':scope > header')) section.prepend(header.cloneNode(true));
    if (footer && !section.querySelector(':scope > footer')) section.append(footer.cloneNode(true));
  }
}

interface Style {
  id?: string;
  cssName?: string;
  paragraphProps?: { outlineLevel?: number };
}

/** 변경 내용 추적으로 지운 글을 뺀 사본 */
function withoutGone(element: HTMLElement): HTMLElement {
  if (!element.querySelector('del')) return element;
  const copy = element.cloneNode(true) as HTMLElement;
  for (const gone of copy.querySelectorAll('del')) gone.remove();
  return copy;
}

/** 개요 수준이 정해진 스타일을 쓴 문단을 목차로 삼는다. */
function outlineOf(pages: readonly Page[], styles: readonly Style[]): Heading[] {
  const levels = new Map(
    styles
      .filter(({ cssName, paragraphProps }) => cssName && (paragraphProps?.outlineLevel ?? 9) < 9)
      .map(({ cssName, paragraphProps }) => [cssName!, paragraphProps!.outlineLevel!]),
  );
  const seen = new Set<HTMLElement>();
  const headings: Heading[] = [];
  pages.forEach(({ blocks }, page) => {
    for (const { element } of blocks) {
      const name = [...element.classList].find((c) => levels.has(c));
      const title = withoutGone(element).textContent!.replace(/\s+/g, ' ').trim();
      if (!name || !title || seen.has(element)) continue;
      seen.add(element);
      headings.push({ title, level: levels.get(name)!, page });
    }
  });
  const top = Math.min(...headings.map((h) => h.level));
  return headings.map((h) => ({ ...h, level: h.level - top }));
}

export async function openDocx(data: ArrayBuffer, { changes = false, askLarge }: Pick<OpenOptions, 'changes' | 'askLarge'> = {}): Promise<Engine> {
  await checkDocx(data, askLarge);
  // 크기를 재려면 화면에 붙어 있어야 하므로 보이지 않는 자리에 전체를 한 번 그린다.
  const styles = document.createElement('div');
  document.body.append(styles);
  const stage = createStage();
  const single = createStage();
  const close = () => {
    stage.remove();
    single.remove();
    styles.remove();
  };

  try {
    // 문서에 든 HTML 조각(altChunk)은 외부 내용을 불러올 수 있어 그리지 않는다.
    const doc = await renderAsync(data, stage, styles, { inWrapper: false, renderAltChunks: false, renderChanges: true });
    keepOwnStyles(styles);
    disarmLinks(stage);
    const tracked = stage.querySelector('ins, del') !== null;
    if (!changes) {
      for (const gone of stage.querySelectorAll('del')) gone.remove();
      for (const added of stage.querySelectorAll('ins')) added.replaceWith(...added.childNodes);
    }
    await document.fonts.ready;
    const counters = new Counters();
    const sections = [...stage.querySelectorAll<HTMLElement>('section.docx')];
    inheritHeaders(sections);
    const pages = sections.flatMap((section) => paginate(section, counters));
    stage.style.display = 'none';

    return {
      pages,
      complete: true,
      limits: [
        { text: '페이지 나눔이 Word와 다를 수 있습니다' },
        ...(tracked ? [{ text: changes ? '변경 내용 추적: 넣은 글은 밑줄, 지운 글은 취소선' : '수정내역은 모두 적용한 모습입니다. [수정]을 누르면 하나씩 보고 고를 수 있습니다' }] : []),
      ],
      async render(index, host, scale) {
        const { section } = build(pages[index]);
        section.style.transform = `scale(${scale})`;
        section.style.transformOrigin = '0 0';
        host.replaceChildren(section);
        return () => host.replaceChildren();
      },
      text: stagedText((index) => {
        const { section, clip } = build(pages[index]);
        single.replaceChildren(section);
        return new DomText(section, clip);
      }),
      outline: async () => outlineOf(pages, doc.stylesPart?.styles ?? []),
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}
