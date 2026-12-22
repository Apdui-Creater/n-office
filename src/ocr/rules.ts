import type { Photo } from '../ai/photo.ts';

export interface Stroke {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
}

const DARK = 150;

/** 그림에서 표의 선이 될 만한 길고 곧은 선을 찾는다. long 보다 짧은 것은 글자의 획일 수 있어 뺀다. */
export function findRules({ data, width, height }: Photo, long: number, thick: number): Stroke[] {
  const dark = new Uint8Array(width * height);
  for (let i = 0; i < dark.length; i++) dark[i] = data[i * 4] * 0.3 + data[i * 4 + 1] * 0.59 + data[i * 4 + 2] * 0.11 < DARK ? 1 : 0;
  const along = (flat: boolean): Stroke[] => {
    const [length, lines] = flat ? [width, height] : [height, width];
    const at = (line: number, i: number) => dark[flat ? line * width + i : i * width + line];
    const made: { from: number; to: number; first: number; last: number }[] = [];
    let near: typeof made = [];
    for (let line = 0; line < lines; line++) {
      const now: typeof made = [];
      for (let i = 0; i < length; i++) {
        if (!at(line, i)) continue;
        const from = i;
        // 스캔하며 끊긴 두세 점은 이어 본다.
        for (let gap = 0; i < length && gap < 4; i++) gap = at(line, i) ? 0 : gap + 1;
        const to = i;
        if (to - from < long) continue;
        const known = near.find((each) => each.last === line - 1 && from < each.to && to > each.from);
        if (known) {
          [known.from, known.to, known.last] = [Math.min(known.from, from), Math.max(known.to, to), line];
          now.push(known);
        } else {
          const fresh = { from, to, first: line, last: line };
          made.push(fresh);
          now.push(fresh);
        }
      }
      near = now;
    }
    return made
      .filter(({ first, last }) => last - first < thick)
      .map(({ from, to, first, last }) => {
        const middle = (first + last + 1) / 2;
        return flat ? { x1: from, x2: to, y1: middle, y2: middle, width: last - first + 1 } : { x1: middle, x2: middle, y1: from, y2: to, width: last - first + 1 };
      });
  };
  return [...along(true), ...along(false)];
}
