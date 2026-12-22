/** PDF 한 쪽에서 꺼낸 것. 왼쪽 위에서부터 잰 pt 이다. */
export interface Leaf {
  width: number;
  height: number;
  words: Word[];
  rules: Rule[];
  fills: Fill[];
  images: Image[];
  /** 굽은 선이나 비스듬한 선처럼 표가 아닌 그림이 있는 자리 */
  art: Box[];
  /** 쪽의 한 부분을 그림으로 떠낸다. */
  shoot(box: Box): Promise<{ data: Uint8Array; type: string }>;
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

export type Fill = Box & { color: string };
export type Image = Box & { data: Uint8Array; type: string };
