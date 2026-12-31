import { Mark, type Node } from 'prosemirror-model';
import { EditorState, Plugin, type Selection, type Transaction } from 'prosemirror-state';
import { Mapping } from 'prosemirror-transform';
import * as views from 'prosemirror-view';
import type { EditorView } from 'prosemirror-view';

/** 부품에서 고친 것을 수정내역으로 바꿔 적는 플러그인의 이름 */
const TRACKING = 'dve-track-changes$';

type Format = { revision?: { kind: string; move?: unknown }; insertion?: unknown };
const formatOf = (node: Node | null): Format => (typeof node?.attrs.format === 'string' ? JSON.parse(node.attrs.format) : {});

/** 부품이 스스로 덧붙인 고침이라는 표시. 수정내역으로 적지 않는다. */
const DERIVED = 'dve-derived';

/**
 * 남이 넣은 글을 [변경 기록]을 켠 채 지우면, 부품은 그 글에 "넣음"과 "지움"을 함께 표시한다. 그런데 저장할 때는 "넣음"만 적어,
 * 화면에서 지운 글이 파일에는 지우지 않은 것으로 남는다. 파일을 열 때 쓰는 모양("지움"과, 글자 속성에 든 먼저의 "넣음")으로 바꾼다.
 */
export function keepInsertion(change: Transaction): Transaction {
  const { insertion, deletion, runProperties } = change.doc.type.schema.marks;
  // 줄 나눔과 그림은 표시가 아니라 제 속성(format)에 적힌다.
  const inside: { at: number; format: string }[] = [];
  const found: { from: number; to: number; added: Mark; props: Mark | undefined }[] = [];
  change.steps.forEach((step, index) => {
    const { stepType, from, to, mark } = step.toJSON();
    if (stepType !== 'addMark' || mark.type !== deletion.name) return;
    const later = change.mapping.slice(index + 1);
    const [start, end] = [later.map(from, 1), later.map(to, -1)];
    if (start >= end) return;
    change.doc.nodesBetween(start, end, (node, at) => {
      if (node.isLeaf && !node.isText) {
        const [now, before] = [formatOf(node), formatOf(change.docs[index].nodeAt(from + at - start))];
        if (now.revision?.kind === 'delete' && !now.insertion && /^(insert|moveTo)$/.test(before.revision?.kind ?? '')) {
          const { move: _move, ...added } = before.revision!;
          inside.push({ at, format: JSON.stringify({ ...now, insertion: { ...added, kind: 'insert' } }) });
        }
      }
      const added = node.isText && deletion.isInSet(node.marks) && insertion.isInSet(node.marks);
      if (added) found.push({ from: at, to: at + node.nodeSize, added, props: runProperties.isInSet(node.marks) });
    });
  });
  for (const { at, format } of inside) change.setNodeAttribute(at, 'format', format);
  for (const { from, to, added, props } of found) {
    const { author, id, date, dateUtc } = added.attrs;
    // 옮겨 온 글을 지운 것도 넣은 글을 지운 것으로 적는다. 파일에서 둘을 겹쳐 읽는 것은 이것뿐이다.
    const earlier = { kind: 'insert', author: String(author ?? ''), id: String(id ?? ''), ...(date && { date }), ...(dateUtc && { dateUtc }) };
    change.removeMark(from, to, insertion).addMark(from, to, runProperties.create({ props: { ...props?.attrs.props, insertion: earlier } }));
  }
  return change;
}

/**
 * 남이 넣은 글을 잘라 다른 곳에 붙이면 부품은 "옮김"으로 적는데, 저장할 때 먼저의 "넣음"이 빠져 버려도 그 글이 남는다.
 * 파일에서 겹쳐 적을 수 있는 "지움"과 "넣음"으로 바꾼다. 옮긴 것 하나의 양쪽을 함께 바꿔야 짝이 어긋나지 않는다.
 */
export function plainMoves(change: Transaction): Transaction {
  const { insertion, deletion, runProperties } = change.doc.type.schema.marks;
  const moving = change.steps.some((step) => {
    const { stepType, mark, attr, value } = step.toJSON();
    return stepType === 'addMark' ? !!mark.attrs?.move : stepType === 'attr' && attr === 'format' && /"move"/.test(String(value));
  });
  if (!moving) return change;
  const pieces: { at: number; end: number; name: string; mark?: Mark; format?: Format; mixed: boolean }[] = [];
  change.doc.descendants((node, at) => {
    if (!node.isLeaf) return;
    const format = node.isText ? {} : formatOf(node);
    const mark = deletion.isInSet(node.marks) ?? insertion.isInSet(node.marks);
    const move = format.revision?.move ?? (mark?.attrs.move && JSON.parse(mark.attrs.move));
    if (!move) return;
    const earlier = node.isText ? runProperties.isInSet(node.marks)?.attrs.props?.insertion : format.insertion;
    pieces.push({ at, end: at + node.nodeSize, name: move.name, ...(node.isText ? { mark } : { format }), mixed: !!earlier });
  });
  const mixed = new Set(pieces.filter((piece) => piece.mixed).map(({ name }) => name));
  for (const { at, end, name, mark, format } of pieces) {
    if (!mixed.has(name)) continue;
    if (mark) change.addMark(at, end, mark.type.create({ ...mark.attrs, move: null }));
    if (format?.revision) {
      const { move: _move, ...revision } = format.revision;
      change.setNodeAttribute(at, 'format', JSON.stringify({ ...format, revision: { ...revision, kind: revision.kind === 'moveFrom' ? 'delete' : 'insert' } }));
    }
  }
  return change;
}

/**
 * Backspace 로 지우면 부품이 지운 글자를 되살려 "지움"을 달면서 커서를 그 뒤에 두어, 다음 Backspace 가 같은 글자를 또 지운다.
 * Word 처럼 지운 글의 앞에 둔다. 글을 넣는 고침은 커서가 넣은 글의 뒤에 있어야 하므로 두고 본다.
 */
export function stepBack(change: Transaction, given: readonly Transaction[], was: Selection, now: Selection): Transaction {
  if (!was.empty || !now.empty || now.from >= was.from) return change;
  if (given.some(({ steps }) => steps.some((step) => step.toJSON().slice))) return change;
  const kind = now.constructor as unknown as { near(at: unknown, side: number): Selection };
  return change.setSelection(kind.near(change.doc.resolve(now.from), -1));
}

/** 형식 선언에는 없지만 밖으로 내놓은 함수 */
export const endComposition = (views as unknown as { __endComposition(view: EditorView): void }).__endComposition;

/** 조합이 끝났다고 알린 뒤 편집 칸이 화면의 글을 마저 읽는 데 걸리는 시간(20ms)보다 조금 길게 */
const COMPOSED = 24;

/** Shift, Ctrl, Alt, Pause, Caps Lock, 한/영, 한자, Windows 키 */
const HELPERS = new Set([16, 17, 18, 19, 20, 21, 25, 91, 92]);

/** 그 자리의 앞(-1)이나 뒤(1)에 있는 한 글자. 문단의 끝이면 없다. */
function beside(doc: Node, at: number, side: 1 | -1): { text: string; marks: readonly Mark[] } | undefined {
  const { parent, parentOffset } = doc.resolve(at);
  const { node, offset } = side > 0 ? parent.childAfter(parentOffset) : parent.childBefore(parentOffset);
  return node?.isText ? { text: node.text![parentOffset - offset - (side > 0 ? 0 : 1)], marks: node.marks } : undefined;
}

/**
 * 조합하며 여러 번 바꿔 쓴 것("ㅎ", "하", "한")을 한 번에 바꾼 것으로 모은다. 따로 넘기면 부품이 조합하던 글자를 모두 남긴다.
 * 바뀐 범위는 단계마다의 자리 표로 구한다. 문서를 통째로 견주면 문단의 속성만 달라도 그 문단을 모두 바꾼 것이 된다.
 */
export function merged(given: readonly Transaction[], was: EditorState, now: EditorState): Transaction | undefined {
  const all = new Mapping(given.flatMap(({ mapping }) => mapping.maps));
  let [start, end] = [Infinity, -Infinity];
  all.maps.forEach((map, index) => {
    const later = all.slice(index + 1);
    map.forEach((_from, _to, from, to) => ([start, end] = [Math.min(start, later.map(from, -1)), Math.max(end, later.map(to, 1))]));
  });
  if (start > end) return;
  const back = all.invert();
  let [from, to] = [back.map(start, -1), back.map(end, 1)];
  // 편집 칸은 글자 하나가 바뀌어도 이어진 글을 통째로 다시 적는다. 그대로인 앞뒤는 뺀다.
  const same = (at: number, next: number, side: 1 | -1) => {
    const [old, made] = [beside(was.doc, at, side), beside(now.doc, next, side)];
    return !!old && !!made && old.text === made.text && Mark.sameSet(old.marks, made.marks);
  };
  while (to > from && end > start && same(from, start, 1)) (from++, start++);
  while (to > from && end > start && same(to, end, -1)) (to--, end--);
  const change = was.tr.replace(from, to, now.doc.slice(start, end));
  return change.doc.eq(now.doc) ? change : undefined;
}

/**
 * 표시가 달린 글 안에서 한글을 조합하면, 편집 칸이 화면에서 그 글을 통째로 다시 읽으면서 "넣음"과 "지움" 같은 표시를 잃는다.
 * 그대로인 앞뒤의 글에는 있던 표시를 되돌려 놓고, 새 글자는 앞뒤가 같은 표시일 때 그것을 따른다.
 */
export function keepMarks(given: readonly Transaction[], now: EditorState, composing = false): Transaction | undefined {
  const change = now.tr;
  given.forEach((one, order) => {
    // 확정하자마자 친 빈칸이나 마침표에는 조합이라는 표시가 없다.
    if ((!composing && one.getMeta('composition') === undefined) || one.getMeta('history$')) return;
    one.steps.forEach((step, index) => {
      const { stepType, from, to } = step.toJSON();
      const old = one.docs[index];
      if (stepType !== 'replace' || from === to || !old.resolve(from).sameParent(old.resolve(to))) return;
      const made = one.docs[index + 1] ?? one.doc;
      const end = step.getMap().map(to, 1);
      const [text, next] = [old.textBetween(from, to, '', '\ufffc'), made.textBetween(from, end, '', '\ufffc')];
      // 글자와 자리의 수가 같을 때만(글과 한 칸짜리 것만 있을 때) 견준다.
      if (text.length !== to - from || next.length !== end - from) return;
      const most = Math.min(text.length, next.length);
      let head = 0;
      while (head < most && text[head] === next[head]) head++;
      let tail = 0;
      while (tail < most - head && text.at(-1 - tail) === next.at(-1 - tail)) tail++;
      if (!head && !tail) return;
      const later = (at: number) => given.slice(order + 1).reduce((pos, { mapping }) => mapping.map(pos), one.mapping.slice(index + 1).map(at));
      const put = (at: number, size: number, marks: readonly Mark[]) => {
        const start = later(at);
        const node = change.doc.nodeAt(start);
        if (!node?.isText || Mark.sameSet(node.marks, marks)) return;
        change.removeMark(start, start + size);
        for (const mark of marks) change.addMark(start, start + size, mark);
      };
      const copy = (start: number, size: number, by: number) =>
        old.nodesBetween(start, start + size, (node, at) => {
          if (!node.isText) return;
          const [first, last] = [Math.max(start, at), Math.min(start + size, at + node.nodeSize)];
          put(first + by, last - first, node.marks);
        });
      if (head) copy(from, head, 0);
      if (tail) copy(to - tail, tail, end - to);
      const [left, right] = [old.nodeAt(from + head - 1), old.nodeAt(to - tail)];
      const fresh = next.length - head - tail;
      if (fresh && head && tail && left?.isText && right?.isText && Mark.sameSet(left.marks, right.marks)) put(from + head, fresh, left.marks);
    });
  });
  return change.docChanged ? change : undefined;
}

type Append = NonNullable<Plugin['spec']['appendTransaction']>;

/**
 * 부품의 추적 플러그인을 감싼다. 한글을 조합하는 동안 "넣음"을 달면 화면의 글 칸이 나뉘어, 편집 칸이 문단 전체를 새로 쓴 것으로 읽는다.
 * 그래서 조합하는 동안의 고침은 모아 두었다가 끝나면 한꺼번에 적게 한다. 모은 것과 같은 묶음이라 되돌리기는 함께 된다.
 */
function wrap(tracking: Plugin): Plugin {
  const pass = tracking.spec.appendTransaction!;
  let composing = false;
  let held: { given: Transaction[]; was: EditorState } | undefined;
  const append: Append = function (this: unknown, given, was, now) {
    if (composing || held) {
      held ??= { given: [], was };
      held.given.push(...given);
      if (composing) return null;
      // 조합하다 모두 지웠거나 되돌렸으면 적을 것이 없다.
      if (held.was.doc.eq(now.doc) || held.given.some((one) => one.getMeta('history$'))) {
        held = undefined;
        return null;
      }
      const whole = merged(held.given, held.was, now);
      given = whole ? [whole] : held.given;
      was = held.was;
      held = undefined;
    }
    const change = pass.call(tracking, given, was, now);
    return change && stepBack(plainMoves(keepInsertion(change)), given, was.selection, now.selection);
  };
  tracking.spec.appendTransaction = append;
  let timer = 0;
  /** 모은 것을 적는다. */
  const finish = (view: EditorView) => {
    clearTimeout(timer);
    if (!composing) return;
    endComposition(view); // 화면의 글을 마저 읽게 한다.
    composing = false;
    if (held && !view.isDestroyed) view.dispatch(view.state.tr);
  };
  return new Plugin({
    appendTransaction(given, _was, now) {
      const change = keepMarks(given, now, composing);
      // 부품이 이것을 서식을 바꾼 것으로 기록하지 않게 한다.
      if (change) held?.given.push(change.setMeta(DERIVED, true));
      return change;
    },
    props: {
      handleDOMEvents: {
        compositionstart() {
          clearTimeout(timer);
          composing = true;
        },
        compositionend(view) {
          clearTimeout(timer);
          timer = window.setTimeout(finish, COMPOSED, view);
        },
        // 이어서 누른 Enter 나 Ctrl+Z 가 모으는 중에 끼어들지 않게 먼저 적는다. 입력기가 받은 키는 229 로 온다.
        // "있"처럼 조합하는 중에 누르는 Shift 나 [한/영]은 조합을 끝내는 키가 아니다.
        keydown(view, { keyCode }) {
          if (keyCode !== 229 && !HELPERS.has(keyCode)) finish(view);
        },
        mousedown: finish,
      },
    },
  });
}

const fixed = new WeakSet<Plugin>();

/** 본문과 머리말의 편집 칸은 부품이 저마다 만들므로, 칸을 만드는 곳에서 고친다. */
export function keepInsertions(): void {
  const { create } = EditorState;
  if ((create as { kept?: true }).kept) return;
  EditorState.create = Object.assign(
    function (this: typeof EditorState, config: Parameters<typeof create>[0]) {
      const tracking = config.plugins?.find((plugin) => (plugin as unknown as { key: string }).key === TRACKING && plugin.spec.appendTransaction && !fixed.has(plugin));
      if (!tracking) return create.call(this, config);
      fixed.add(tracking);
      return create.call(this, { ...config, plugins: [...config.plugins!, wrap(tracking)] });
    },
    { kept: true as const },
  );
}

/** [변경 기록]을 켠 것까지 되돌리기로 풀리면, 모르는 사이에 기록하지 않고 고치게 된다. 켜고 끄는 것은 되돌리기에 넣지 않는다. */
export function keepRecording(view: EditorView): void {
  const pass = view.props.dispatchTransaction!;
  view.setProps({
    dispatchTransaction(change) {
      const steps = change.steps.map((step) => step.toJSON());
      if (steps.length && steps.every(({ stepType, attr }) => stepType === 'docAttr' && attr === 'trackChanges')) change.setMeta('addToHistory', false);
      pass.call(view, change);
    },
  });
}
