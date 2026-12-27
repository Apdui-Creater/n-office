import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Rect } from '../images/edit.ts';

/** 양식 칸 하나. 자리는 보이는 페이지에 대한 비율이다. */
export interface Field {
  name: string;
  kind: 'line' | 'lines' | 'check' | 'radio' | 'choice';
  rect: Rect;
  /** 문서에 이미 적혀 있던 값 */
  value: string | string[];
  /** 고르는 칸의 값과 보이는 글 */
  options: [value: string, text: string][];
  many: boolean;
  /** 체크하면 적을 값 */
  on: string;
  label: string;
  /** 글자 크기. pt */
  size: number;
  /** 적을 수 있는 가장 많은 글자 수. 0이면 제한이 없다. */
  longest: number;
  secret: boolean;
  locked: boolean;
}

/** pdf.js 가 알려 주는 것 가운데 쓰는 것 */
interface Widget {
  subtype?: string;
  fieldType?: string;
  fieldName?: string;
  fieldValue?: unknown;
  rect: number[];
  hidden?: boolean;
  readOnly?: boolean;
  multiLine?: boolean;
  multiSelect?: boolean;
  password?: boolean;
  checkBox?: boolean;
  radioButton?: boolean;
  exportValue?: string;
  buttonValue?: string;
  options?: { exportValue: string; displayValue: string }[];
  alternativeText?: string;
  maxLen?: number | null;
  defaultAppearanceData?: { fontSize?: number };
}

export interface Leaf {
  doc: PDFDocumentProxy;
  index: number;
  turns: number;
}

async function viewOf({ doc, index, turns }: Leaf) {
  const page = await doc.getPage(index + 1);
  const viewport = page.getViewport({ scale: 1, rotation: (page.rotate + turns * 90) % 360 });
  return { page, viewport };
}

export async function fieldsOf(leaf: Leaf): Promise<Field[]> {
  const { page, viewport } = await viewOf(leaf);
  const widgets = (await page.getAnnotations()) as Widget[];
  return widgets.flatMap((widget): Field[] => {
    const kind = kindOf(widget);
    if (!kind || !widget.fieldName || widget.hidden) return [];
    const [x1, y1] = viewport.convertToViewportPoint(widget.rect[0], widget.rect[1]) as number[];
    const [x2, y2] = viewport.convertToViewportPoint(widget.rect[2], widget.rect[3]) as number[];
    const [w, h] = [Math.abs(x2 - x1), Math.abs(y2 - y1)];
    const { fieldValue: value } = widget;
    const set = widget.defaultAppearanceData?.fontSize;
    return [
      {
        name: widget.fieldName,
        kind,
        rect: { x: Math.min(x1, x2) / viewport.width, y: Math.min(y1, y2) / viewport.height, w: w / viewport.width, h: h / viewport.height },
        value: Array.isArray(value) ? value.map(String) : typeof value === 'string' && value !== 'Off' ? value : '',
        options: (widget.options ?? []).map(({ exportValue, displayValue }) => [exportValue, displayValue]),
        many: !!widget.multiSelect,
        on: (kind === 'radio' ? widget.buttonValue : widget.exportValue) ?? '',
        label: widget.alternativeText ?? '',
        size: set || (kind === 'lines' ? 12 : Math.min(12, h * 0.7)),
        longest: widget.maxLen ?? 0,
        secret: !!widget.password,
        locked: !!widget.readOnly,
      },
    ];
  });
}

function kindOf({ subtype, fieldType, multiLine, checkBox, radioButton }: Widget): Field['kind'] | undefined {
  if (subtype !== 'Widget') return undefined;
  if (fieldType === 'Tx') return multiLine ? 'lines' : 'line';
  if (fieldType === 'Ch') return 'choice';
  if (checkBox) return 'check';
  return radioButton ? 'radio' : undefined;
}

/** 채울 수 있는 칸이 있는 페이지. 0부터 */
export async function formPages(doc: PDFDocumentProxy): Promise<Set<number>> {
  const all = [...((await doc.getFieldObjects())?.values() ?? [])].flat() as { type?: string; page?: number }[];
  return new Set(all.filter(({ type, page }) => page !== undefined && page >= 0 && ['text', 'checkbox', 'radiobutton', 'combobox', 'listbox'].includes(type ?? '')).map(({ page }) => page!));
}

/** 페이지에 가로로 놓인 글줄 조각의 자리 */
export async function linesOf(leaf: Leaf): Promise<Rect[]> {
  const { page, viewport } = await viewOf(leaf);
  const { items } = await page.getTextContent();
  const [a, b, c, d, e, f] = viewport.transform as number[];
  return items.flatMap((item) => {
    if (!('str' in item) || !item.str.trim()) return [];
    const [p, q, , , u, v] = item.transform as number[];
    // 보이는 방향으로 똑바로 놓인 글만 맞춘다.
    if (Math.abs(b * p + d * q) > 0.01 || a * p + c * q <= 0) return [];
    const [x, y] = [a * u + c * v + e, b * u + d * v + f];
    return [{ x: x / viewport.width, y: (y - item.height * 0.9) / viewport.height, w: item.width / viewport.width, h: (item.height * 1.15) / viewport.height }];
  });
}

/** 펜을 댄 글줄. 글 옆의 빈 곳에 대도 가까우면 그 줄로 본다. */
export function lineAt(x: number, y: number, lines: Rect[]): Rect | undefined {
  const near = lines.filter((line) => y >= line.y - line.h * 0.3 && y <= line.y + line.h * 1.3 && x >= line.x - 0.03 && x <= line.x + line.w + 0.03);
  return near.sort((a, b) => Math.abs(a.y + a.h / 2 - y) - Math.abs(b.y + b.h / 2 - y))[0];
}

/** 그은 자리를 글줄에 맞춘다. 글이 없는 곳이면 그은 대로 둔다. */
export function snap(drawn: Rect, lines: Rect[]): Rect[] {
  const [right, bottom] = [drawn.x + drawn.w, drawn.y + drawn.h];
  const middle = drawn.y + drawn.h / 2;
  const hit = lines.filter(({ x, y, w, h }) => {
    if (x >= right || x + w <= drawn.x) return false;
    const center = y + h / 2;
    return (center >= drawn.y && center <= bottom) || (middle >= y && middle <= y + h);
  });
  if (!hit.length) return [drawn];
  const rows: Rect[] = [];
  for (const { x, y, w, h } of hit.sort((a, b) => a.y - b.y)) {
    const from = Math.max(x, drawn.x);
    const to = Math.min(x + w, right);
    const row = rows.find((each) => Math.abs(each.y + each.h / 2 - y - h / 2) < Math.min(each.h, h) / 2);
    if (!row) rows.push({ x: from, y, w: to - from, h });
    else {
      const end = Math.max(row.x + row.w, to);
      const low = Math.max(row.y + row.h, y + h);
      row.x = Math.min(row.x, from);
      row.y = Math.min(row.y, y);
      row.w = end - row.x;
      row.h = low - row.y;
    }
  }
  return rows;
}
