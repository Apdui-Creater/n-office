/** 한글이나 PDF 에서 꺼내 Word 로 적을 문서. 길이는 모두 pt 이다. */
export interface Writing {
  /** 첫 번째가 바탕 모양이다. */
  styles: Style[];
  lists: Level[][];
  sections: Section[];
  /** 옮기지 못했거나 달라질 수 있는 것 */
  notes: string[];
}

export interface Style {
  name: string;
  para: ParaLook;
  look: Look;
}

export interface Level {
  /** Word 의 번호 형식 이름. bullet 이면 text 가 글머리표다. */
  format: string;
  /** %1 처럼 단계의 번호가 들어갈 자리를 적은 글 */
  text: string;
  start: number;
}

export interface Section {
  width: number;
  height: number;
  margin: Sides & { header: number; footer: number; gutter: number };
  columns: { count: number; gap: number; line: boolean };
  /** 앞 구역과 같은 페이지에서 이어진다. */
  joined: boolean;
  /** 페이지 번호를 새로 시작할 때의 번호 */
  startPage?: number;
  /** even 이 있으면 홀짝 페이지가 다르고, first 가 있으면 첫 페이지가 다르다. */
  header: Running;
  footer: Running;
  border?: Borders;
  blocks: Block[];
}

export interface Running {
  main: Block[];
  even?: Block[];
  first?: Block[];
}

export type Block = Para | Table;

export interface Para {
  kind: 'para';
  /** 모양 목록에서의 차례 */
  style: number;
  para: ParaLook;
  /** 글이 없는 문단의 글자 모양. 빈 줄의 높이를 정한다. */
  look: Look;
  inside: Inline[];
}

export interface ParaLook {
  align?: 'left' | 'right' | 'center' | 'both' | 'distribute';
  left?: number;
  right?: number;
  /** 첫 줄 들여쓰기. 음수면 내어쓰기 */
  first?: number;
  before?: number;
  after?: number;
  /** 글자 크기에 견준 줄 간격(배) 또는 정해진 높이 */
  line?: { times: number } | { exact: number } | { least: number };
  keepNext?: boolean;
  keepLines?: boolean;
  widow?: boolean;
  /** 낱말 가운데에서 줄을 바꿀 수 있다. */
  breakWords?: boolean;
  /** 0부터 */
  outline?: number;
  list?: { id: number; level: number };
  tabs?: { at: number; align: 'left' | 'right' | 'center' | 'decimal'; leader: boolean }[];
  borders?: Borders;
  fill?: string;
  newPage?: boolean;
}

/** 글꼴과 글자 모양. 색은 RRGGBB */
export interface Look {
  hangul?: string;
  latin?: string;
  size?: number;
  bold?: boolean;
  italic?: boolean;
  /** Word 의 밑줄 이름 */
  underline?: string;
  strike?: boolean;
  color?: string;
  fill?: string;
  raise?: 'superscript' | 'subscript';
  /** 위로 올린 높이 */
  lift?: number;
  /** 글자 폭(%) */
  stretch?: number;
  spacing?: number;
  /** 누르면 열리는 주소 */
  link?: string;
}

export type Inline =
  /** 글 안의 \t 는 탭, \n 은 줄바꿈 */
  | { kind: 'text'; text: string; look: Look }
  | { kind: 'break'; of: 'page' | 'column' }
  | { kind: 'page'; of: 'number' | 'total'; look: Look }
  | { kind: 'note'; end: boolean; blocks: Block[]; look: Look }
  /** 각주 글 맨 앞의 번호 */
  | { kind: 'noteNumber'; end: boolean; look: Look }
  | { kind: 'math'; xml: string }
  | { kind: 'bookmark'; name: string }
  | { kind: 'link'; url: string; inside: Inline[] }
  | { kind: 'drawing'; place?: Place; drawing: Drawing };

/** 글자처럼 다루지 않는 그림의 자리 */
export interface Place {
  x: Offset & { from: 'page' | 'margin' | 'column' };
  y: Offset & { from: 'page' | 'margin' | 'paragraph' };
  wrap: 'square' | 'topAndBottom' | 'behind' | 'front';
}
type Offset = { at: number } | { align: string };

export type Drawing = { width: number; height: number; turn?: number; flipX?: boolean; flipY?: boolean } & (
  | { kind: 'picture'; data: Uint8Array; type: string; crop?: Sides }
  | Shape
  | { kind: 'group'; items: { x: number; y: number; drawing: Drawing }[] }
);

export interface Shape {
  kind: 'shape';
  form: 'rect' | 'roundRect' | 'ellipse' | 'line' | { points: [number, number][]; closed: boolean };
  line?: Line;
  fill?: string;
  blocks?: Block[];
  inset?: Sides;
  /** 글의 세로 자리 */
  valign?: Valign;
}

export interface Table {
  kind: 'table';
  align?: 'center' | 'right';
  columns: number[];
  rows: Row[];
  margin: Sides;
  /** 행이 페이지를 넘어 나뉘지 않는다. */
  whole?: boolean;
}

export interface Row {
  height: number;
  header?: boolean;
  cells: Cell[];
}

export interface Cell {
  span: number;
  /** 세로로 합친 칸. more 는 위 칸에 이어진 자리 */
  merge?: 'start' | 'more';
  borders: Borders;
  fill?: string;
  margin?: Sides;
  valign?: Valign;
  blocks: Block[];
}

type Valign = 'top' | 'center' | 'bottom';

export interface Sides {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface Line {
  /** Word 의 선 이름 */
  style: string;
  width: number;
  color: string;
}

export type Borders = Partial<Record<keyof Sides | 'down' | 'up', Line>>;
