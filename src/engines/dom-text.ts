import { joinBoxes, type Box } from './text.ts';
import type { PageText } from './types.ts';

interface Part {
  node: Text;
  /** 노드 안에서 보이는 범위 */
  from: number;
  to: number;
  /** 페이지 글에서 시작하는 자리 */
  offset: number;
}

const BLOCK = 'p, li, td, th, div, text';
/** 화면의 글이 아닌 것과, 변경 내용 추적으로 지운 글 */
const UNREAD = 'style, script, title, desc, del';

/**
 * 글을 재려고 그린 페이지는 마지막 하나만 둔다. 큰 문서의 모든 페이지를 붙잡아 두지 않으려는 것이다.
 * 다른 페이지의 자리를 물으면 draw 로 그 페이지를 다시 그려 잰다.
 */
export function stagedText(draw: (page: number) => DomText): (page: number) => Promise<PageText> {
  let last: { page: number; drawn: DomText } | undefined;
  const at = (page: number): DomText => {
    if (last?.page !== page) {
      last = undefined;
      last = { page, drawn: draw(page) };
    }
    return last.drawn;
  };
  return async (page) => ({ text: at(page).text, boxes: (from, to) => at(page).boxes(from, to) });
}

/** HTML 로 그린 페이지의 글. 화면에 붙어 있는 동안에만 자리를 잴 수 있다. */
export class DomText {
  readonly text: string;
  private parts: Part[] = [];
  private root: HTMLElement;

  /** clip 을 주면 그 안에 보이는 글만 모은다. 두 페이지에 걸친 문단이 두 번 나오지 않게 한다. */
  constructor(root: HTMLElement, clip?: HTMLElement) {
    this.root = root;
    const bounds = clip?.getBoundingClientRect();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let text = '';
    let block: Element | null = null;
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const parent = node.parentElement!;
      if (!node.data || parent.closest(UNREAD)) continue;
      const [from, to] = bounds && clip!.contains(node) ? visiblePart(node, bounds) : [0, node.length];
      if (from >= to) continue;
      const own = parent.closest(BLOCK);
      if (own !== block && text) text += '\n';
      block = own;
      this.parts.push({ node, from, to, offset: text.length });
      text += node.data.slice(from, to);
    }
    this.text = text;
  }

  boxes(from: number, to: number): Box[] {
    const origin = this.root.getBoundingClientRect();
    const boxes: Box[] = [];
    for (const part of this.parts) {
      const start = part.from + Math.max(0, from - part.offset);
      const end = Math.min(part.to, part.from + to - part.offset);
      if (start >= end) continue;
      for (const { x, y, width, height } of rectsOf(part.node, start, end)) {
        if (width > 0) boxes.push({ x: x - origin.x, y: y - origin.y, w: width, h: height });
      }
    }
    return joinBoxes(boxes);
  }
}

const range = document.createRange();

function rectsOf(node: Text, from: number, to: number): DOMRectList {
  range.setStart(node, from);
  range.setEnd(node, to);
  return range.getClientRects();
}

/** 글은 위에서 아래로 흐르므로, 보이는 첫 글자와 마지막 글자를 반씩 좁혀 찾는다. */
function visiblePart(node: Text, { top, bottom }: DOMRect): [number, number] {
  const all = rectsOf(node, 0, node.length);
  if (!all.length) return [0, 0];
  if (all[0].top >= top - 1 && all[all.length - 1].bottom <= bottom + 1) return [0, node.length];
  const first = (passed: (middle: number) => boolean): number => {
    let low = 0;
    let high = node.length;
    while (low < high) {
      const at = (low + high) >> 1;
      const rect = rectsOf(node, at, at + 1)[0];
      // 줄 끝 공백처럼 자리가 없는 글자는 뒤 글자와 같이 다룬다.
      if (rect && passed((rect.top + rect.bottom) / 2)) high = at;
      else low = at + 1;
    }
    return low;
  };
  return [first((middle) => middle > top), first((middle) => middle > bottom)];
}

/** 자리를 재려고 페이지를 잠시 붙여 두는, 보이지 않는 곳 */
export function createStage(): HTMLElement {
  const stage = document.createElement('div');
  stage.className = 'stage';
  stage.setAttribute('aria-hidden', 'true');
  document.body.append(stage);
  return stage;
}
