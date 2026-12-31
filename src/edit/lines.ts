import type { PptxElement, ShapeStyle } from 'ooxml-core/pptx';

/** 슬라이드에서 선을 다루는 셈. 부품은 선도 네모처럼 여덟 점이 달린 상자로 다루므로, N-Vkit 는 두 끝으로 다룬다. */
export interface Point {
  x: number;
  y: number;
}

type Box = Pick<PptxElement, 'x' | 'y' | 'width' | 'height' | 'rotation' | 'flipHorizontal' | 'flipVertical'>;
export type Line = PptxElement & { shapeType?: string; shapeStyle?: ShapeStyle };
export type End = 'start' | 'end';

/** 다른 도형과 이어지는 선(connector)과, 도형으로 적힌 곧은 선 */
export const isLine = (element: PptxElement): element is Line =>
  element.type === 'connector' || ('shapeType' in element && /^(?:line|straightConnector1)$/.test(element.shapeType ?? ''));

const isStraight = ({ shapeType }: Line): boolean => !/^(?:bent|curved)/.test(shapeType ?? '');

const turned = ({ x, y }: Point, degrees: number): Point => {
  const [cos, sin] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  return { x: x * cos - y * sin, y: x * sin + y * cos };
};

export function endsOf({ x, y, width, height, rotation = 0, flipHorizontal, flipVertical }: Box): Record<End, Point> {
  const middle = { x: x + width / 2, y: y + height / 2 };
  const half = turned({ x: (flipHorizontal ? -width : width) / 2, y: (flipVertical ? -height : height) / 2 }, rotation);
  return { start: { x: middle.x - half.x, y: middle.y - half.y }, end: { x: middle.x + half.x, y: middle.y + half.y } };
}

/** 두 끝이 그 자리에 오는 상자. 꺾은선은 꺾이는 방향이 바뀌지 않게 돌린 각도를 지킨다. */
export function between(start: Point, end: Point, rotation = 0): Required<Box> {
  const across = turned({ x: end.x - start.x, y: end.y - start.y }, -rotation);
  const [width, height] = [Math.abs(across.x), Math.abs(across.y)].map((each) => (each < 0.01 ? 0 : each));
  return { x: (start.x + end.x - width) / 2, y: (start.y + end.y - height) / 2, width, height, rotation, flipHorizontal: across.x < 0 && width > 0, flipVertical: across.y < 0 && height > 0 };
}

/** 한쪽 끝을 옮긴 선 */
export function moved(line: Line, end: End, to: Point): Required<Box> {
  const ends = { ...endsOf(line), [end]: to };
  return between(ends.start, ends.end, isStraight(line) ? 0 : line.rotation);
}

/** Shift 를 누르고 있으면 가로, 세로, 45도로 맞춘다. */
export function steady(from: Point, to: Point): Point {
  const step = Math.PI / 4;
  const angle = Math.round(Math.atan2(to.y - from.y, to.x - from.x) / step) * step;
  const [x, y] = [Math.cos(angle), Math.sin(angle)].map((each) => (Math.abs(each) < 1e-9 ? 0 : each));
  const length = (to.x - from.x) * x + (to.y - from.y) * y;
  return { x: from.x + x * length, y: from.y + y * length };
}

/** 끌어서 그린 상자. Shift 를 누르고 있으면 가로와 세로를 같게 한다. */
export function dragged(from: Point, to: Point, square: boolean): Pick<PptxElement, 'x' | 'y' | 'width' | 'height'> {
  let [width, height] = [Math.abs(to.x - from.x), Math.abs(to.y - from.y)];
  if (square) width = height = Math.max(width, height);
  return { x: to.x < from.x ? from.x - width : from.x, y: to.y < from.y ? from.y - height : from.y, width, height };
}

/** 도형으로 적힌 선은 상자 전체가 눌린다. 선을 따라 난 띠만 눌리게 자를 모양을 돌려준다. 뒤집은 선도 부품이 상자째 뒤집으므로 같은 대각선이다. */
export function strip({ width, height, shapeStyle }: Line): string {
  const length = Math.hypot(width, height);
  const [x, y] = length ? [width / length, height / length] : [1, 0];
  // 화살표 머리는 선 굵기의 다섯 배까지 넓다.
  const reach = Math.max(9, (shapeStyle?.strokeWidth ?? 1) * 3);
  const corner = (at: Point, along: number, aside: number) => `${(at.x + (x * along - y * aside) * reach).toFixed(1)}px ${(at.y + (y * along + x * aside) * reach).toFixed(1)}px`;
  const [start, end] = [{ x: 0, y: 0 }, { x: width, y: height }];
  return `polygon(${[corner(start, -1, -1), corner(end, 1, -1), corner(end, 1, 1), corner(start, -1, 1)].join(', ')})`;
}
