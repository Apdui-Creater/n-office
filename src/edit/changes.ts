import type { Node } from 'prosemirror-model';
import type { EditorView } from 'prosemirror-view';
import { acceptAllChanges, acceptRevisionRange, collectRevisionRanges, rejectAllChanges, rejectRevisionRange, type RevisionRange } from 'ooxml-core/docx/ui';
import { button, element } from '../dom.ts';
import { drawIcons } from '../icons.ts';
import { prefs, savePrefs } from '../prefs.ts';
import { groupRanges, inOrder, whenOf } from './tracks.ts';

/** 목록의 한 줄. 지우고 그 자리에 새로 적은 것은 하나로 묶는다. */
export interface Change {
  ranges: RevisionRange[];
  kind: string;
  author: string;
  /** "2026-12-01 10:00". 모르면 빈 글 */
  when: string;
  removed: string;
  added: string;
  /** 지운 글이 다른 사람의 "넣음"이었으면 그 사람 */
  from?: string;
}

const KINDS: Record<RevisionRange['kind'], string> = {
  insert: '넣음', delete: '지움', formatChange: '글자 모양', paragraphChange: '문단 모양', numberingChange: '번호 모양', paragraphMark: '문단 나눔', sectionChange: '페이지 모양', tableChange: '표 모양', cellInsert: '칸 넣음', cellDelete: '칸 지움', cellMerge: '칸 합침',
};

/** 속성 안에서 그 번호의 수정내역을 찾는다. */
function stampIn(value: unknown, id: string, depth = 0): { date?: unknown; dateUtc?: unknown } | undefined {
  if (!value || typeof value !== 'object' || depth > 4) return undefined;
  const found = value as { id?: unknown; date?: unknown; dateUtc?: unknown };
  if (String(found.id) === id && (found.date || found.dateUtc)) return found;
  for (const each of Object.values(value)) {
    const inside = stampIn(each, id, depth + 1);
    if (inside) return inside;
  }
  return undefined;
}

function stampOf(doc: Node, { id, from, to, tablePos, paragraphPos }: RevisionRange): string {
  let found: { date?: unknown; dateUtc?: unknown } | undefined;
  const start = Math.max(0, tablePos ?? paragraphPos ?? from - 1);
  doc.nodesBetween(start, Math.min(doc.content.size, Math.max(to, start + 1)), (node) => {
    if (found) return false;
    found = node.marks.map(({ attrs }) => stampIn(attrs, id)).find(Boolean) ?? stampIn(node.attrs, id);
    return !found;
  });
  return whenOf(found ?? {});
}

/** 그 자리의 지운 글을 먼저 넣은 사람들 */
function ownersIn(doc: Node, from: number, to: number): string[] {
  const found: string[] = [];
  doc.nodesBetween(from, to, (node) => {
    const author = node.marks.map(({ attrs }) => attrs.props?.insertion?.author).find(Boolean);
    if (author) found.push(String(author));
  });
  return found;
}

export function listChanges(doc: Node): Change[] {
  return groupRanges(collectRevisionRanges(doc)).map((ranges) => {
    const [first] = ranges;
    // 글자마다 따로 적힌 것은 붙이고, 문단이 바뀌면 띄운다.
    const written = (kind: RevisionRange['kind']) => ranges.filter((range) => range.kind === kind).map(({ from, to }, i, all) => (i && from !== all[i - 1].to ? ' ' : '') + doc.textBetween(from, to, ' ', ' ')).join('').trim();
    const [removed, added] = [written('delete'), written('insert')];
    const kinds = new Set(ranges.map((range) => range.kind));
    const kind = first.move ? (first.kind === 'delete' ? '옮겨 감' : '옮겨 옴') : first.rowPos !== undefined ? `표의 줄 ${KINDS[first.kind]}` : kinds.has('delete') && kinds.has('insert') ? '바꿈' : KINDS[kinds.has('insert') ? 'insert' : kinds.has('delete') ? 'delete' : first.kind];
    const blank = (kind: RevisionRange['kind']) => ranges.some((range) => range.kind === kind && range.to > range.from);
    // 띄어쓰기나 탭만 바뀌었으면 빈 줄로 보인다. 문단 나눔은 그 문단의 글을 적으면 글이 바뀐 것으로 읽힌다.
    const nothing = kinds.size === 1 && first.kind === 'paragraphMark' ? '(문단 사이의 줄 바꿈)' : (blank('insert') || blank('delete')) && !removed && !added ? '(빈칸이나 탭)' : '';
    const owners = new Set(ranges.filter((range) => range.kind === 'delete').flatMap(({ from, to }) => ownersIn(doc, from, to)));
    const plain = nothing || (removed || added ? '' : doc.textBetween(Math.max(0, first.paragraphPos ?? first.from), Math.max(...ranges.map(({ to }) => to)), ' ', ' ').trim());
    return { ranges, kind, author: first.author || '이름 없음', when: stampOf(doc, first), removed, added: added || plain, ...(owners.size && { from: [...owners].join(', ') }) };
  });
}

/** 한 줄에 묶인 것을 한꺼번에 적용하거나 되돌린다. 되돌리기도 한 번에 되게 한 번의 고침으로 모은다. */
export function settle(view: EditorView, { ranges }: Change, accept: boolean): void {
  const act = accept ? acceptRevisionRange : rejectRevisionRange;
  if (ranges.length === 1) return act(view, ranges[0]);
  let { state } = view;
  const all = state.tr;
  for (const range of inOrder(ranges)) {
    const stage = {
      editable: view.editable,
      get state() {
        return state;
      },
      dispatch(tr: typeof all) {
        for (const step of tr.steps) all.step(step);
        for (const [key, value] of Object.entries((tr as unknown as { meta: Record<string, unknown> }).meta)) all.setMeta(key, value);
        state = state.apply(tr);
      },
    };
    act(stage as unknown as EditorView, range);
  }
  view.dispatch(all.scrollIntoView());
}

export type Display = 'all' | 'final' | 'original';
const DISPLAYS: [Display, string][] = [['all', '모두 표시'], ['final', '적용한 모습'], ['original', '고치기 전 모습']];

/** 목록에 한 번에 그리는 수. 처리하면 다음 것이 올라온다. */
const MOST = 200;

/** Word 편집 부품에서 목록이 쓰는 것 */
export interface Reviewed {
  view(): EditorView;
  display: Display;
  author: string;
  /** 머리말, 꼬리말, 각주에 든 수정내역의 수. 목록에는 본문의 것만 든다. */
  outside(): number;
  back(): void;
}

/** 문서 오른쪽의 수정내역 목록. 누가 언제 무엇을 바꾸었는지 보고, 하나씩 또는 모두 적용하거나 되돌린다. */
export class ChangesPane {
  readonly host = element('aside', { className: 'edit-changes', hidden: true, ariaLabel: '수정내역' });
  onToggle?: () => void;
  private deck: Reviewed;
  private title = element('strong');
  private list = element('div', { className: 'change-list' });
  private who = element('select', { title: '이 사람이 바꾼 것만 보기', ariaLabel: '바꾼 사람' });
  private whole: HTMLElement;
  private changes: Change[] = [];
  private drawn: Node | undefined;
  private waiting = 0;
  private outside = 0;
  /** 머리말 등에 수정내역이 있던 문서인가. 되돌리면 다시 생기므로 계속 센다. */
  private counted = false;
  private edited = false;
  /** 목록을 누르고 있는가 */
  private pressed = false;
  /** 마지막으로 간 것과 그때 고른 자리 */
  private last: Change | undefined;
  private lastAt = -1;
  private note = element('p', { className: 'change-note' });

  constructor(deck: Reviewed) {
    this.deck = deck;
    const display = element('select', { title: '수정내역을 문서에 보이는 방법', ariaLabel: '수정내역 보기' }, ...DISPLAYS.map(([value, name]) => element('option', { value }, name)));
    display.value = deck.display;
    display.onchange = () => {
      deck.display = display.value as Display;
      this.draw();
      deck.back();
    };
    this.who.onchange = () => this.draw();
    this.whole = element('span', { className: 'change-row' }, button('모두 적용', () => this.all(true), { title: '목록에 있는 수정을 모두 받아들입니다. 되돌리기로 되살릴 수 있습니다.' }), button('모두 적용 안 함', () => this.all(false), { title: '목록에 있는 수정을 모두 버리고 고치기 전으로 돌립니다. 되돌리기로 되살릴 수 있습니다.' }));
    const name = element('input', { value: deck.author, maxLength: 60, autocomplete: 'off', spellcheck: false, ariaLabel: '내 이름' });
    name.onchange = () => {
      savePrefs({ author: name.value.trim() });
      deck.author = authorName();
      name.value = deck.author;
    };
    const close = button('', () => this.toggle(false), { title: '수정내역 닫기', className: 'icon-button' });
    close.dataset.icon = 'drop';
    this.host.append(
      element('div', { className: 'change-head' }, this.title, close),
      element('div', { className: 'change-row' }, display, this.who),
      element('div', { className: 'change-row' }, button('이전', () => this.go(-1), { title: '앞에 있는 수정으로 가기' }), button('다음', () => this.go(1), { title: '뒤에 있는 수정으로 가기' }), this.whole),
      this.note,
      this.list,
      element('label', { className: 'change-name', title: '[변경 기록]을 켜고 고치면 이 이름으로 적힙니다. 받는 사람도 봅니다.' }, '기록에 남길 내 이름', name),
    );
    drawIcons(this.host);
    // 누르는 사이에 목록을 다시 그리면 누른 단추가 사라져 눌리지 않는다.
    this.host.onpointerdown = () => {
      this.pressed = true;
      const done = new AbortController();
      const free = () => {
        done.abort();
        setTimeout(() => (this.pressed = false));
      };
      for (const type of ['pointerup', 'pointercancel']) addEventListener(type, free, { capture: true, signal: done.signal });
    };
  }

  /** 문서에 수정내역이 있는가 */
  get any(): boolean {
    return this.changes.length + this.outside > 0;
  }

  /** 머리말 등을 세려면 문서 전체를 훑어야 해서, 달라질 만할 때만 센다. */
  private count(): void {
    this.outside = this.deck.outside();
    this.counted ||= this.outside > 0;
  }

  get shown(): boolean {
    return !this.host.hidden;
  }

  /** 기록을 켤 때 부른다. 이름을 정한 적이 없으면, 받는 사람이 볼 이름을 알 수 있게 목록을 펼친다. */
  begin(): void {
    if (!prefs().author && !this.shown) this.toggle(true);
  }

  toggle(shown = !this.shown): void {
    this.host.hidden = !shown;
    if (shown) this.read();
    else this.onToggle?.();
  }

  /** 자리를 옮기거나 고칠 때마다 불린다. 부품은 문서를 바꾸기 전에 알리기도 하므로, 잠깐 쉰 뒤에 바뀌었는지 본다. `edited` 는 문서가 바뀌었다는 알림 */
  refresh(edited = false): void {
    // 닫혀 있으면 펼칠 때와 저장할 때 읽는다.
    if (!this.shown) return;
    this.edited ||= edited;
    this.waiting ||= window.setTimeout(() => {
      this.waiting = 0;
      if (this.pressed) return this.refresh();
      const { edited } = this;
      this.edited = false;
      const same = this.drawn === this.deck.view().state.doc;
      // 본문은 그대로인데 바뀌었으면 머리말이나 각주를 고친 것이다.
      if (!same || edited) this.read(same || this.counted);
    }, 250);
  }

  read(full = true): void {
    const { doc } = this.deck.view().state;
    this.drawn = doc;
    this.changes = listChanges(doc);
    if (full) this.count();
    this.draw();
    this.onToggle?.();
  }

  close(): void {
    clearTimeout(this.waiting);
    this.waiting = -1;
  }

  private get chosen(): Change[] {
    const { value } = this.who;
    return value ? this.changes.filter(({ author }) => author === value) : this.changes;
  }

  private draw(): void {
    const authors = [...new Set(this.changes.map(({ author }) => author))];
    const kept = authors.includes(this.who.value) ? this.who.value : '';
    this.who.replaceChildren(element('option', { value: '' }, '모든 사람'), ...authors.map((value) => element('option', { value }, value)));
    this.who.value = kept;
    this.who.hidden = authors.length < 2;
    const { chosen } = this;
    this.title.textContent = this.outside ? `수정내역 본문 ${chosen.length}개, 머리말 등 ${this.outside}개` : `수정내역 ${chosen.length}개`;
    for (const each of this.whole.querySelectorAll('button')) each.disabled = !chosen.length && !this.outside;
    this.note.textContent = [
      this.deck.display !== 'all' && '보이는 모습만 바꾼 것입니다. 수정내역은 문서에 그대로 남아 있습니다.',
      this.outside && `머리말·꼬리말·각주의 ${this.outside}개는 하나씩 고를 수는 없고 [모두 적용]과 [모두 적용 안 함]에 함께 들어갑니다.`,
    ].filter(Boolean).join(' ');
    this.list.replaceChildren(
      ...chosen.slice(0, MOST).map((change) => this.card(change)),
      ...(chosen.length > MOST ? [element('p', {}, `나머지 ${chosen.length - MOST}개는 위의 것을 처리하면 나타납니다.`)] : []),
      ...(chosen.length || this.outside ? [] : [element('p', {}, '수정내역이 없습니다. 도구 줄의 [변경 기록]을 켜고 고치면 여기에 쌓입니다.')]),
    );
  }

  private card(change: Change): HTMLElement {
    const go = button('', () => this.show(change), { className: 'change-what', title: '누르면 문서의 그 자리로 갑니다' });
    const cut = (text: string) => (text.length > 120 ? `${text.slice(0, 120)}…` : text);
    go.append(
      element('span', { className: 'change-who' }, element('b', {}, change.kind), ` ${change.author}${change.when ? ` · ${change.when}` : ''}`),
      ...(change.removed ? [element('del', {}, cut(change.removed))] : []),
      ...(change.from ? [element('span', { className: 'change-who' }, `${change.from} 님이 넣었던 글을 지운 것입니다`)] : []),
      ...(change.added ? [element(/넣음|바꿈|옮겨 옴/.test(change.kind) ? 'ins' : 'span', {}, cut(change.added))] : []),
    );
    const act = (name: string, accept: boolean, title: string) => button(name, () => this.settle(change, accept), { title });
    return element('div', { className: 'change-card' }, go, element('span', { className: 'change-row' }, act('적용', true, '이 수정을 받아들입니다'), act('적용 안 함', false, '이 수정을 버리고 고치기 전으로 돌립니다')));
  }

  /** 지금 목록에 있는 것 가운데 앞이나 뒤의 것으로 간다. 끝에서는 처음으로 돈다. */
  private go(step: 1 | -1): void {
    const { chosen } = this;
    if (!chosen.length) return this.deck.back();
    const { from } = this.deck.view().state.selection;
    const at = this.last && this.lastAt === from ? chosen.indexOf(this.last) : -1;
    const after = chosen.findIndex(({ ranges }) => ranges[0].from >= from);
    const next = at >= 0 ? at + step : step > 0 ? after : (after < 0 ? chosen.length : after) - 1;
    this.show(chosen.at(next < chosen.length ? next : 0)!);
  }

  /** 글을 고치고 목록이 따라오기 전에 눌렀으면 자리가 달라져 있다. 목록을 다시 읽고 같은 것을 찾는다. */
  private current(change: Change): Change | undefined {
    if (this.drawn === this.deck.view().state.doc) return change;
    this.read();
    const [{ id, from }] = change.ranges;
    const far = ({ ranges }: Change) => Math.abs(ranges[0].from - from);
    return this.changes.filter(({ kind, author, ranges }) => ranges[0].id === id && kind === change.kind && author === change.author).sort((a, b) => far(a) - far(b))[0];
  }

  /** 그 자리를 고르고 보이게 한다. */
  private show(picked: Change): void {
    const change = this.current(picked);
    if (!change) return this.deck.back();
    const { ranges } = change;
    const view = this.deck.view();
    const { doc, selection, tr } = view.state;
    // 부품과 같은 prosemirror 의 것을 써야 해서 지금 고른 것의 종류에서 얻는다.
    const kind = selection.constructor as unknown as { between?(from: unknown, to: unknown): typeof selection; near(at: unknown): typeof selection };
    const [from, to] = [doc.resolve(ranges[0].from), doc.resolve(Math.min(doc.content.size, ranges.at(-1)!.to))];
    view.dispatch(tr.setSelection(kind.between ? kind.between(from, to) : kind.near(from)).scrollIntoView());
    // 목록에 초점이 있으면 고른 자리가 브라우저에 전해지지 않아, 이어서 친 글이 앞서 있던 자리에 들어간다.
    view.focus();
    this.last = change;
    this.lastAt = view.state.selection.from;
    this.deck.back();
  }

  private settle(picked: Change, accept: boolean): void {
    const change = this.current(picked);
    if (change) settle(this.deck.view(), change, accept);
    this.read();
    this.deck.back();
  }

  private all(accept: boolean): void {
    const { value } = this.who;
    const authors = value ? [...new Set(this.chosen.map(({ ranges }) => ranges[0].author))] : undefined;
    (accept ? acceptAllChanges : rejectAllChanges)(this.deck.view(), authors && { authors });
    this.read();
    this.deck.back();
  }
}

export const authorName = (): string => prefs().author || 'N-Vkit 사용자';
