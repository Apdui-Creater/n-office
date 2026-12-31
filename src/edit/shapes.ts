import { createConnectorElement, createShapeElement, evaluatePresetShape, type PptxElement, type ShapePptxElement } from 'ooxml-core/pptx';
import { between, dragged, steady, type Point } from './lines.ts';

/** 넣을 수 있는 도형. 선은 `선/꺾임/화살표` 로 적는다. */
export type Shape = [name: string, kind: string];

export const SHAPES: [group: string, shapes: Shape[]][] = [
  ['선', [['선', 'straight'], ['화살표', 'straight>'], ['양쪽 화살표', '<straight>'], ['꺾은선', 'bent'], ['꺾은 화살표', 'bent>'], ['굽은선', 'curved'], ['굽은 화살표', 'curved>']]],
  ['네모', [['네모', 'rect'], ['둥근 네모', 'roundRect'], ['한쪽 모서리를 자른 네모', 'snip1Rect'], ['위쪽 모서리를 자른 네모', 'snip2SameRect'], ['위쪽 모서리가 둥근 네모', 'round2SameRect'], ['액자', 'frame']]],
  ['기본 도형', [
    ['동그라미', 'ellipse'], ['세모', 'triangle'], ['직각 세모', 'rtTriangle'], ['마름모', 'diamond'], ['평행사변형', 'parallelogram'], ['사다리꼴', 'trapezoid'], ['오각형', 'pentagon'], ['육각형', 'hexagon'], ['팔각형', 'octagon'],
    ['십자', 'plus'], ['도넛', 'donut'], ['막힌 원호', 'blockArc'], ['부채꼴', 'pie'], ['원통', 'can'], ['정육면체', 'cube'], ['구름', 'cloud'], ['하트', 'heart'], ['번개', 'lightningBolt'], ['해', 'sun'], ['초승달', 'moon'],
    ['왼쪽 중괄호', 'leftBrace'], ['오른쪽 중괄호', 'rightBrace'], ['왼쪽 대괄호', 'leftBracket'], ['오른쪽 대괄호', 'rightBracket'],
  ]],
  ['블록 화살표', [
    ['오른쪽 화살표', 'rightArrow'], ['왼쪽 화살표', 'leftArrow'], ['위쪽 화살표', 'upArrow'], ['아래쪽 화살표', 'downArrow'], ['왼쪽·오른쪽 화살표', 'leftRightArrow'], ['위쪽·아래쪽 화살표', 'upDownArrow'],
    ['굽은 블록 화살표', 'bentArrow'], ['되돌아가는 화살표', 'uturnArrow'], ['오각형 화살표', 'homePlate'], ['갈매기 화살표', 'chevron'],
  ]],
  ['순서도', [['처리', 'flowChartProcess'], ['판단', 'flowChartDecision'], ['시작과 끝', 'flowChartTerminator'], ['자료', 'flowChartInputOutput'], ['문서', 'flowChartDocument'], ['미리 정한 처리', 'flowChartPredefinedProcess'], ['저장된 자료', 'flowChartMagneticDisk'], ['연결', 'flowChartConnector']]],
  ['별과 설명선', [['네 꼭지 별', 'star4'], ['별', 'star5'], ['여섯 꼭지 별', 'star6'], ['폭발', 'irregularSeal1'], ['리본', 'ribbon2'], ['물결', 'wave'], ['네모 설명선', 'wedgeRectCallout'], ['둥근 네모 설명선', 'wedgeRoundRectCallout'], ['타원 설명선', 'wedgeEllipseCallout'], ['구름 설명선', 'cloudCallout']]],
];

const lineOf = (kind: string) => {
  const found = /^(<?)(straight|bent|curved)(>?)$/.exec(kind);
  return found && { type: found[2] as 'straight' | 'bent' | 'curved', startArrow: found[1] ? ('triangle' as const) : undefined, endArrow: found[3] ? ('triangle' as const) : undefined };
};

export const drawsLine = (kind: string): boolean => !!lineOf(kind);

/** 도구 줄의 그림. 넣을 도형과 같은 셈으로 그린다. */
export function iconOf(kind: string): SVGSVGElement {
  const [width, height] = [22, 16];
  const line = lineOf(kind);
  const bend = { straight: 'M1 15 21 1', bent: 'M1 15H11V1H21', curved: 'M1 15C11 15 11 1 21 1' };
  // 화살표 머리는 선이 끝나는 방향을 따른다.
  const heads = (type: keyof typeof bend) => (type === 'straight' ? [' M15.5 1.6 21 1 18.7 6', ' M6.5 14.4 1 15 3.3 10'] : [' M17 -2.5 21 1 17 4.5', ' M5 11.5 1 15 5 18.5']);
  const paths = line
    ? [bend[line.type] + (line.endArrow ? heads(line.type)[0] : '') + (line.startArrow ? heads(line.type)[1] : '')]
    : evaluatePresetShape(kind, width, height)?.paths.filter(({ stroke }) => stroke !== false).map(({ d }) => d) ?? [];
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('viewBox', `-2 -3 ${width + 4} ${height + 6}`);
  icon.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    icon.append(path);
  }
  return icon;
}

/** 끌지 않고 한 번 누르거나 키보드로 고르면 이 크기로 넣는다. */
const SIZE = { width: 200, height: 150 };

/** 두 점 사이에 그린 도형 */
export function shapeBetween(kind: string, from: Point, to: Point, even = false): PptxElement {
  const line = lineOf(kind);
  if (!line) {
    const made = createShapeElement(kind, dragged(from, to, even)) as ShapePptxElement;
    // 괄호는 선만 있는 도형이다. 칠한 도형에는 PowerPoint 처럼 흰 글씨를 한가운데에 쓴다.
    const open = /Brace|Bracket/.test(kind);
    if (open) made.shapeStyle = { fillMode: 'none', fillColor: 'transparent', strokeColor: '#404040', strokeWidth: 2 };
    made.textStyle = { color: open ? '#000000' : '#ffffff', align: 'center', vAlign: 'middle' };
    return made;
  }
  const { rotation: _, ...box } = between(from, even ? steady(from, to) : to);
  return createConnectorElement({ ...line, ...box, stroke: { color: '#404040', width: 2 } });
}

/** 정해진 크기로 그 점을 한가운데에 두어 넣는다. */
export function shapeAt(kind: string, { x, y }: Point): PptxElement {
  const [w, h] = [SIZE.width / 2, drawsLine(kind) && !/bent|curved/.test(kind) ? 0 : SIZE.height / 2];
  return shapeBetween(kind, { x: x - w, y: y - h }, { x: x + w, y: y + h });
}
