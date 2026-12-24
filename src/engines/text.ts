/** 페이지 왼쪽 위를 기준으로 한 자리(확대율 100%일 때의 px) */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 한 줄 안에서 이어지는 글 조각 */
export interface Piece extends Box {
  text: string;
  /** 글자마다의 왼쪽 자리. 마지막은 조각의 오른쪽 끝이라 글자 수보다 하나 많다. */
  edges: ArrayLike<number>;
  /** 글이 흐르는 쪽. 오른쪽에서 시계 방향으로 90도씩 몇 번 돌았는가. 돌았으면 edges 는 글이 흐르는 쪽으로 잰 것이다. */
  turns?: number;
  /** 새 문단이 여기서 시작하는가 */
  starts?: boolean;
}

/** 조각을 이어 붙인 페이지 글. 문단 사이에는 줄바꿈을 넣는다. */
export class PieceText {
  readonly text: string;
  private pieces: readonly Piece[];
  private offsets: number[] = [];

  constructor(pieces: readonly Piece[]) {
    this.pieces = pieces;
    let text = '';
    for (const piece of pieces) {
      if (piece.starts && text) text += '\n';
      this.offsets.push(text.length);
      text += piece.text;
    }
    this.text = text;
  }

  boxes(from: number, to: number): Box[] {
    const boxes: Box[] = [];
    // 방향이 다른 글은 잇지 않는다.
    let row: Box[] = [];
    let way = 0;
    const close = () => {
      boxes.push(...joinBoxes(row, way));
      row = [];
    };
    this.pieces.forEach(({ text, edges, x, y, w, h, turns = 0 }, i) => {
      const start = Math.max(0, from - this.offsets[i]);
      const end = Math.min(text.length, to - this.offsets[i]);
      if (start >= end) return;
      if (turns !== way) close();
      way = turns;
      const [a, long] = [edges[start], edges[end] - edges[start]];
      if (turns === 1) row.push({ x, y: y + a, w, h: long });
      else if (turns === 2) row.push({ x: x + w - a - long, y, w: long, h });
      else if (turns === 3) row.push({ x, y: y + h - a - long, w, h: long });
      else row.push({ x: x + a, y, w: long, h });
    });
    close();
    return boxes;
  }
}

/** 같은 줄에서 맞닿은 자리를 하나로 잇는다. turns 는 글이 흐르는 쪽이다. */
export function joinBoxes(boxes: readonly Box[], turns = 0): Box[] {
  const joined: Box[] = [];
  const upright = turns % 2 === 1;
  for (const box of boxes) {
    const last = joined.at(-1);
    const gap = last && [box.x - last.x - last.w, box.y - last.y - last.h, last.x - box.x - box.w, last.y - box.y - box.h][turns];
    if (last && Math.abs(upright ? last.x - box.x : last.y - box.y) < 2 && Math.abs(gap!) < (upright ? box.w : box.h) / 2) {
      const [right, bottom] = [Math.max(last.x + last.w, box.x + box.w), Math.max(last.y + last.h, box.y + box.h)];
      [last.x, last.y] = [Math.min(last.x, box.x), Math.min(last.y, box.y)];
      [last.w, last.h] = [right - last.x, bottom - last.y];
    } else {
      joined.push({ ...box });
    }
  }
  return joined;
}
