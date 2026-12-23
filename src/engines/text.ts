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
    this.pieces.forEach(({ text, edges, x, y, h }, i) => {
      const start = Math.max(0, from - this.offsets[i]);
      const end = Math.min(text.length, to - this.offsets[i]);
      if (start < end) boxes.push({ x: x + edges[start], y, w: edges[end] - edges[start], h });
    });
    return joinBoxes(boxes);
  }
}

/** 같은 줄에서 맞닿은 자리를 하나로 잇는다. */
export function joinBoxes(boxes: readonly Box[]): Box[] {
  const joined: Box[] = [];
  for (const box of boxes) {
    const last = joined.at(-1);
    if (last && Math.abs(last.y - box.y) < 2 && Math.abs(last.x + last.w - box.x) < box.h / 2) {
      last.w = box.x + box.w - last.x;
      last.h = Math.max(last.h, box.h);
    } else {
      joined.push({ ...box });
    }
  }
  return joined;
}
