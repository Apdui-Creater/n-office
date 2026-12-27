import { letters } from './letters.ts';
import type { Box } from './engines/text.ts';
import type { PageText } from './engines/types.ts';

/** 글자 하나하나의 자리. 마우스로 가리킨 곳이 몇 번째 글자인지 찾는다. */
export class Caret {
  readonly text: string;
  /** 글자마다의 처음과 끝 */
  private at: [from: number, to: number][] = [];
  private boxes: Box[] = [];
  /** 글이 세로로 흐르는가. 페이지를 돌리면 그렇게 된다. */
  private upright: boolean;
  /** 글이 오른쪽이나 아래로 흐르면 1, 거꾸로면 -1 */
  private way: 1 | -1;

  constructor(page: PageText) {
    const { text } = page;
    this.text = text;
    for (const [from, to] of letters(text)) {
      if (/[\r\n]/.test(text[from])) continue;
      const [box] = page.boxes(from, to);
      if (!box) continue;
      this.at.push([from, to]);
      this.boxes.push(box);
    }
    let [across, down] = [0, 0];
    for (let i = 1; i < this.boxes.length; i++) {
      if (this.at[i][0] !== this.at[i - 1][1]) continue;
      const [a, b] = [this.boxes[i - 1], this.boxes[i]];
      const [x, y] = [b.x + b.w / 2 - a.x - a.w / 2, b.y + b.h / 2 - a.y - a.h / 2];
      // 줄이 바뀌는 데는 멀리 뛴다.
      if (Math.hypot(x, y) > 3 * Math.max(a.w, a.h, b.w, b.h)) continue;
      across += x;
      down += y;
    }
    this.upright = Math.abs(down) > Math.abs(across);
    this.way = (this.upright ? down : across) < 0 ? -1 : 1;
  }

  /** 글자 위에 있는가 */
  over(x: number, y: number): boolean {
    return this.boxes.some((box) => x >= box.x - 1 && x <= box.x + box.w + 1 && y >= box.y - 1 && y <= box.y + box.h + 1);
  }

  /** 가장 가까운 글자의 앞이나 뒤. 같은 줄에 있는 글자를 먼저 본다. 글이 없으면 없다. */
  near(x: number, y: number): number | undefined {
    const best = this.closest(x, y);
    if (best < 0) return undefined;
    const box = this.boxes[best];
    const past = this.upright ? y - box.y - box.h / 2 : x - box.x - box.w / 2;
    return this.at[best][past * this.way > 0 ? 1 : 0];
  }

  /** 가장 가까운 글자가 시작하는 자리 */
  letter(x: number, y: number): number | undefined {
    return this.at[this.closest(x, y)]?.[0];
  }

  /** 펜을 댄 글줄의 한가운데. 가까이에 글이 없으면 댄 자리 그대로다. */
  row(x: number, y: number): number {
    const box = this.boxes[this.closest(x, y)];
    if (!box) return this.upright ? x : y;
    const [at, start, size] = this.upright ? [x, box.x, box.w] : [y, box.y, box.h];
    return at < start - size / 2 || at > start + size * 1.5 ? at : start + size / 2;
  }

  /** 펜이 지나간 글. 한 줄을 따라 곧게 그은 것으로 보고, 다른 단의 글은 따로 나눈다. */
  swath(row: number, area: Box): [from: number, to: number][] {
    const spans: [number, number][] = [];
    const [low, high] = this.upright ? [area.y, area.y + area.h] : [area.x, area.x + area.w];
    this.boxes.forEach((box, i) => {
      const [start, size, middle] = this.upright ? [box.x, box.w, box.y + box.h / 2] : [box.y, box.h, box.x + box.w / 2];
      if (row < start || row > start + size || middle < low || middle > high) return;
      const [from, to] = this.at[i];
      const last = spans.at(-1);
      if (last && !this.text.slice(last[1], from).trim()) last[1] = to;
      else spans.push([from, to]);
    });
    return spans;
  }

  private closest(x: number, y: number): number {
    let best = -1;
    let least = Infinity;
    this.boxes.forEach((box, i) => {
      const [dx, dy] = [Math.max(box.x - x, 0, x - box.x - box.w), Math.max(box.y - y, 0, y - box.y - box.h)];
      const far = this.upright ? dx * 8 + dy : dy * 8 + dx;
      if (far < least) [best, least] = [i, far];
    });
    return best;
  }
}
