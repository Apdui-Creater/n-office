import type { Mark, Node } from 'prosemirror-model';
import { EditorState, type Plugin, type Transaction } from 'prosemirror-state';

/** 부품에서 고친 것을 수정내역으로 바꿔 적는 플러그인의 이름 */
const TRACKING = 'dve-track-changes$';

type Format = { revision?: { kind: string }; insertion?: unknown };
const formatOf = (node: Node | null): Format => (typeof node?.attrs.format === 'string' ? JSON.parse(node.attrs.format) : {});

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
        if (now.revision?.kind === 'delete' && !now.insertion && before.revision?.kind === 'insert') inside.push({ at, format: JSON.stringify({ ...now, insertion: before.revision }) });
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

const fixed = new WeakSet<Plugin>();

/** 본문과 머리말의 편집 칸은 부품이 저마다 만들므로, 칸을 만드는 곳에서 고친다. 되돌리기는 지운 것과 함께 한 번에 된다. */
export function keepInsertions(): void {
  const { create } = EditorState;
  if ((create as { kept?: true }).kept) return;
  EditorState.create = Object.assign(
    function (this: typeof EditorState, config: Parameters<typeof create>[0]) {
      for (const plugin of config.plugins ?? []) {
        const { spec } = plugin;
        const pass = spec.appendTransaction;
        if ((plugin as unknown as { key: string }).key !== TRACKING || !pass || fixed.has(plugin)) continue;
        fixed.add(plugin);
        spec.appendTransaction = function (...given) {
          const change = pass.apply(this, given);
          return change && keepInsertion(change);
        };
      }
      return create.call(this, config);
    },
    { kept: true as const },
  );
}
