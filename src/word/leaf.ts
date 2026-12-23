/** PDF 한 페이지에서 꺼낸 것. 왼쪽 위에서부터 잰 pt 이다. */
export interface Leaf {
  width: number;
  height: number;
  words: Word[];
  rules: Rule[];
  fills: Fill[];
  images: Image[];
  /** 굽은 선이나 비스듬한 선처럼 표가 아닌 그림이 있는 자리 */
  art: Box[];
  /** 페이지의 한 부분을 그림으로 떠낸다. */
  shoot(box: Box): Promise<{ data: Uint8Array; type: string }>;
  /** 누르면 열리는 주소. 문서 안의 다른 페이지로 가는 것은 url 이 비었다. */
  links?: (Box & { url: string })[];
  /** 무슨 글자인지 적혀 있지 않은 글자의 수 */
  unread?: number;
  /** 스캔에서 방금 글을 읽었으면, 글 말고는 빈 종이인지와 읽지 못한 자리의 그림 */
  scan?: { bare: boolean; missed: Image[] };
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Word {
  text: string;
  x: number;
  /** 글자가 놓이는 줄의 높이 */
  y: number;
  w: number;
  size: number;
  font: string;
  bold: boolean;
  italic: boolean;
  color: string;
  /** 글자 뒤에 칠한 색 */
  back?: string;
  /** 비스듬하거나 세로로 놓여, 자리만 맞춰 바로 세운 글 */
  turned?: boolean;
  /** 화면에 보이지 않게 넣은 글. 스캔에서 읽어 둔 글자가 이렇게 들어 있다. */
  hidden?: boolean;
  link?: string;
  /** 이름이 없는 글꼴이면 문서 안에서 그 글꼴을 가리키는 표시와 먹의 진하기. 굵은 글꼴을 가려내는 데 쓴다. */
  nameless?: { key: string; ink: number };
}

/** 가로나 세로로 곧은 선. 가로면 y1 과 y2 가 같다. */
export interface Rule {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
  color: string;
}

/** vague 는 그러데이션이나 무늬라 색을 어림한 것 */
export type Fill = Box & { color: string; vague?: boolean };
export type Image = Box & { data: Uint8Array; type: string };

export const both = (a: Box, b: Box): Box => {
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};
