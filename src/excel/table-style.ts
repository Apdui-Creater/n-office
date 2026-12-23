import type { Borders, Edge, ExcelTable, Font } from './book.ts';
import { tinted, type Palette } from './color.ts';

/** 표 모양이 한 칸에 주는 것. 칸에 직접 정한 모양이 있으면 그것이 앞선다. */
export interface TableLook {
  fill?: string;
  font: Font;
  borders: Borders;
}

/** 엑셀에 든 표 모양을 이름으로 그린다. 이름의 숫자가 색과 짜임을 정한다. */
export function tableLook({ range, style, header, totals, rowBands, columnBands, first, last }: ExcelTable, palette: Palette, row: number, column: number): TableLook {
  const [, kind = 'Medium', digits = '2'] = /^TableStyle(Light|Medium|Dark)(\d+)$/.exec(style) ?? [];
  const index = Number(digits) - 1;
  const [group, tone] = [Math.floor(index / 7), index % 7];
  const main = tone === 0 ? palette.theme[1] : palette.theme[3 + tone];
  const pale = tone === 0 ? tinted(palette.theme[0], -0.15) : tinted(main, 0.8);
  const line = (color: string, thick = 'thin'): Edge => ({ style: thick, color: `#${color}` });
  const look: TableLook = { font: {}, borders: {} };

  const top = row === range.top;
  const bottom = row === range.bottom;
  const isHeader = header && top;
  const isTotal = totals && bottom;
  const body = row - range.top - (header ? 1 : 0);
  const banded = !isHeader && !isTotal && ((rowBands && body % 2 === 0) || (!rowBands && columnBands && (column - range.left) % 2 === 0));
  if (isHeader || isTotal || (first && column === range.left) || (last && column === range.right)) look.font.bold = true;

  if (kind === 'Light') {
    if (group === 0) {
      if (tone) look.font.color = tinted(main, -0.25);
      if (top) look.borders.top = line(main);
      if (bottom) look.borders.bottom = line(main);
      if (isHeader) look.borders.bottom = line(main);
      if (isTotal) look.borders.top = line(main);
      if (banded) look.fill = `#${pale}`;
    } else {
      if (top) look.borders.top = line(main);
      if (bottom) look.borders.bottom = line(main);
      if (column === range.left) look.borders.left = line(main);
      if (column === range.right) look.borders.right = line(main);
      if (group === 1) {
        if (isHeader) Object.assign(look, { fill: `#${main}` }), (look.font.color = palette.theme[0]);
        else if (rowBands) look.borders.top = line(main);
      } else {
        for (const side of ['left', 'right', 'top', 'bottom'] as const) look.borders[side] = line(main);
        if (isHeader) look.borders.bottom = line(main, 'medium');
        if (banded) look.fill = `#${pale}`;
      }
      if (isTotal) look.borders.top = line(main, 'double');
    }
    return look;
  }

  if (kind === 'Dark') {
    look.font.color = palette.theme[0];
    look.fill = `#${isHeader ? palette.theme[1] : isTotal ? tinted(main, -0.5) : banded ? tinted(main, -0.25) : main}`;
    return look;
  }

  if (group === 0) {
    const soft = tinted(main, 0.4);
    if (isHeader) (look.fill = `#${main}`), (look.font.color = palette.theme[0]);
    else if (banded) look.fill = `#${pale}`;
    look.borders.top = isTotal ? line(main, 'double') : line(soft);
    if (bottom) look.borders.bottom = line(soft);
    if (column === range.left) look.borders.left = line(soft);
    if (column === range.right) look.borders.right = line(soft);
  } else if (group === 1) {
    const white = palette.theme[0];
    if (isHeader || isTotal || (first && column === range.left) || (last && column === range.right)) (look.fill = `#${main}`), (look.font.color = white);
    else look.fill = `#${banded ? tinted(main, 0.6) : pale}`;
    if (column < range.right) look.borders.right = line(white);
    if (!bottom) look.borders.bottom = line(white, isHeader ? 'thick' : 'thin');
  } else if (group === 2) {
    if (isHeader || (first && column === range.left) || (last && column === range.right)) (look.fill = `#${main}`), (look.font.color = palette.theme[0]);
    else if (banded) look.fill = `#${tinted(palette.theme[0], -0.15)}`;
    if (top) look.borders.top = line(palette.theme[1], 'medium');
    if (bottom || isHeader) look.borders.bottom = line(palette.theme[1], 'medium');
    if (isTotal) look.borders.top = line(palette.theme[1], 'double');
  } else {
    look.fill = `#${banded ? tinted(main, 0.6) : pale}`;
    for (const side of ['left', 'right', 'top', 'bottom'] as const) look.borders[side] = line(tinted(main, 0.4));
    if (isTotal) look.borders.top = line(main, 'medium');
  }
  return look;
}
