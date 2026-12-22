import { element } from '../dom.ts';
import type { Rect } from './edit.ts';

type Part = 'move' | 'nw' | 'ne' | 'sw' | 'se';

const SMALLEST = 0.01;
const inside = (value: number) => Math.min(1, Math.max(0, value));

/** 사진 위에 네모를 끌어 그리고, 옮기고, 모서리로 크기를 바꾼다. 자리는 사진에 대한 비율이다. */
export class Areas {
  readonly box = element('div', { className: 'areas' });
  private many: boolean;
  /** 가로÷세로(비율 좌표 기준). 정해 두면 그 모양으로만 그린다. */
  ratio: number | undefined;
  rects: Rect[] = [];
  /** 끌기를 마쳤을 때 불린다. */
  onChange?: () => void;

  constructor(many: boolean) {
    this.many = many;
    this.box.onpointerdown = (event) => this.start(event);
  }

  set(rects: Rect[]): void {
    this.rects = rects;
    this.draw();
  }

  /** 뒤에 더한다. 그리는 중이어도 그리던 네모는 남는다. */
  add(rects: Rect[]): void {
    this.rects = [...this.rects, ...rects];
    this.draw();
  }

  private draw(): void {
    this.box.replaceChildren(
      ...this.rects.map((rect, i) => {
        const area = element('div', { className: 'area', tabIndex: 0, ariaLabel: `고른 자리 ${i + 1}` });
        area.dataset.index = String(i);
        area.style.cssText = `left:${rect.x * 100}%;top:${rect.y * 100}%;width:${rect.w * 100}%;height:${rect.h * 100}%`;
        for (const part of ['nw', 'ne', 'sw', 'se']) {
          const corner = element('i', { className: part });
          corner.dataset.part = part;
          area.append(corner);
        }
        area.onkeydown = (event) => this.key(event, i);
        return area;
      }),
    );
  }

  private key(event: KeyboardEvent, index: number): void {
    const step = event.ctrlKey ? 0.001 : 0.01;
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const move = moves[event.key];
    const rect = this.rects[index];
    if (event.key === 'Delete') this.rects.splice(index, 1);
    else if (!move) return;
    else if (event.shiftKey && !this.ratio) {
      rect.w = Math.min(1 - rect.x, Math.max(SMALLEST, rect.w + move[0]));
      rect.h = Math.min(1 - rect.y, Math.max(SMALLEST, rect.h + move[1]));
    } else {
      rect.x = Math.min(1 - rect.w, Math.max(0, rect.x + move[0]));
      rect.y = Math.min(1 - rect.h, Math.max(0, rect.y + move[1]));
    }
    event.preventDefault();
    this.draw();
    this.box.querySelectorAll<HTMLElement>('.area')[index]?.focus();
    this.onChange?.();
  }

  private start(event: PointerEvent): void {
    if (event.button !== 0) return;
    event.preventDefault();
    const { left, top, width, height } = this.box.getBoundingClientRect();
    const at = (e: PointerEvent) => ({ x: inside((e.clientX - left) / width), y: inside((e.clientY - top) / height) });
    const from = at(event);
    const target = event.target as HTMLElement;
    const hit = target.closest<HTMLElement>('.area');
    let index = hit ? Number(hit.dataset.index) : -1;
    const part: Part = hit ? ((target.dataset.part as Part | undefined) ?? 'move') : 'se';
    const own = hit ? { ...this.rects[index] } : { x: from.x, y: from.y, w: 0, h: 0 };

    this.box.setPointerCapture(event.pointerId);
    this.box.onpointermove = (move) => {
      const to = at(move);
      let next: Rect;
      if (part === 'move') {
        next = {
          ...own,
          x: Math.min(1 - own.w, Math.max(0, own.x + to.x - from.x)),
          y: Math.min(1 - own.h, Math.max(0, own.y + to.y - from.y)),
        };
      } else {
        // 반대쪽 모서리는 움직이지 않는다.
        const fixed = { x: part.endsWith('w') ? own.x + own.w : own.x, y: part.startsWith('n') ? own.y + own.h : own.y };
        next = between(fixed, to, this.ratio);
      }
      if (next.w < SMALLEST || next.h < SMALLEST) return;
      if (index < 0) {
        this.rects = this.many ? [...this.rects, next] : [next];
        index = this.rects.length - 1;
      } else this.rects[index] = next;
      this.draw();
    };
    this.box.onpointerup = this.box.onpointercancel = () => {
      this.box.onpointermove = this.box.onpointerup = this.box.onpointercancel = null;
      this.box.querySelectorAll<HTMLElement>('.area')[index]?.focus();
      this.onChange?.();
    };
  }
}

/** 붙박은 모서리와 끌고 있는 점 사이의 네모. 비율이 있으면 사진 안에 드는 가장 큰 모양으로 맞춘다. */
export function between(fixed: { x: number; y: number }, to: { x: number; y: number }, ratio?: number): Rect {
  let w = Math.abs(to.x - fixed.x);
  let h = Math.abs(to.y - fixed.y);
  const right = to.x >= fixed.x;
  const down = to.y >= fixed.y;
  if (ratio) {
    w = Math.max(w, h * ratio);
    w = Math.min(w, right ? 1 - fixed.x : fixed.x, (down ? 1 - fixed.y : fixed.y) * ratio);
    h = w / ratio;
  }
  return { x: right ? fixed.x : fixed.x - w, y: down ? fixed.y : fixed.y - h, w, h };
}
