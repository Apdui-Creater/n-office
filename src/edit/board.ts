import type { PptxElement, ShapeStyle } from 'ooxml-core/pptx';
import { collectConnectorSiteCandidates, findConnectorSiteNear, type ConnectorSiteCandidate } from 'ooxml-ui/pptx';
import type { PptxViewerInstance } from 'pptx-vanilla-viewer';
import { element } from '../dom.ts';
import { endsOf, isLine, moved, steady, strip, type End, type Line, type Point } from './lines.ts';
import { drawsLine, shapeAt, shapeBetween } from './shapes.ts';

/** 선을 하나 고르면 부품의 상자와 여덟 점은 감춘다. 모양을 바꾸는 노란 점은 그대로 둔다. */
export const BOARD_LOOK = `
  .pptxv:focus-visible { outline: none !important; }
  .pptxv-connector-endpoints { display: none !important; }
  .pptxv.nv-line .pptxv-sel-box { visibility: hidden; transition: none !important; }
  .pptxv.nv-line .pptxv-sel-box .pptxv-adjust-handle { visibility: visible; }
  .nv-board { position: absolute; inset: 0; z-index: 59; pointer-events: none; }
  .nv-board.drawing { pointer-events: auto; cursor: crosshair; touch-action: none; }
  .nv-board svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
  .nv-board path { fill: none; stroke: #00836d; stroke-width: 1.5; stroke-dasharray: 5 4; vector-effect: non-scaling-stroke; }
  .nv-end { position: absolute; width: 13px; height: 13px; margin: -6.5px 0 0 -6.5px; box-sizing: border-box; border: 2px solid #00836d; border-radius: 50%; background: #fff; cursor: crosshair; pointer-events: auto; touch-action: none; }
  .nv-end::before { content: ''; position: absolute; inset: -7px; border-radius: 50%; }
  .nv-end.tied { background: #00836d; box-shadow: inset 0 0 0 1.5px #fff; }
  .nv-site { position: absolute; width: 8px; height: 8px; margin: -4px 0 0 -4px; border-radius: 50%; background: #0099cc; opacity: .75; }
  .nv-site.near { width: 14px; height: 14px; margin: -7px 0 0 -7px; background: #00836d; opacity: 1; }
  .nv-tip { position: absolute; left: 50%; top: 10px; transform: translateX(-50%); padding: 6px 14px; border-radius: 99px; background: #1f2b28e6; color: #fff; font: 13px Pretendard, 'Malgun Gothic', sans-serif; white-space: nowrap; }
`;

/** 이만큼 가까우면 도형의 이음 자리에 붙인다(화면의 px). */
const NEAR = 14;

/** 슬라이드 위에 덧대는 판. 고른 선의 두 끝을 옮기고, 고른 도형을 끌어서 그린다. */
export class Board {
  private root: ShadowRoot;
  private viewer: PptxViewerInstance;
  private size: () => { width: number; height: number };
  private layer = element('div', { className: 'nv-board' });
  private look = document.createElement('style');
  /** 누르고 있는 동안에는 선이 움직이므로 두 끝을 감춘다. */
  private held = false;
  /** 끝을 옮기거나 그리던 일을 그만두는 함수 */
  private stop: (() => void) | undefined;

  constructor(root: ShadowRoot, viewer: PptxViewerInstance, size: () => { width: number; height: number }) {
    this.root = root;
    this.viewer = viewer;
    this.size = size;
    root.append(this.look);
    root.addEventListener('pointerdown', this.press, { capture: true });
    for (const kind of ['pointerup', 'pointercancel']) window.addEventListener(kind, this.release);
  }

  close(): void {
    this.stop?.();
    for (const kind of ['pointerup', 'pointercancel']) window.removeEventListener(kind, this.release);
  }

  private press = (event: Event): void => {
    if (this.stop || event.composedPath().includes(this.layer)) return;
    this.held = true;
  };

  private release = (): void => {
    if (!this.held) return;
    this.held = false;
    setTimeout(() => this.refresh()); // 부품이 옮긴 자리를 적은 뒤에
  };

  /** 부품은 다시 그릴 때 이 자리를 새로 만들기도 한다. 떼어진 판으로 재면 자리가 틀린다. */
  private get place(): HTMLElement | null {
    return this.root.querySelector('.pptxv-stage-wrap');
  }

  private get scale(): number {
    return (this.place?.getBoundingClientRect().width ?? 0) / this.size().width || 1;
  }

  private at({ clientX, clientY }: MouseEvent): Point {
    const { left = 0, top = 0 } = this.place?.getBoundingClientRect() ?? {};
    return { x: (clientX - left) / this.scale, y: (clientY - top) / this.scale };
  }

  /** 부품이 화면을 다시 그리면 판도 사라지므로 볼 때마다 다시 붙인다. */
  private attach(): boolean {
    const { place } = this;
    if (place && this.layer.parentElement !== place) place.append(this.layer);
    return !!place;
  }

  /** 지금 고른 것이 선 하나일 때 그 선. 묶음 안의 선은 자리를 셈하는 틀이 달라 부품에 맡긴다. */
  private get chosen(): Line | undefined {
    const ids = this.viewer.getSelectedElementIds();
    const found = ids.length === 1 ? this.viewer.getElements().find(({ id }) => id === ids[0]) : undefined;
    return found && isLine(found) ? found : undefined;
  }

  refresh(): void {
    const drawn = this.viewer.getElements().filter((each): each is Line => isLine(each) && each.type !== 'connector');
    const look = drawn.map((line) => {
      const at = `.pptxv-stage [data-element-id="${CSS.escape(line.id)}"]`;
      return `${at} { clip-path: ${strip(line)}; box-shadow: none !important; } ${at}::before { content: ''; position: absolute; inset: -9px; }`;
    }).join('\n');
    if (this.look.textContent !== look) this.look.textContent = look;
    const { chosen } = this;
    this.root.querySelector('.pptxv')?.classList.toggle('nv-line', !!chosen);
    if (!this.attach() || this.stop) return;
    this.layer.replaceChildren(...(chosen && !this.held ? this.handles(chosen) : []));
  }

  private handles(line: Line): HTMLElement[] {
    const ends = endsOf(line);
    return (['start', 'end'] as const).map((end) => {
      const tied = (end === 'start' ? line.shapeStyle?.connectorStartConnection : line.shapeStyle?.connectorEndConnection)?.shapeId;
      const made = this.dot(`nv-end${tied ? ' tied' : ''}`, ends[end]);
      made.title = '끌어서 선의 끝을 옮깁니다. Shift 를 누르면 가로·세로·45도로 맞춥니다.';
      made.onpointerdown = (event) => event.button || this.pull(event, line, end);
      return made;
    });
  }

  private dot(className: string, { x, y }: Point): HTMLElement {
    const made = element('span', { className });
    const { width, height } = this.size();
    made.style.left = `${(x / width) * 100}%`;
    made.style.top = `${(y / height) * 100}%`;
    return made;
  }

  /** 끄는 동안 보여 줄 모양. 네모 상자 대신 넣을 도형의 자리를 점선으로 그린다. */
  private outline(...points: Point[]): SVGSVGElement {
    const picture = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const { width, height } = this.size();
    picture.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', `M${points.map(({ x, y }) => `${x} ${y}`).join('L')}`);
    picture.append(path);
    return picture;
  }

  /** 가까이 있는 도형의 이음 자리를 보여 주고, 붙을 자리를 돌려준다. */
  private sites(at: Point, except = ''): { near: ConnectorSiteCandidate | null; dots: HTMLElement[] } {
    const reach = NEAR / this.scale;
    const others = this.viewer.getElements().filter((each) => each.id !== except && !isLine(each) && at.x > each.x - reach * 2 && at.x < each.x + each.width + reach * 2 && at.y > each.y - reach * 2 && at.y < each.y + each.height + reach * 2);
    const found = collectConnectorSiteCandidates(others);
    const near = findConnectorSiteNear(found, at.x, at.y, reach);
    return { near, dots: found.map((site) => this.dot(`nv-site${site === near ? ' near' : ''}`, site)) };
  }

  /** 누른 채 끄는 동안 `move`, 놓으면 `done`, Esc 를 누르거나 끊기면 되돌린다. */
  private follow(pointer: number, move: (event: PointerEvent) => void, done: (event: PointerEvent) => void): void {
    const quit = new AbortController();
    const { signal } = quit;
    this.stop?.();
    this.stop = () => {
      quit.abort();
      this.stop = undefined;
      this.layer.className = 'nv-board';
      this.refresh();
    };
    // 끄는 동안 점을 다시 그려도 끊기지 않게 판이 받는다.
    const { layer } = this;
    layer.setPointerCapture(pointer);
    layer.addEventListener('pointermove', move, { signal });
    layer.addEventListener('pointerup', (event) => {
      event.stopPropagation();
      this.hush();
      this.stop?.();
      done(event);
    }, { signal });
    for (const kind of ['pointercancel', 'lostpointercapture']) layer.addEventListener(kind, () => this.stop?.(), { signal });
    this.onEscape(signal);
  }

  /** 놓은 뒤에 따라오는 click 을 부품이 받으면 고른 것을 푼다. */
  private hush(): void {
    const quit = new AbortController();
    this.root.addEventListener('click', (event) => event.stopPropagation(), { capture: true, signal: quit.signal });
    setTimeout(() => quit.abort());
  }

  private onEscape(signal: AbortSignal): void {
    window.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      this.stop?.();
    }, { capture: true, signal });
  }

  /** 선의 한쪽 끝을 옮긴다. 놓을 때 한 번만 고치므로 한 번에 되돌릴 수 있다. */
  private pull(event: PointerEvent, line: Line, end: End): void {
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget as HTMLElement;
    const other = endsOf(line)[end === 'start' ? 'end' : 'start'];
    const aim = (now: PointerEvent) => {
      const at = this.at(now);
      // 도형으로 적힌 선은 다른 도형과 이어지지 않는다.
      const { near, dots } = line.type === 'connector' ? this.sites(at, line.id) : { near: null, dots: [] };
      return { near, dots, to: near ?? (now.shiftKey ? steady(other, at) : at) };
    };
    let went = false;
    this.follow(event.pointerId, (now) => {
      went ||= Math.hypot(now.clientX - event.clientX, now.clientY - event.clientY) > 2;
      if (!went) return;
      const { dots, to, near } = aim(now);
      const { left, top } = this.dot('', to).style;
      Object.assign(handle.style, { left, top });
      handle.classList.toggle('tied', !!near);
      this.layer.replaceChildren(this.outline(other, to), ...dots, handle);
    }, (now) => {
      if (!went) return;
      const { near, to } = aim(now);
      const change: Partial<PptxElement> & { shapeStyle?: ShapeStyle } = moved(line, end, to);
      if (line.type === 'connector') change.shapeStyle = { ...line.shapeStyle, [end === 'start' ? 'connectorStartConnection' : 'connectorEndConnection']: near && { shapeId: near.shapeId, connectionSiteIndex: near.siteIndex } };
      this.viewer.updateElement(line.id, change);
    });
  }

  private add(made: PptxElement): void {
    const id = this.viewer.addElement(made); // 부품은 번호를 새로 붙인다.
    if (id) this.viewer.selectElements([id]);
    (this.root.querySelector<HTMLElement>('.pptxv'))?.focus({ preventScroll: true });
  }

  /** 슬라이드 한가운데에 넣는다. */
  put(kind: string): void {
    this.stop?.();
    const { width, height } = this.size();
    this.add(shapeAt(kind, { x: width / 2, y: height / 2 }));
  }

  /** 슬라이드에서 끌어 그리기를 기다린다. 누르기만 하면 그 자리에 정해진 크기로 넣는다. */
  draw(kind: string, name: string): void {
    this.stop?.();
    // 쓰던 글이 있으면 먼저 넣는다. 그리는 도중에 넣으면 부품이 화면을 다시 그려 끊긴다.
    const at = this.root.activeElement;
    if (at instanceof HTMLElement && at.isContentEditable) at.blur();
    this.viewer.selectElements([]);
    if (!this.attach()) return this.put(kind);
    const line = drawsLine(kind);
    const { layer } = this;
    const quit = new AbortController();
    const { signal } = quit;
    const tip = element('span', { className: 'nv-tip' }, `끌어서 ${name}${line ? `${(name.charCodeAt(name.length - 1) - 0xac00) % 28 ? '을' : '를'} 그으세요` : ' 그리기'} · Shift: ${line ? '가로·세로·45도' : '가로세로 같게'} · Esc: 그만두기`);
    this.stop = () => {
      quit.abort();
      this.stop = undefined;
      layer.className = 'nv-board';
      this.refresh();
    };
    layer.className = 'nv-board drawing';
    layer.replaceChildren(tip);
    this.onEscape(signal);
    // 다른 곳을 누르면 그만둔다. 그 누름은 그대로 전해진다.
    window.addEventListener('pointerdown', (event) => event.composedPath().includes(layer) || this.stop?.(), { capture: true, signal });
    const aim = (now: PointerEvent) => {
      const at = this.at(now);
      const { near, dots } = line ? this.sites(at) : { near: null, dots: [] };
      return { near, dots, to: near ?? at };
    };
    layer.addEventListener('pointermove', (event) => layer.replaceChildren(tip, ...aim(event).dots), { signal });
    layer.addEventListener('pointerdown', (event) => {
      if (event.button) return;
      event.preventDefault();
      event.stopPropagation();
      const from = aim(event);
      const make = (now: PointerEvent) => {
        const { near, dots, to } = aim(now);
        return { near, dots, made: shapeBetween(kind, from.to, to, now.shiftKey && !near) };
      };
      this.follow(event.pointerId, (now) => {
        const { made, dots } = make(now);
        const { start, end } = endsOf(made);
        const box = [start, { x: end.x, y: start.y }, end, { x: start.x, y: end.y }, start];
        layer.replaceChildren(this.outline(...(line ? [start, end] : box)), ...dots);
      }, (now) => {
        if (Math.hypot(now.clientX - event.clientX, now.clientY - event.clientY) < 4) return this.add(shapeAt(kind, this.at(now)));
        const { made, near } = make(now);
        const tie = (site: ConnectorSiteCandidate | null) => site && { shapeId: site.shapeId, connectionSiteIndex: site.siteIndex };
        if (made.type === 'connector') made.shapeStyle = { ...made.shapeStyle, ...(from.near && { connectorStartConnection: tie(from.near) }), ...(near && { connectorEndConnection: tie(near) }) };
        this.add(made);
      });
      layer.className = 'nv-board drawing';
    }, { signal });
  }
}
