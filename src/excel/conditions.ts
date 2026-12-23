import { all, find, number, nodes, textOf, type Node } from '../word/xml.ts';
import type { Cell, Change, Condition, Range, Sheet } from './book.ts';
import { rangeOf } from './book.ts';
import { mixed, type Palette } from './color.ts';
import type { Value } from './value.ts';

/** 조건부 서식이 한 칸에 더하는 것 */
export interface Extra {
  changes: Change[];
  /** 색조로 칠한 바탕 */
  fill?: string;
  /** 칸 너비에 대한 막대의 처음과 끝(0~1) */
  bar?: { from: number; to: number; color: string };
  icon?: { mark: string; color: string };
  /** 막대나 그림만 보이고 값은 감춘다. */
  alone?: boolean;
}

export const inside = ({ top, left, bottom, right }: Range, row: number, column: number): boolean => row >= top && row <= bottom && column >= left && column <= right;

const plainNumber = (value: Value | undefined): number | undefined => (typeof value === 'number' ? value : undefined);
const lower = (value: Value | undefined) => String(value ?? '').toLowerCase();

const GREEN = '#3aa655';
const YELLOW = '#e8a600';
const RED = '#d64541';
const GRAY = '#7f7f7f';
const steps = (marks: string, colors: string[]) => [...marks].map((mark, i) => ({ mark, color: colors[i] ?? colors[0] }));
/** 낮은 값부터 */
const ICONS: Record<string, { mark: string; color: string }[]> = {
  '3Arrows': steps('▼▶▲', [RED, YELLOW, GREEN]),
  '3ArrowsGray': steps('▼▶▲', [GRAY]),
  '3Flags': steps('⚑⚑⚑', [RED, YELLOW, GREEN]),
  '3TrafficLights1': steps('●●●', [RED, YELLOW, GREEN]),
  '3TrafficLights2': steps('●●●', [RED, YELLOW, GREEN]),
  '3Signs': steps('◆▲●', [RED, YELLOW, GREEN]),
  '3Symbols': steps('✖!✔', [RED, YELLOW, GREEN]),
  '3Symbols2': steps('✖!✔', [RED, YELLOW, GREEN]),
  '4Arrows': steps('▼◢◥▲', [RED, YELLOW, YELLOW, GREEN]),
  '4ArrowsGray': steps('▼◢◥▲', [GRAY]),
  '4RedToBlack': steps('●●●●', ['#404040', '#b0b0b0', '#e8a0a0', RED]),
  '4Rating': steps('▂▄▆█', ['#3b7dc4']),
  '4TrafficLights': steps('●●●●', ['#404040', RED, YELLOW, GREEN]),
  '5Arrows': steps('▼◢▶◥▲', [RED, YELLOW, YELLOW, YELLOW, GREEN]),
  '5ArrowsGray': steps('▼◢▶◥▲', [GRAY]),
  '5Rating': steps('▁▂▄▆█', ['#3b7dc4']),
  '5Quarters': steps('○◔◑◕●', ['#404040']),
};

/** 기준값. 최소·최대·백분율·백분위 */
function pointOf(node: Node, sorted: number[], valueAt: (text: string) => Value | undefined): number | undefined {
  const [low, high] = [sorted[0], sorted[sorted.length - 1]];
  const { type, val = '0' } = node.attrs;
  const given = plainNumber(valueAt(val));
  switch (type) {
    case 'min':
      return low;
    case 'max':
      return high;
    case 'percent':
      return given === undefined ? undefined : low + ((high - low) * given) / 100;
    case 'percentile': {
      if (given === undefined) return undefined;
      const at = ((sorted.length - 1) * given) / 100;
      const under = sorted[Math.floor(at)];
      return under + (sorted[Math.ceil(at)] - under) * (at % 1);
    }
    default:
      return given;
  }
}

type Test = (value: Value | undefined, cell: Cell | undefined) => boolean;

/** 엑셀은 숫자, 글, 참거짓의 차례로 크기를 견준다. 빈칸은 0 이나 빈 글이다. */
function compare(a: Value | undefined, b: Value): number {
  const own = a ?? (typeof b === 'number' ? 0 : typeof b === 'string' ? '' : false);
  const rank = (value: Value) => ['number', 'string', 'boolean'].indexOf(typeof value);
  if (rank(own) !== rank(b)) return rank(own) - rank(b);
  if (typeof own === 'string') return own.localeCompare(b as string, 'ko', { sensitivity: 'accent' });
  return Number(own) - Number(b);
}

/** 셈식이 든 조건은 풀지 못한다. 그런 것은 undefined 를 준다. */
function testOf({ type, rule, ranges }: Condition, values: (Value | undefined)[], valueAt: (text: string) => Value | undefined): Test | undefined {
  const { operator, text = '' } = rule.attrs;
  const wanted = text.toLowerCase();
  const filled = values.filter((value) => value !== undefined && value !== '');
  switch (type) {
    case 'cellIs': {
      const [a, b] = all(rule, 'formula').map((node) => valueAt(textOf(node)));
      if (a === undefined) return undefined;
      const tests: Record<string, Test> = {
        lessThan: (value) => compare(value, a) < 0,
        lessThanOrEqual: (value) => compare(value, a) <= 0,
        equal: (value) => compare(value, a) === 0,
        notEqual: (value) => compare(value, a) !== 0,
        greaterThanOrEqual: (value) => compare(value, a) >= 0,
        greaterThan: (value) => compare(value, a) > 0,
      };
      if (b !== undefined) {
        tests.between = (value) => compare(value, a) >= 0 && compare(value, b) <= 0;
        tests.notBetween = (value) => !tests.between(value, undefined);
      }
      return tests[operator];
    }
    case 'containsText':
      return (value) => lower(value).includes(wanted);
    case 'notContainsText':
      return (value) => !lower(value).includes(wanted);
    case 'beginsWith':
      return (value) => lower(value).startsWith(wanted);
    case 'endsWith':
      return (value) => lower(value).endsWith(wanted);
    case 'containsBlanks':
      return (value) => !String(value ?? '').trim();
    case 'notContainsBlanks':
      return (value) => !!String(value ?? '').trim();
    case 'containsErrors':
      return (_, cell) => !!cell?.error;
    case 'notContainsErrors':
      return (_, cell) => !cell?.error;
    case 'duplicateValues':
    case 'uniqueValues': {
      const counts = new Map<string, number>();
      for (const value of filled) counts.set(lower(value), (counts.get(lower(value)) ?? 0) + 1);
      return (value) => value !== undefined && value !== '' && counts.get(lower(value))! > 1 === (type === 'duplicateValues');
    }
    case 'top10': {
      const sorted = filled.filter((value) => typeof value === 'number').sort((a, b) => a - b);
      if (!sorted.length) return () => false;
      const rank = number(rule, 'rank', 10);
      const count = Math.min(sorted.length, Math.max(1, rule.attrs.percent === '1' ? Math.floor((sorted.length * rank) / 100) : rank));
      const low = rule.attrs.bottom === '1';
      const edge = low ? sorted[count - 1] : sorted[sorted.length - count];
      return (value) => typeof value === 'number' && (low ? value <= edge : value >= edge);
    }
    case 'aboveAverage': {
      const numbers = filled.filter((value) => typeof value === 'number');
      const middle = numbers.reduce((sum, value) => sum + value, 0) / numbers.length;
      const spread = Math.sqrt(numbers.reduce((sum, value) => sum + (value - middle) ** 2, 0) / (numbers.length - 1 || 1));
      const above = rule.attrs.aboveAverage !== '0';
      const edge = middle + spread * number(rule, 'stdDev') * (above ? 1 : -1);
      const equal = rule.attrs.equalAverage === '1';
      return (value) => typeof value === 'number' && (above ? value > edge || (equal && value === edge) : value < edge || (equal && value === edge));
    }
    case 'expression':
    default:
      return ranges.length ? undefined : () => false;
  }
}

/** 조건부 서식을 칸마다 풀어 둔다. 풀지 못한 규칙이 있으면 sheet.missing 에 적는다. */
export function resolve(sheet: Sheet, palette: Palette): (row: number, column: number) => Extra | undefined {
  if (!sheet.conditions.length) return () => undefined;
  const cells = new Map(sheet.cells.map((cell) => [`${cell.row},${cell.column}`, cell]));
  /** 숫자, "글", $A$1 처럼 셈하지 않아도 되는 것만 읽는다. */
  const valueAt = (text: string): Value | undefined => {
    const plain = text.trim().replace(/^=/, '');
    if (plain && Number.isFinite(Number(plain))) return Number(plain);
    const quoted = /^"((?:[^"]|"")*)"$/.exec(plain);
    if (quoted) return quoted[1].replaceAll('""', '"');
    if (/^(?:TRUE|FALSE)$/i.test(plain)) return /^t/i.test(plain);
    // 칸마다 자리가 달라지는 주소(A1)는 어느 칸인지 셈해야 하므로 고정한 주소만 읽는다.
    if (!/^\$[A-Z]+\$\d+$/.test(plain)) return undefined;
    const { top, left } = rangeOf(plain)!;
    return cells.get(`${top},${left}`)?.value ?? 0;
  };

  const rules = sheet.conditions.flatMap((condition) => {
    const { type, ranges, rule, change, stop } = condition;
    const own = sheet.cells.filter(({ row, column }) => ranges.some((range) => inside(range, row, column)));
    const values = own.map(({ value, error }) => (error ? undefined : value));
    const sorted = values.filter((value) => typeof value === 'number').sort((a, b) => a - b);
    const skip = () => {
      sheet.missing.add('rules');
      return [];
    };
    if (type === 'colorScale' || type === 'dataBar' || type === 'iconSet') {
      const scale = find(rule, type);
      if (!sorted.length) return [];
      const points = all(scale, 'cfvo').map((node) => pointOf(node, sorted, valueAt));
      if (!scale || !points.length || points.some((point) => point === undefined)) return skip();
      const at = points as number[];
      const colors = all(scale, 'color').map((node) => palette.of(node) ?? 'ffffff');
      const add = (value: Value | undefined, extra: Extra): void => {
        if (typeof value !== 'number') return;
        if (type === 'colorScale') {
          let i = at.findIndex((point) => value <= point);
          if (i < 0) i = at.length - 1;
          const share = i === 0 || at[i] === at[i - 1] ? 1 : Math.min(1, (value - at[i - 1]) / (at[i] - at[i - 1]));
          extra.fill ??= `#${mixed(colors[Math.max(0, i - 1)], colors[i], share)}`;
        } else if (type === 'dataBar') {
          const [low, high] = [Math.min(0, at[0]) === 0 && at[0] >= 0 ? at[0] : Math.min(at[0], 0), Math.max(at[1], at[0])];
          const place = (each: number) => (high === low ? 1 : Math.min(1, Math.max(0, (each - low) / (high - low))));
          const zero = low < 0 ? place(0) : 0;
          // 엑셀은 가장 작은 값에도 막대를 조금 그린다.
          const end = low < 0 ? place(value) : 0.1 + 0.8 * place(value);
          extra.bar ??= { from: Math.min(zero, end), to: Math.max(zero, end), color: `#${value < 0 ? 'ff5050' : colors[0]}` };
          if (scale.attrs.showValue === '0') extra.alone = true;
        } else {
          const set = ICONS[scale.attrs.iconSet ?? '3TrafficLights1'];
          if (!set) return void sheet.missing.add('rules');
          let step = 0;
          nodes(scale).forEach((node, i) => {
            if (i && (node.attrs.gte === '0' ? value > at[i] : value >= at[i])) step = i;
          });
          extra.icon ??= set[scale.attrs.reverse === '1' ? set.length - 1 - step : step];
          if (scale.attrs.showValue === '0') extra.alone = true;
        }
      };
      return [{ ranges, stop: false, add: (cell: Cell | undefined, extra: Extra) => (add(cell?.value, extra), true) }];
    }
    const test = testOf(condition, values, valueAt);
    if (!test) return skip();
    if (!change) return [];
    return [
      {
        ranges,
        stop,
        add: (cell: Cell | undefined, extra: Extra) => {
          const met = (!cell?.error || type.includes('Errors')) && test(cell?.value, cell);
          if (met) extra.changes.push(change);
          return met;
        },
      },
    ];
  });

  return (row, column) => {
    const extra: Extra = { changes: [] };
    const cell = cells.get(`${row},${column}`);
    for (const { ranges, stop, add } of rules) {
      if (ranges.some((range) => inside(range, row, column)) && add(cell, extra) && stop) break;
    }
    return extra.changes.length || extra.fill || extra.bar || extra.icon ? extra : undefined;
  };
}
