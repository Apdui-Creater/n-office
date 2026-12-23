import { number, type Node } from '../word/xml.ts';

/** 옛 색 번호. 0~7 은 8~15 와 같다. */
const INDEXED = (
  '000000 ffffff ff0000 00ff00 0000ff ffff00 ff00ff 00ffff 000000 ffffff ff0000 00ff00 0000ff ffff00 ff00ff 00ffff ' +
  '800000 008000 000080 808000 800080 008080 c0c0c0 808080 9999ff 993366 ffffcc ccffff 660066 ff8080 0066cc ccccff ' +
  '000080 ff00ff ffff00 00ffff 800080 800000 008080 0000ff 00ccff ccffff ccffcc ffff99 99ccff ff99cc cc99ff ffcc99 ' +
  '3366ff 33cccc 99cc00 ffcc00 ff9900 ff6600 666699 969696 003366 339966 003300 333300 993300 993366 333399 333333'
).split(' ');

/** 파일에 적힌 테마 색의 차례. 흰 바탕과 검은 글이 서로 바뀌어 있다. */
export const THEME_ORDER = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
export const OFFICE_THEME = ['ffffff', '000000', 'e7e6e6', '44546a', '4472c4', 'ed7d31', 'a5a5a5', 'ffc000', '5b9bd5', '70ad47', '0563c1', '954f72'];

const parts = (hex: string) => [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16));
const joined = (values: number[]) => values.map((value) => Math.round(Math.min(255, Math.max(0, value))).toString(16).padStart(2, '0')).join('');

/** 밝기만 옮긴다. 1 이면 흰색, -1 이면 검은색이 된다. */
export function tinted(hex: string, tint: number): string {
  if (!tint) return hex;
  const [r, g, b] = parts(hex).map((value) => value / 255);
  const [high, low] = [Math.max(r, g, b), Math.min(r, g, b)];
  const light = (high + low) / 2;
  const next = tint < 0 ? light * (1 + tint) : light * (1 - tint) + tint;
  const spread = high - low;
  if (!spread) return joined([next * 255, next * 255, next * 255]);
  const vivid = light > 0.5 ? spread / (2 - high - low) : spread / (high + low);
  const reach = (1 - Math.abs(2 * next - 1)) * vivid;
  return joined([r, g, b].map((value) => (((value - low) / spread - 0.5) * reach + next) * 255));
}

/** 두 색을 섞는다. share 가 1 이면 뒤의 색이다. */
export const mixed = (from: string, to: string, share: number): string => {
  const end = parts(to);
  return joined(parts(from).map((value, i) => value + (end[i] - value) * share));
};

export class Palette {
  readonly theme: string[];
  private indexed: string[];
  constructor(theme: string[] = OFFICE_THEME, indexed: string[] = []) {
    this.theme = theme;
    this.indexed = indexed.length ? indexed : INDEXED;
  }
  /** 색을 적은 마디의 색(rrggbb). 정하지 않았거나 '자동'이면 없다. */
  of(node: Node | undefined): string | undefined {
    if (!node) return undefined;
    const { rgb, theme, indexed } = node.attrs;
    const base = rgb ? rgb.slice(-6).toLowerCase() : theme ? this.theme[Number(theme)] : indexed ? this.indexed[Number(indexed)] : undefined;
    return base && /^[\da-f]{6}$/i.test(base) ? tinted(base, number(node, 'tint')) : undefined;
  }
}
