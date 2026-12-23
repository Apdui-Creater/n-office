import JSZip from 'jszip';
import { escape } from '../word/xml.ts';
import { edits, likeness, matches, pairsOf, squeeze, type Range } from './diff.ts';
import { attr, child, children, copy, isTag, readTree, tag, textIn, writeTree, type Piece, type Tag } from './tree.ts';

/** 마크업 버전을 만들지 못하는 까닭 */
export class NoRedline extends Error {}

export interface Redline {
  data: Uint8Array;
  /** 표시한 곳의 수 */
  count: number;
  notes: string[];
}

type Side = 'before' | 'after';
type State = 'ins' | 'del';

const DOCUMENT = 'word/document.xml';
const MAIN = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
/** 이만큼 닮은 문단은 고친 것으로 본다. */
const ALIKE = 0.5;
const ALIKE_ROW = 0.4;
const ALIKE_TABLE = 0.25;
/** 짝은 맞지만 이보다 덜 닮았으면 낱말마다 견주지 않고 통째로 바꾼 것으로 적는다. */
const REWRITTEN = 0.3;
/** 짧은 글은 닮은 정도로 가리기 어려워, 같은 자리에 하나씩 남으면 고친 것으로 본다. */
const SHORT = 40;
/** 모든 짝을 견주어 볼 수 있는 크기. 넘으면 가까운 것만 본다. */
const ALL_PAIRS = 60_000;
const NEARBY = 40;

// ── 남아 있던 변경 내용 ────────────────────────────────────────────────

const GONE = /^w:(del|moveFrom|cellIns|cellDel|cellMerge|\w+Change|(?:moveFrom|moveTo|customXml(?:Ins|Del|MoveFrom|MoveTo))Range(?:Start|End))$/;
const ADDED = /^w:(ins|moveTo)$/;
const isGone = (properties: Tag | undefined): boolean => !!child(properties, 'w:del') || !!child(properties, 'w:moveFrom');

/** 본문의 표와 행과 칸은 콘텐츠 컨트롤로 감싸여 있기도 하다. */
const isShell = ({ name }: Tag): boolean => name === 'w:sdt' || name === 'w:sdtContent' || name === 'w:customXml';

/** 감싼 것 안에 있는 것까지, 그것이 들어 있는 목록과 함께 차례로 모은다. */
const placed = (home: Piece[], name: string): { node: Tag; home: Piece[] }[] =>
  home.flatMap((node) => (!isTag(node) ? [] : node.name === name ? [{ node, home }] : isShell(node) ? placed(node.inside, name) : []));
const rowsOf = (table: Tag): Tag[] => placed(table.inside, 'w:tr').map(({ node }) => node);
const cellsOf = (row: Tag): Tag[] => placed(row.inside, 'w:tc').map(({ node }) => node);

/** 문서에 남아 있던 변경 내용을 모두 적용한다. 있었는지를 돌려준다. */
function settle(parent: Tag): boolean {
  const kept: Piece[] = [];
  let found = false;
  /** 문단 끝이 지워져 뒤 문단에 이어질 문단 */
  let held: Tag | undefined;
  const release = () => {
    if (held && held.inside.some((each) => isTag(each) && each.name !== 'w:pPr')) kept.push(held);
    held = undefined;
  };
  for (const piece of parent.inside) {
    if (!isTag(piece)) {
      kept.push(piece);
      continue;
    }
    if (GONE.test(piece.name) || (piece.name === 'w:tr' && isGone(child(piece, 'w:trPr')))) {
      found = true;
      continue;
    }
    if (ADDED.test(piece.name)) {
      found = true;
      settle(piece);
      kept.push(...piece.inside);
      continue;
    }
    const properties = child(piece, 'w:pPr');
    const joins = piece.name === 'w:p' && isGone(child(properties, 'w:rPr')) && !child(properties, 'w:sectPr');
    const rows = piece.name === 'w:tbl' && rowsOf(piece).length;
    if (settle(piece)) found = true;
    // 행이 모두 지워진 표는 남지 않는다.
    if (rows && !rowsOf(piece).length) continue;
    if (piece.name === 'w:p') {
      if (held) piece.inside.splice(properties ? piece.inside.indexOf(properties) + 1 : 0, 0, ...held.inside.filter((each) => !isTag(each) || each.name !== 'w:pPr'));
      held = undefined;
      if (joins) {
        held = piece;
        continue;
      }
    } else release();
    kept.push(piece);
  }
  release();
  parent.inside = kept;
  return found;
}

// ── 글 읽기 ────────────────────────────────────────────────

/** 문단 안에서 글을 감싸는 것들 */
const WRAPS = new Set(['w:hyperlink', 'w:smartTag', 'w:sdt', 'w:sdtContent', 'w:fldSimple', 'w:customXml', 'w:dir', 'w:bdo', 'w:ins', 'w:del']);

function written(part: Piece): string {
  if (!isTag(part)) return '';
  switch (part.name) {
    case 'w:t':
    case 'w:delText':
      return textIn(part);
    case 'w:tab':
    case 'w:ptab':
      return '\t';
    case 'w:cr':
      return '\n';
    case 'w:br':
      return ['page', 'column'].includes(attr(part, 'w:type') ?? '') ? '' : '\n';
    case 'w:noBreakHyphen':
      return '-';
    default:
      return '';
  }
}
const runText = (run: Tag): string => run.inside.map(written).join('');

function runsOf(from: Tag, skip = ''): Tag[] {
  return from.inside.flatMap((each) => (!isTag(each) || each.name === skip ? [] : each.name === 'w:r' ? [each] : WRAPS.has(each.name) ? runsOf(each, skip) : []));
}
const paraText = (para: Tag, skip?: string): string => runsOf(para, skip).map(runText).join('');

/** 본문의 문단을 차례로 모은다. 글상자 안의 문단은 넣지 않는다. */
function parasIn(from: Tag): Tag[] {
  return from.inside.flatMap((each) => (!isTag(each) ? [] : each.name === 'w:p' ? [each] : parasIn(each)));
}
/** 변경 내용을 모두 적용하거나(after) 모두 되돌린(before) 글 */
const allText = (from: Tag, side: Side): string => squeeze(parasIn(from).map((para) => paraText(para, side === 'after' ? 'w:del' : 'w:ins')).join('')).text;

/** 남아 있던 변경 내용을 모두 적용한 글. settle 이 잃은 것이 없는지 보려고 따로 읽는다. */
function settledText(from: Tag, inPara = false): string {
  return from.inside
    .map((each) => {
      if (!isTag(each) || GONE.test(each.name) || (each.name === 'w:tr' && isGone(child(each, 'w:trPr')))) return '';
      if (inPara) return each.name === 'w:r' ? runText(each) : WRAPS.has(each.name) || ADDED.test(each.name) ? settledText(each, true) : '';
      return settledText(each, each.name === 'w:p');
    })
    .join('');
}

// ── 짝 찾기 ────────────────────────────────────────────────

interface Block {
  node: Tag;
  /** 이 마디가 들어 있는 목록. 지운 문단은 여기에 끼운다. */
  home: Piece[];
  text: string;
}

/** 글이 있는 문단과 모든 표. 빈 문단은 줄을 띄운 것이라 견주지 않는다. */
function blocksIn(home: Piece[]): Block[] {
  return home.flatMap((node): Block[] => {
    if (!isTag(node)) return [];
    if (isShell(node)) return blocksIn(node.inside);
    if (node.name !== 'w:p' && node.name !== 'w:tbl') return [];
    const text = squeeze(node.name === 'w:p' ? paraText(node) : parasIn(node).map((para) => paraText(para)).join('\n')).text;
    // 빈 표는 칸의 모양으로 견준다.
    const known = text || (node.name === 'w:tbl' ? `\u0001${rowsOf(node).map(shapeOf).join('|')}` : '');
    return known ? [{ node, home, text: known }] : [];
  });
}

interface Rules<T> {
  text: (item: T) => string;
  /** 짝이 될 수 있는 닮은 정도. 종류가 달라 견줄 수 없으면 Infinity */
  least: (a: T, b: T) => number;
  /** 닮지 않아도 같은 자리에 같은 수로 남은 것을 짝지을지 */
  leftover: (before: T[], after: T[]) => boolean;
}

/** 차례가 바뀌지 않는 짝. 같은 것을 먼저 잇고, 그 사이에서 닮은 것을 찾는다. */
function pair<T>(before: T[], after: T[], { text, least, leftover }: Rules<T>): Map<T, T> {
  const pairs = new Map<T, T>();
  const codes = new Map<string, string>();
  const code = (item: T) => {
    const key = text(item);
    if (!codes.has(key)) codes.set(key, String.fromCharCode(codes.size + 1));
    return codes.get(key)!;
  };
  const same = matches(before.map(code).join(''), after.map(code).join('')) ?? [];
  const link = (a: T[], b: T[]) => {
    let [x, y] = [0, 0];
    for (const [i, j] of [...closest(a, b, text, least), [a.length, b.length]]) {
      const [left, right] = [a.slice(x, i), b.slice(y, j)];
      if (left.length && left.length === right.length && leftover(left, right)) left.forEach((each, k) => pairs.set(each, right[k]));
      if (i < a.length) pairs.set(a[i], b[j]);
      [x, y] = [i + 1, j + 1];
    }
  };
  let [x, y] = [0, 0];
  for (const [i, j, length] of [...same, [before.length, after.length, 0]]) {
    link(before.slice(x, i), after.slice(y, j));
    for (let k = 0; k < length; k++) pairs.set(before[i + k], after[j + k]);
    [x, y] = [i + length, j + length];
  }
  return pairs;
}

/** 닮은 정도의 합이 가장 큰, 엇갈리지 않는 짝 */
function closest<T>(before: T[], after: T[], text: (item: T) => string, least: Rules<T>['least']): [number, number][] {
  const [n, m] = [before.length, after.length];
  if (!n || !m) return [];
  const [a, b] = [before, after].map((items) => items.map((item) => pairsOf(text(item))));
  const like = (i: number, j: number) => {
    const found = likeness(a[i], b[j]);
    return found >= least(before[i], after[j]) ? found : 0;
  };
  const found: [number, number][] = [];
  if (n * m > ALL_PAIRS) {
    let next = 0;
    for (let i = 0; i < n; i++) {
      for (let j = next; j < Math.min(m, next + NEARBY); j++) {
        if (!like(i, j)) continue;
        found.push([i, j]);
        next = j + 1;
        break;
      }
    }
    return found;
  }
  const best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const likes = Array.from({ length: n }, () => new Float64Array(m));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      likes[i][j] = like(i, j);
      best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], likes[i][j] ? likes[i][j] + best[i + 1][j + 1] : 0);
    }
  }
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (likes[i][j] && best[i][j] === likes[i][j] + best[i + 1][j + 1]) found.push([i++, j++]);
    else if (best[i][j] === best[i + 1][j]) i++;
    else j++;
  }
  return found;
}

const isTable = ({ node }: Block): boolean => node.name === 'w:tbl';

/** 닮지는 않았지만 같은 자리에 하나씩 남은 문단이나 표가 고친 것인가 */
function isSwapped(before: Block, after: Block): boolean {
  if (!isTable(before)) return before.text.length <= SHORT && after.text.length <= SHORT;
  const shapes = new Set(rowsOf(before.node).map(shapeOf));
  return rowsOf(after.node).some((row) => shapes.has(shapeOf(row)));
}

const shapeOf = (row: Tag): string => cellsOf(row).map((cell) => attr(child(child(cell, 'w:tcPr'), 'w:gridSpan') ?? tag(''), 'w:val') ?? '1').join();

// ── 표시하기 ────────────────────────────────────────────────

/** 지운 문단에 남길 모양. 차례는 Word 가 정한 대로다. */
const KEPT_PARA = new Set(['w:pBdr', 'w:shd', 'w:tabs', 'w:wordWrap', 'w:autoSpaceDE', 'w:autoSpaceDN', 'w:snapToGrid', 'w:spacing', 'w:ind', 'w:contextualSpacing', 'w:jc']);
const KEPT_CELL = new Set(['w:tcW', 'w:gridSpan', 'w:vMerge', 'w:tcBorders', 'w:shd', 'w:tcMar', 'w:vAlign']);
const LOST_TABLE = new Set(['w:tblStyle', 'w:tblpPr', 'w:tblOverlap', 'w:tblLook']);
/** 문단들 사이에 끼어도 이어진 것으로 보는 마디 */
const THIN = /^w:(bookmarkStart|bookmarkEnd|proofErr|permStart|permEnd|commentRangeStart|commentRangeEnd)$/;

class Marker {
  count = 0;
  private id = 900_000;
  private date: string;
  /** 앞 문서의 스타일 → 이름이 같은 뒤 문서의 스타일 */
  private styles: Map<string, string>;
  private states = new Map<Tag, State>();
  private homes = new Set<Piece[]>();

  constructor(date: string, styles: Map<string, string>) {
    this.date = date;
    this.styles = styles;
  }

  run(before: Tag, after: Tag): void {
    this.blocks(before.inside, after.inside, false);
    for (const home of this.homes) this.markEnds(home);
  }

  private mark(state: State, ...inside: Piece[]): Tag {
    return tag(`w:${state}`, ` w:id="${this.id++}" w:author="N-Vkit" w:date="${this.date}"`, ...inside);
  }

  /** 이어진 글은 한 표시로 묶는다. */
  private push(list: Piece[], state: State, run: Tag): void {
    const last = list[list.length - 1];
    if (isTag(last) && last.name === `w:${state}`) last.inside.push(run);
    else list.push(this.mark(state, run));
  }

  private blocks(before: Piece[], after: Piece[], cell: boolean): void {
    const [old, now] = [blocksIn(before), blocksIn(after)];
    const pairs = pair(old, now, {
      text: ({ text }) => text,
      least: (a, b) => (isTable(a) !== isTable(b) ? Infinity : isTable(a) ? ALIKE_TABLE : ALIKE),
      leftover: (a, b) => a.every((each, i) => isTable(each) === isTable(b[i])) && (cell || (a.length === 1 && isSwapped(a[0], b[0]))),
    });
    let last: Block | undefined;
    this.inOrder(old, now, pairs, {
      gone: (block) => {
        const made = isTable(block) ? this.deadTable(block.node) : this.deadPara(block.node);
        const home = last?.home ?? now[0]?.home ?? after;
        const at = last ? home.indexOf(last.node) + 1 : now[0] ? home.indexOf(now[0].node) : home.findIndex((each) => isTag(each) && (each.name === 'w:p' || each.name === 'w:tbl'));
        // 표끼리 붙으면 Word 가 한 표로 잇는다.
        const beside = (each: Piece | undefined) => made.name === 'w:tbl' && isTag(each) && each.name === 'w:tbl';
        const gap = () => {
          const para = tag('w:p');
          this.states.set(para, 'del');
          return para;
        };
        home.splice(Math.max(0, at), 0, ...(beside(home[at - 1]) ? [gap()] : []), made, ...(beside(home[at]) ? [gap()] : []));
        if (made.name === 'w:p') this.states.set(made, 'del');
        this.homes.add(home);
        last = { node: made, home, text: '' };
        this.count++;
      },
      added: (block) => {
        if (isTable(block)) for (const row of rowsOf(block.node)) this.addRow(row);
        else {
          this.addPara(block.node);
          this.states.set(block.node, 'ins');
          this.homes.add(block.home);
        }
        last = block;
        this.count++;
      },
      both: (a, b) => {
        if (a.text !== b.text) {
          if (isTable(b)) this.table(a.node, b.node);
          else this.changePara(a.node, b.node);
        }
        last = b;
      },
    });
  }

  /** 뒤 문서의 차례로 돌되, 같은 자리에서는 지운 것을 넣은 것보다 앞에 둔다. */
  private inOrder<T>(before: T[], after: T[], pairs: Map<T, T>, { gone, added, both }: { gone: (a: T) => void; added: (b: T) => void; both: (a: T, b: T) => void }): void {
    let j = 0;
    const waiting: T[] = [];
    const flush = (to: number) => {
      for (const each of waiting.splice(0)) gone(each);
      while (j < to) added(after[j++]);
    };
    for (const a of before) {
      const b = pairs.get(a);
      if (!b) {
        waiting.push(a);
        continue;
      }
      flush(after.indexOf(b, j));
      both(a, b);
      j++;
    }
    flush(after.length);
  }

  private table(before: Tag, after: Tag): void {
    const [old, now] = [before, after].map(rowsOf);
    const homes = new Map(placed(after.inside, 'w:tr').map(({ node, home }) => [node, home]));
    const texts = new Map([...old, ...now].map((row) => [row, squeeze(cellsOf(row).map((cell) => parasIn(cell).map((para) => paraText(para)).join('')).join('|')).text]));
    const pairs = pair(old, now, {
      text: (row) => `${shapeOf(row)}|${texts.get(row)}`,
      least: (a, b) => (shapeOf(a) === shapeOf(b) ? ALIKE_ROW : Infinity),
      leftover: (a, b) => a.every((row, i) => shapeOf(row) === shapeOf(b[i])),
    });
    let last: Tag | undefined;
    this.inOrder(old, now, pairs, {
      gone: (row) => {
        const made = this.deadRow(row);
        const next = last ?? now[0];
        const home = (next && homes.get(next)) ?? after.inside;
        home.splice(next ? home.indexOf(next) + (last ? 1 : 0) : home.length, 0, made);
        homes.set(made, home);
        last = made;
        this.count++;
      },
      added: (row) => {
        this.addRow(row);
        last = row;
        this.count++;
      },
      both: (a, b) => {
        const cells = cellsOf(b);
        if (texts.get(a) !== texts.get(b)) cellsOf(a).forEach((cell, i) => this.blocks(cell.inside, cells[i].inside, true));
        last = b;
      },
    });
  }

  private changePara(before: Tag, after: Tag): void {
    const [old, now] = [paraText(before), paraText(after)];
    let changes: Change[] = edits(old, now);
    if (changes.length > 1 && likeness(pairsOf(old), pairsOf(now)) < REWRITTEN) changes = [{ removed: [0, old.length], added: [0, now.length] }];
    const fields = fieldsIn(after);
    changes = aroundFields(changes, fields.ranges);
    this.count += changes.length;
    /** 통째로 새로 넣은 필드. 되돌리면 글뿐 아니라 필드도 사라져야 한다. */
    const fresh = new Set(fields.runs.filter(({ range: [from, to] }) => from < to && changes.some(({ added }) => added[0] <= from && to <= added[1])).map(({ run }) => run));
    const cuts = [...new Set(changes.flatMap(({ added }) => added))].sort((a, b) => a - b);
    const waiting = changes.filter(({ removed: [from, to] }) => from < to).map(({ removed: [from, to], added: [at] }) => ({ at, text: old.slice(from, to) }));
    let at = 0;
    /** 필드 안에는 지운 글을 넣지 않는다. 필드를 새로 고치면 사라진다. */
    let depth = 0;
    let look: Tag | undefined;
    const removed = (list: Piece[], own?: Tag) => {
      while (!depth && waiting.length && waiting[0].at <= at) this.push(list, 'del', deadRun(waiting.shift()!.text, look ?? own));
    };
    const walk = (parent: Tag) => {
      const made: Piece[] = [];
      for (const each of parent.inside) {
        if (isTag(each) && WRAPS.has(each.name)) {
          removed(made);
          walk(each);
          made.push(each);
          continue;
        }
        if (!isTag(each) || each.name !== 'w:r') {
          made.push(each);
          continue;
        }
        const own = child(each, 'w:rPr');
        for (const part of splitRun(each, cuts.map((cut) => cut - at))) {
          removed(made, own);
          const { length } = runText(part);
          const isNew = length ? changes.some(({ added: [from, to] }) => at >= from && at < to) : fresh.has(each);
          if (isNew) this.push(made, 'ins', part);
          else made.push(part);
          at += length;
          if (length) look = own ?? tag('w:rPr');
          for (const mark of children(part, 'w:fldChar')) depth += fields.steps.get(mark) ?? 0;
        }
      }
      parent.inside = made;
    };
    walk(after);
    depth = 0;
    at = Infinity;
    removed(after.inside, child(child(after, 'w:pPr'), 'w:rPr'));
  }

  /** 문단의 글을 모두 새로 넣은 것으로 적는다. */
  private addPara(para: Tag): void {
    const wrap = (parent: Tag) => {
      const made: Piece[] = [];
      for (const each of parent.inside) {
        if (isTag(each) && each.name === 'w:r') this.push(made, 'ins', each);
        else {
          if (isTag(each) && WRAPS.has(each.name)) wrap(each);
          made.push(each);
        }
      }
      parent.inside = made;
    };
    wrap(para);
  }

  private addRow(row: Tag): void {
    for (const para of parasIn(row)) {
      this.addPara(para);
      this.markEnd(para, 'ins');
    }
    for (const each of [row, ...tablesIn(row).flatMap(rowsOf)]) this.markRow(each, 'ins');
  }

  private markRow(row: Tag, state: State): void {
    let properties = child(row, 'w:trPr');
    if (!properties) {
      properties = tag('w:trPr');
      const before = child(row, 'w:tblPrEx');
      row.inside.splice(before ? row.inside.indexOf(before) + 1 : 0, 0, properties);
    }
    properties.inside.push(this.mark(state));
  }

  private deadPara(para: Tag): Tag {
    const from = child(para, 'w:pPr');
    const style = from && child(from, 'w:pStyle');
    const known = style && this.styles.get(attr(style, 'w:val') ?? '');
    const kept = (from?.inside ?? []).filter((each): each is Tag => isTag(each) && KEPT_PARA.has(each.name)).map(copy);
    // 지운 문단에 번호가 붙으면 뒤 문단의 번호가 밀린다.
    const properties = tag('w:pPr', '', ...(known ? [tag('w:pStyle', ` w:val="${escape(known)}"`)] : []), tag('w:numPr', '', tag('w:ilvl', ' w:val="0"'), tag('w:numId', ' w:val="0"')), ...kept);
    const made = tag('w:p', '', properties);
    for (const run of runsOf(para).filter(runText)) {
      const look = child(run, 'w:rPr');
      const own = look && tag('w:rPr', '', ...look.inside.filter((each): each is Tag => isTag(each) && each.name !== 'w:rStyle').map(copy));
      this.push(made.inside, 'del', deadRun(runText(run), own));
    }
    return made;
  }

  private deadRow(row: Tag): Tag {
    const height = child(child(row, 'w:trPr'), 'w:trHeight');
    const made = tag('w:tr', '', tag('w:trPr', '', ...(height ? [copy(height)] : [])));
    for (const cell of cellsOf(row)) {
      const look = (child(cell, 'w:tcPr')?.inside ?? []).filter((each): each is Tag => isTag(each) && KEPT_CELL.has(each.name)).map(copy);
      const inside = cell.inside.flatMap((each) => (!isTag(each) ? [] : each.name === 'w:tbl' ? [this.deadTable(each)] : each.name === 'w:p' ? [this.deadPara(each)] : parasIn(each).map((para) => this.deadPara(para))));
      for (const each of inside) if (each.name === 'w:p') this.markEnd(each, 'del');
      made.inside.push(tag('w:tc', '', tag('w:tcPr', '', ...look), ...(inside.length ? inside : [tag('w:p')])));
    }
    this.markRow(made, 'del');
    return made;
  }

  private deadTable(table: Tag): Tag {
    const properties = (child(table, 'w:tblPr')?.inside ?? []).filter((each): each is Tag => isTag(each) && !LOST_TABLE.has(each.name)).map(copy);
    const grid = child(table, 'w:tblGrid');
    return tag('w:tbl', '', tag('w:tblPr', '', ...properties), grid ? copy(grid) : tag('w:tblGrid'), ...rowsOf(table).map((row) => this.deadRow(row)));
  }

  /** 문단 끝을 넣거나 지운 것으로 적는다. */
  private markEnd(para: Tag, state: State): void {
    let properties = child(para, 'w:pPr');
    if (!properties) para.inside.unshift((properties = tag('w:pPr')));
    let look = child(properties, 'w:rPr');
    if (!look) {
      look = tag('w:rPr');
      const next = properties.inside.findIndex((each) => isTag(each) && (each.name === 'w:sectPr' || each.name === 'w:pPrChange'));
      properties.inside.splice(next < 0 ? properties.inside.length : next, 0, look);
    }
    look.inside.unshift(this.mark(state));
  }

  /**
   * 넣거나 지운 문단의 끝을 적는다. 마지막 문단은 이을 뒤 문단이 없어 끝을 지울 수 없으므로,
   * 맨 끝에 몰린 문단들은 한 칸씩 당겨 앞 문단의 끝에 적는다.
   */
  private markEnds(home: Piece[]): void {
    const items = home.filter((each): each is Tag => isTag(each) && !THIN.test(each.name) && !/^w:(sectPr|tcPr)$/.test(each.name));
    let from = items.length;
    while (from > 0 && this.states.has(items[from - 1])) from--;
    const before = items[from - 1];
    const shifts = from < items.length && before?.name === 'w:p' && !child(child(before, 'w:pPr'), 'w:sectPr');
    items.forEach((para, i) => {
      const state = this.states.get(para);
      if (!state || (shifts && i >= from)) return;
      this.markEnd(para, state);
    });
    if (!shifts) return;
    // 합쳐진 문단은 뒤 문단의 모양을 따르므로, 끝에 남는 지운 문단은 앞 문단과 같은 모양이어야 한다.
    const end = items[items.length - 1];
    if (this.states.get(end) === 'del') {
      const look = child(before, 'w:pPr');
      end.inside = [...(look ? [copy(look)] : []), ...end.inside.filter((each) => !isTag(each) || each.name !== 'w:pPr')];
    }
    items.slice(from).forEach((para, i) => this.markEnd(items[from - 1 + i], this.states.get(para)!));
  }
}

interface Change {
  removed: Range;
  added: Range;
}

/** 문단 안에서 시작하고 끝나는 필드의 글 자리. 목차처럼 여러 문단에 걸친 필드의 끝은 세지 않는다. */
function fieldsIn(para: Tag): { ranges: Range[]; steps: Map<Tag, number>; runs: { range: Range; run: Tag }[] } {
  const ranges: Range[] = [];
  const runs: { range: Range; run: Tag }[] = [];
  const steps = new Map<Tag, number>();
  const open: { mark: Tag; at: number; nth: number }[] = [];
  let at = 0;
  const all = runsOf(para);
  for (const [nth, run] of all.entries()) {
    for (const part of run.inside) {
      if (!isTag(part)) continue;
      at += written(part).length;
      if (part.name !== 'w:fldChar') continue;
      const kind = attr(part, 'w:fldCharType');
      if (kind === 'begin') open.push({ mark: part, at, nth });
      if (kind !== 'end' || !open.length) continue;
      const begun = open.pop()!;
      steps.set(begun.mark, 1).set(part, -1);
      ranges.push([begun.at, at]);
      for (const each of all.slice(begun.nth, nth + 1)) runs.push({ range: [begun.at, at], run: each });
    }
  }
  return { ranges, steps, runs };
}

/** 필드 가운데에서 글을 지웠으면, 지운 글을 놓을 자리가 없으므로 그 필드의 글을 통째로 바꾼 것으로 넓힌다. */
function aroundFields(changes: Change[], fields: Range[]): Change[] {
  let made = changes;
  for (const [from, to] of [...fields].sort((a, b) => b[1] - b[0] - (a[1] - a[0]))) {
    if (!made.some(({ removed, added }) => removed[0] < removed[1] && added[0] > from && added[0] < to)) continue;
    const touched = made.filter(({ added }) => added[1] >= from && added[0] <= to);
    const [first, last] = [touched[0], touched[touched.length - 1]];
    const [start, end] = [Math.min(from, first.added[0]), Math.max(to, last.added[1])];
    const whole: Change = { removed: [first.removed[0] - (first.added[0] - start), last.removed[1] + (end - last.added[1])], added: [start, end] };
    made = made.flatMap((each) => (each === first ? [whole] : touched.includes(each) ? [] : [each]));
  }
  return made;
}

const tablesIn = (from: Tag): Tag[] => from.inside.flatMap((each) => (!isTag(each) ? [] : each.name === 'w:tbl' ? [each, ...tablesIn(each)] : tablesIn(each)));

function deadRun(text: string, look: Tag | undefined): Tag {
  const parts = text.split(/([\t\n])/).filter(Boolean);
  return tag('w:r', '', ...(look?.inside.length ? [copy(look)].map(withoutMarks) : []), ...parts.map((part) => (part === '\t' ? tag('w:tab') : part === '\n' ? tag('w:br') : tag('w:delText', ' xml:space="preserve"', escape(part)))));
}

/** 문단 끝의 모양을 글에 쓸 때, 넣거나 지웠다는 표시는 뺀다. */
const withoutMarks = (look: Tag): Tag => ({ ...look, inside: look.inside.filter((each) => !isTag(each) || !/^w:(ins|del)$/.test(each.name)) });

/** 글자 수로 센 자리에서 나눈다. 모양은 그대로 따라간다. */
function splitRun(run: Tag, cuts: number[]): Tag[] {
  const { length } = runText(run);
  const inside = cuts.filter((cut) => cut > 0 && cut < length);
  if (!inside.length) return [run];
  const look = child(run, 'w:rPr');
  const start = () => tag('w:r', run.attrs, ...(look ? [copy(look)] : []));
  const made = [start()];
  let at = 0;
  for (const part of run.inside) {
    if (part === look) continue;
    const text = written(part);
    let from = 0;
    for (const cut of inside) {
      if (cut < at || cut >= at + text.length) continue;
      if (cut > at) made[made.length - 1].inside.push(tag('w:t', ' xml:space="preserve"', escape(text.slice(from, cut - at))));
      made.push(start());
      from = cut - at;
    }
    made[made.length - 1].inside.push(from ? tag('w:t', ' xml:space="preserve"', escape(text.slice(from))) : part);
    at += text.length;
  }
  return made;
}

// ── 파일 ────────────────────────────────────────────────

interface Opened {
  zip: JSZip;
  head: string;
  root: Tag;
  body: Tag;
  /** 스타일의 번호 → 이름 */
  styles: Map<string, string>;
  tracked: boolean;
}

const isOn = (value: string | undefined): boolean => value !== undefined && !['0', 'false', 'off'].includes(value);

async function open(data: ArrayBuffer): Promise<Opened> {
  const zip = await JSZip.loadAsync(data);
  const read = async (name: string) => {
    const xml = await zip.file(name)?.async('string');
    return xml ? readTree(xml) : undefined;
  };
  const { head, root } = (await read(DOCUMENT))!;
  if (attr(root, 'xmlns:w') !== MAIN) throw new NoRedline('마크업 버전을 만들 수 없는 형식의 Word 문서');
  const locked = child((await read('word/settings.xml'))?.root, 'w:documentProtection');
  if (locked && isOn(attr(locked, 'w:enforcement'))) throw new NoRedline('편집을 제한해 둔 Word 문서라 다루지 않음');
  const body = child(root, 'w:body')!;
  const text = squeeze(settledText(body)).text;
  const tracked = settle(body);
  if (allText(body, 'after') !== text) throw new Error('변경 내용을 적용하다가 글을 잃음');
  const known = (await read('word/styles.xml'))?.root;
  const styles = new Map((known ? children(known, 'w:style') : []).map((style) => [attr(style, 'w:styleId') ?? '', attr(child(style, 'w:name') ?? tag(''), 'w:val') ?? '']));
  return { zip, head, root, body, styles, tracked };
}

/** 글로 견주지 못하는 수식과 덧말의 글, 그리고 글꼴의 번호로 적은 기호 */
const signs = (from: Tag, inRuby = false): string =>
  from.inside.map((each) => (!isTag(each) || each.name === 'mc:Fallback' ? '' : each.name === 'm:t' || (inRuby && each.name === 'w:t') ? textIn(each) : each.name === 'w:sym' ? `[${attr(each, 'w:font')} ${attr(each, 'w:char')}]` : signs(each, inRuby || each.name === 'w:ruby'))).join('');

/** 본문에 적지 못한 데에서 글이 달라진 곳 */
async function elsewhere(before: Opened, after: Opened): Promise<string[]> {
  const textOf = async ({ zip }: Opened, names: RegExp) => {
    const parts = await Promise.all(Object.keys(zip.files).filter((name) => names.test(name)).sort().map((name) => zip.file(name)!.async('string')));
    return [...new Set(parts.map((xml) => allText(readTree(xml).root, 'after')).filter(Boolean))].sort().join('\n');
  };
  const boxes = ({ body }: Opened) => {
    const find = (from: Tag): Tag[] => from.inside.flatMap((each) => (!isTag(each) || each.name === 'mc:Fallback' ? [] : each.name === 'w:txbxContent' ? [each] : find(each)));
    return find(body).map((box) => allText(box, 'after')).join('\n');
  };
  const places: [string, RegExp][] = [
    ['머리말이나 꼬리말', /^word\/(?:header|footer)\d*\.xml$/],
    ['각주나 미주', /^word\/(?:footnotes|endnotes)\.xml$/],
  ];
  const found: string[] = [];
  for (const [name, names] of places) if ((await textOf(before, names)) !== (await textOf(after, names))) found.push(name);
  if (boxes(before) !== boxes(after)) found.push('글상자');
  if (signs(before.body) !== signs(after.body)) found.push('수식이나 기호, 덧말');
  return found;
}

/** 뒤 문서를 바탕으로, 앞 문서와 달라진 글을 Word 의 변경 내용으로 적은 새 파일을 만든다. date 는 표시에 적을 때 */
export async function redline(before: ArrayBuffer, after: ArrayBuffer, date: string): Promise<Redline> {
  const [old, now] = [await open(before), await open(after)];
  const wanted = { before: allText(old.body, 'after'), after: allText(now.body, 'after') };
  const places = await elsewhere(old, now);
  const names = new Map([...now.styles].map(([id, name]) => [name, id]));
  const styles = new Map([...old.styles].flatMap(([id, name]) => (names.has(name) ? [[id, names.get(name)!]] : [])));
  const marker = new Marker(date, styles);
  marker.run(old.body, now.body);
  // 모두 적용하면 뒤 문서, 모두 되돌리면 앞 문서가 되어야 한다. 아니면 믿을 수 없는 파일이다.
  for (const side of ['before', 'after'] as const) if (allText(now.body, side) !== wanted[side]) throw new Error(`마크업의 ${side} 글이 원본과 다름`);
  if (!marker.count) throw new NoRedline(places.length ? `본문에는 바뀐 글이 없음. ${places.join(', ')}만 다름` : '본문에 바뀐 글이 없음');
  now.zip.file(DOCUMENT, now.head + writeTree(now.root));
  const notes = [
    ...(places.length ? [`${places.join(', ')}의 글도 다르지만 표시하지 못함`] : []),
    ...(old.tracked || now.tracked ? ['원본에 남아 있던 변경 내용은 모두 적용한 것으로 봄'] : []),
    ...(Object.keys(now.zip.files).some((name) => name.startsWith('_xmlsignatures/')) ? ['원본의 전자 서명은 새 파일에서 유효하지 않음'] : []),
  ];
  return { data: await now.zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }), count: marker.count, notes };
}
