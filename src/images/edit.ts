/** 사진 도구가 하는 일을 적은 것. 그리는 일은 worker 가 하고, 여기서는 크기와 자리만 셈한다. */

export type Tool = 'resize' | 'compress' | 'convert' | 'crop' | 'turn' | 'mark' | 'tone' | 'hide';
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
  crop?: Rect;
  resize?: Resize;
  /** 100 이 원래대로 */
  tone?: { brightness: number; contrast: number; saturation: number };
  hide?: { areas: Rect[]; how: 'blur' | 'fill' };
  mark?: Mark;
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
  const stepY = Math.max(mark.height * 3, mark.width * 0.6);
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
