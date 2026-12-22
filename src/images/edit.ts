/** 사진 도구가 하는 일을 적은 것. 그리는 일은 worker 가 하고, 여기서는 크기와 자리만 셈한다. */

export type Tool = 'resize' | 'compress' | 'convert' | 'crop' | 'turn' | 'mark' | 'tone' | 'hide' | 'pad' | 'join' | 'cut' | 'grow' | 'steps';
export type Kind = 'jpg' | 'png' | 'webp';

/** 사진 크기에 대한 비율(0~1). 사진마다 크기가 달라도 같은 자리를 가리킨다. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Size {
  width: number;
  height: number;
}

export type Resize = { by: 'percent'; percent: number } | { by: 'box'; width?: number; height?: number; keep: boolean };

export interface Mark {
  text: string;
  /** 그림 워터마크. 있으면 글 대신 쓴다. */
  image?: Blob;
  /** 사진의 짧은 변에 대한 크기(%) */
  size: number;
  color: string;
  /** 0~1 */
  opacity: number;
  /** 3×3 칸에서의 자리. 왼쪽 위가 0. tile 이면 전체에 되풀이한다. */
  place: number | 'tile';
}

export interface Edit {
  /** 오른쪽으로 90도씩 돌린 횟수 */
  turns?: number;
  flipX?: boolean;
  flipY?: boolean;
  /** 남길 자리. 수를 적으면 그 비율(가로÷세로)로 가운데를 가장 크게 남긴다. */
  crop?: Rect | number;
  resize?: Resize;
  /** 100 이 원래대로 */
  tone?: { brightness: number; contrast: number; saturation: number };
  cut?: Cut;
  hide?: { areas: Rect[]; how: 'blur' | 'fill' };
  pad?: Pad;
  mark?: Mark;
}

/** 배경을 지운다. 사진의 방향이나 크기를 바꾸는 일과는 함께 하지 않는다. */
export interface Cut {
  /** 남길 곳만 불투명한 작은 그림. 사진 크기로 늘려 쓴다. */
  mask: ImageBitmap;
  /** 지운 자리에 칠할 색. 없으면 투명하게 둔다. */
  color?: string;
}

/** 사진 둘레에 넣는 여백 */
export interface Pad {
  /** 짧은 변에 대한 비율(%) */
  percent: number;
  color: string;
  /** 정사각형이 되게 짧은 쪽을 더 채운다. */
  square: boolean;
}

/** 이어 붙이는 방법. gap 은 사진 너비에 대한 비율(%) */
export interface Join {
  way: 'down' | 'across' | 'grid';
  gap: number;
  color: string;
}

export interface Output {
  /** 없으면 원본과 같은 형식. 그 형식으로 쓸 수 없으면 PNG */
  kind?: Kind;
  /** 0~1 */
  quality: number;
  /** 이 크기를 넘지 않게 한다. */
  maxBytes?: number;
  /** PNG 도 색 수를 줄여 작게 만든다. */
  squeeze?: boolean;
}

/** 화면 엔진이 그릴 수 있는 한계. 넘으면 빈 그림이 나온다. */
export const MAX_SIDE = 16384;
export const MAX_AREA = 16384 * 16384;

export const canDraw = ({ width, height }: Size): boolean =>
  width >= 1 && height >= 1 && width <= MAX_SIDE && height <= MAX_SIDE && width * height <= MAX_AREA;

export const turned = ({ width, height }: Size, turns = 0): Size =>
  turns % 2 ? { width: height, height: width } : { width, height };

/** 비율로 적은 자리를 픽셀로 바꾼다. 적어도 1픽셀은 남는다. */
export function pixels({ x, y, w, h }: Rect, { width, height }: Size): Rect {
  const left = Math.min(width - 1, Math.max(0, Math.round(x * width)));
  const top = Math.min(height - 1, Math.max(0, Math.round(y * height)));
  const right = Math.min(width, Math.max(left + 1, Math.round((x + w) * width)));
  const bottom = Math.min(height, Math.max(top + 1, Math.round((y + h) * height)));
  return { x: left, y: top, w: right - left, h: bottom - top };
}

export function resized(from: Size, how: Resize | undefined): Size {
  if (!how) return from;
  let { width, height } = from;
  if (how.by === 'percent') {
    width *= how.percent / 100;
    height *= how.percent / 100;
  } else if (how.keep) {
    // 둘 다 적었으면 그 안에 들어가게 맞춘다.
    const scale = Math.min((how.width ?? Infinity) / width, (how.height ?? Infinity) / height);
    if (scale !== Infinity) {
      width *= scale;
      height *= scale;
    }
  } else {
    width = how.width ?? width;
    height = how.height ?? height;
  }
  return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
}

/** 가운데에서 그 비율(가로÷세로)로 가장 크게 자를 자리 */
export function centered(ratio: number, { width, height }: Size): Rect {
  const own = width / height;
  const [w, h] = own > ratio ? [ratio / own, 1] : [1, own / ratio];
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}

/** 워터마크가 놓일 왼쪽 위 자리. 가장자리에서 짧은 변의 3%를 띄운다. */
export function markSpots(place: number | 'tile', canvas: Size, mark: Size): { x: number; y: number }[] {
  if (place !== 'tile') {
    const gap = Math.min(canvas.width, canvas.height) * 0.03;
    const along = (step: number, room: number, own: number) => [gap, (room - own) / 2, room - own - gap][step];
    return [{ x: along(place % 3, canvas.width, mark.width), y: along(Math.floor(place / 3), canvas.height, mark.height) }];
  }
  const stepX = mark.width * 1.6;
  // 기울여 네모에 가까워진 글은 너무 성기지 않게 한다.
  const stepY = Math.max(Math.min(mark.height * 3, mark.height + mark.width * 0.6), mark.width * 0.6);
  const spots = [];
  for (let row = 0, y = stepY / 3; y < canvas.height; row++, y += stepY) {
    for (let x = row % 2 ? -stepX / 2 : 0; x < canvas.width; x += stepX) spots.push({ x, y });
  }
  return spots;
}

export const kindFor = (source: string, wanted: Kind | undefined): Kind =>
  wanted ?? (source === 'jpg' || source === 'webp' ? source : 'png');

export function bytes(size: number): string {
  if (size < 1000 * 1024) return `${Math.max(1, Math.round(size / 1024))}KB`;
  return `${(size / 1024 / 1024).toFixed(size < 100 * 1024 * 1024 ? 1 : 0)}MB`;
}

/** 여백을 넣은 뒤의 크기와 사진이 놓일 자리 */
export function padded({ width, height }: Size, { percent, square }: Pick<Pad, 'percent' | 'square'>): Size & { x: number; y: number } {
  const gap = Math.round((Math.min(width, height) * percent) / 100);
  const own = { width: width + gap * 2, height: height + gap * 2 };
  const side = Math.max(own.width, own.height);
  const whole = square ? { width: side, height: side } : own;
  return { ...whole, x: Math.floor((whole.width - width) / 2), y: Math.floor((whole.height - height) / 2) };
}

/** 이어 붙인 그림에 허락하는 넓이. 이보다 크면 전체를 줄인다. */
const JOINED_AREA = 100_000_000;

/** 이어 붙인 그림의 크기와 사진마다의 자리. 가장 큰 사진에 맞추고, 너무 크면 통째로 줄인다. */
export function joined(sizes: Size[], { way, gap }: Pick<Join, 'way' | 'gap'>, side = MAX_SIDE): Size & { spots: Rect[] } {
  const wide = Math.max(...sizes.map(({ width }) => width));
  const tall = Math.max(...sizes.map(({ height }) => height));
  const between = ((way === 'across' ? tall : wide) * gap) / 100;
  const spots: Rect[] = [];
  let [width, height] = [0, 0];
  if (way === 'grid') {
    const columns = Math.ceil(Math.sqrt(sizes.length));
    for (const [i, size] of sizes.entries()) {
      const scale = Math.min(wide / size.width, tall / size.height);
      const [w, h] = [size.width * scale, size.height * scale];
      spots.push({ x: (i % columns) * (wide + between) + (wide - w) / 2, y: Math.floor(i / columns) * (tall + between) + (tall - h) / 2, w, h });
    }
    const rows = Math.ceil(sizes.length / columns);
    [width, height] = [columns * wide + (columns - 1) * between, rows * tall + (rows - 1) * between];
  } else {
    let at = 0;
    for (const size of sizes) {
      const scale = way === 'down' ? wide / size.width : tall / size.height;
      const [w, h] = [size.width * scale, size.height * scale];
      spots.push(way === 'down' ? { x: 0, y: at, w, h } : { x: at, y: 0, w, h });
      at += (way === 'down' ? h : w) + between;
    }
    [width, height] = way === 'down' ? [wide, at - between] : [at - between, tall];
  }
  const scale = Math.min(1, side / Math.max(width, height), Math.sqrt(JOINED_AREA / (width * height)));
  // 이웃한 사진 사이에 실금이 생기지 않게 양 끝을 따로 맞춘다.
  const fit = ({ x, y, w, h }: Rect): Rect => {
    const [left, top] = [Math.round(x * scale), Math.round(y * scale)];
    return { x: left, y: top, w: Math.max(1, Math.round((x + w) * scale) - left), h: Math.max(1, Math.round((y + h) * scale) - top) };
  };
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), spots: spots.map(fit) };
}
