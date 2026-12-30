import { openMember } from '../bundle/joined.ts';
import { Content, pageList } from '../content.ts';
import { copyItem } from '../copy.ts';
import { detectFormat } from '../detect.ts';
import { askSecret } from '../dialog.ts';
import { button, element } from '../dom.ts';
import type { Engine } from '../engines/types.ts';
import { DocumentError } from '../errors.ts';
import { heading, note, pills } from '../fields.ts';
import { drawIcons, fileIcon, isPhoto } from '../icons.ts';
import { CHANGED, closeBench, fileDates, openBench, pickImages, readImage, removeImage, saveImage, showSaved, type ImageFile } from '../platform.ts';
import { splitClauses, splitParagraphs, type Clause } from './clauses.ts';
import { compare, type Range, type Row } from './diff.ts';
import { asWord, canMarkUp } from './markup.ts';
import { showPages } from './pages.ts';

const SIDES = ['개정 전', '개정 후'] as const;
const KINDS = { changed: '변경', added: '신설', removed: '삭제', same: '' } as const;
/** 이보다 긴 글은 바뀐 줄 둘레만 보여 준다. */
const LONG = 700;
/** 바뀐 줄의 앞뒤로 함께 보여 줄 줄 수 */
const AROUND = 2;

interface Version {
  file: ImageFile;
  password: string;
  abort: AbortController;
  engine?: Engine;
  content?: Content;
  /** 읽는 중이거나 읽지 못한 까닭 */
  state: string;
  failed: boolean;
}

/** 조문의 이름. 번호가 없는 단위는 들어 있는 곳이나 첫 낱말들로 부른다. */
function nameOf({ section, number, name, text }: Clause): string {
  if (number) return `${section ? `${section} ` : ''}${number}${name ? `(${name})` : ''}`;
  if (section || name) return section || name;
  const first = text.trim().replace(/\s+/g, ' ');
  return first.length > 28 ? `${first.slice(0, 28)}…` : first;
}

/** 앞의 조문이 끼어들거나 빠져서 번호만 밀렸는가 */
function onlyRenumbered({ kind, before, after, removed, added }: Row): boolean {
  if (kind !== 'changed' || !before!.number || before!.number === after!.number) return false;
  const within = (clause: Clause, ranges: Range[]) => ranges.every(([, to]) => to <= clause.text.indexOf(clause.name || '\n') + clause.name.length + 1);
  const rest = (clause: Clause) => clause.text.replace(/\s+/g, '').slice(clause.number.length);
  return within(before!, removed) && within(after!, added) && rest(before!) === rest(after!);
}

/** 바뀐 곳에 표시를 한 글. from 과 to 사이만 만든다. */
function marked(text: string, ranges: Range[], tag: 'del' | 'ins', from = 0, to = text.length): (Node | string)[] {
  const parts: (Node | string)[] = [];
  let at = from;
  for (const [a, b] of ranges) {
    if (b <= from || a >= to) continue;
    parts.push(text.slice(at, Math.max(a, at)), element(tag, {}, text.slice(Math.max(a, from), Math.min(b, to))));
    at = Math.min(b, to);
  }
  parts.push(text.slice(at, to));
  return parts;
}

/** 두 문서를 나란히 놓고 바뀐 조문이나 문단을 보여 주는 화면 */
export class Comparer {
  onClose?: () => void;
  private host: HTMLElement;
  private versions: (Version | undefined)[] = [undefined, undefined];
  private rows: Row[] = [];
  private byClause = false;
  private everything = false;
  /** 길어서 줄여 둔 것 가운데 펼친 것 */
  private opened = new Set<Row>();
  /** 비교한 뒤에 문서를 바꾸면 앞의 결과를 버린다. */
  private ready = false;
  private message = '';
  private slots = element('div', { className: 'versus-slots' });
  private list = element('div', { className: 'versus-rows', tabIndex: 0 });
  private empty = element('div', { className: 'tool-empty' });
  private panel = element('div', { className: 'tool-options' });
  private index = element('ol', { className: 'versus-index' });
  private status = element('p', { className: 'tool-result', role: 'status' });
  private markupStatus = element('p', { className: 'tool-result', role: 'status' });
  private current = -1;
  /** 닫거나 다시 열 때마다 올려, 늦게 온 파일을 버린다. */
  private turn = 0;
  private marking?: AbortController;

  constructor(host: HTMLElement) {
    this.host = host;
    const back = button('돌아가기', () => void this.close(), { className: 'tool-back' });
    back.dataset.icon = 'previous';
    host.append(
      element('header', {}, back, this.slots),
      element('div', { className: 'tool-body' }, element('section', { className: 'tool-middle', ariaLabel: '비교한 결과' }, this.empty, this.list), element('section', { ariaLabel: '바뀐 곳' }, this.panel)),
    );
    drawIcons(host);
  }

  get open(): boolean {
    return !this.host.hidden;
  }

  /** `own` 이면 이 창에서 보던 문서를 먼저 담는다. password 는 그 문서를 열 때 넣은 암호다. */
  async show(own = false, password = ''): Promise<void> {
    const turn = ++this.turn;
    this.host.hidden = false;
    this.message = '';
    this.draw();
    const files = await openBench('pdf', own);
    if (turn === this.turn) await this.add(files, password);
  }

  async close(): Promise<void> {
    this.host.hidden = true;
    this.turn++;
    for (const i of [0, 1]) this.drop(i);
    this.versions = [undefined, undefined];
    this.compare();
    this.list.replaceChildren();
    this.onClose?.();
    await closeBench();
  }

  /** 두 개를 함께 넣으면 먼저 고친 것을 개정 전으로 본다. */
  async add(files: ImageFile[], password = ''): Promise<void> {
    const { turn } = this;
    const useful = files.filter(({ name }) => !isPhoto(name));
    const free = [0, 1].filter((i) => !this.versions[i]);
    const taken = useful.slice(0, free.length);
    for (const { id } of files) if (!taken.some((file) => file.id === id)) void removeImage(id).catch(console.error);
    this.message = useful.length < files.length ? '사진은 비교할 수 없어 담지 않았습니다.' : useful.length > taken.length ? '두 문서만 비교할 수 있어 나머지는 담지 않았습니다.' : '';
    if (taken.length === 2) {
      const dates = new Map((await fileDates(taken.map(({ id }) => id)).catch((error) => (console.error(error), []))).map(({ id, modified }) => [id, modified ?? 0]));
      taken.sort((a, b) => (dates.get(a.id) ?? 0) - (dates.get(b.id) ?? 0));
    }
    if (turn !== this.turn) return;
    const added = taken.map((file, i) => {
      const version: Version = { file, password, abort: new AbortController(), state: '여는 중…', failed: false };
      this.versions[free[i]] = version;
      return version;
    });
    this.draw();
    // 암호를 묻는 창이 겹치지 않게 차례로 연다.
    for (const version of added) await this.load(version);
  }

  key(event: KeyboardEvent): void {
    if (event.key !== 'F3') return;
    event.preventDefault();
    this.step(event.shiftKey ? -1 : 1);
  }

  private async load(version: Version): Promise<void> {
    const { file, abort } = version;
    const { signal } = abort;
    let refused = false;
    try {
      const engine = await openMember(new Blob([await readImage(file.id)]), {
        signal,
        askPassword: async (retry) => {
          if (!retry && version.password) return version.password;
          const answer = await askSecret(file.name, retry ? '암호가 맞지 않습니다. 다시 입력해 주세요.' : '암호가 걸린 문서입니다. 암호를 입력해 주세요.');
          refused = answer === undefined;
          if (answer === undefined) throw new DocumentError('암호를 넣지 않아 열지 않음', '');
          return (version.password = answer);
        },
      });
      if (signal.aborted) return engine.close();
      version.engine = engine;
      const content = new Content(engine);
      content.onProgress = () => {
        if (signal.aborted || content.complete) return;
        version.state = `글을 읽는 중… ${content.pages.length} / ${engine.pages.length}페이지`;
        this.drawSlots();
      };
      await content.read();
      if (signal.aborted) return;
      if (content.empty) throw new DocumentError('글자가 없는 문서라 비교할 수 없음. 스캔한 PDF는 [글자 인식]부터 하세요', '');
      version.content = content;
      version.state = content.unread.length ? `글을 읽지 못한 페이지: ${pageList(content.unread)}` : `${engine.pages.length}페이지`;
    } catch (error) {
      if (signal.aborted) return;
      const known = error instanceof DocumentError;
      if (!known) console.error(error);
      version.state = refused ? '암호를 넣지 않아 열지 않음' : known ? error.title : '파일이 없거나 읽을 수 없음';
      version.failed = true;
    }
    this.compare();
    this.draw();
  }

  private compare(): void {
    this.marking?.abort();
    this.rows = [];
    this.opened.clear();
    this.current = -1;
    const pages = this.versions.map((version) => version?.content?.pages.map(({ source }) => source));
    this.ready = !!pages[0] && !!pages[1];
    if (!this.ready) return;
    const clauses = pages.map((each) => splitClauses(each!));
    this.byClause = clauses.every((each) => each);
    const [before, after] = this.byClause ? clauses : pages.map((each) => splitParagraphs(each!));
    this.rows = compare(before!, after!, this.byClause);
  }

  private drop(i: number): void {
    const version = this.versions[i];
    if (!version) return;
    version.abort.abort();
    version.engine?.close();
    this.versions[i] = undefined;
    void removeImage(version.file.id).catch(console.error);
  }

  private swap(): void {
    this.versions.reverse();
    this.compare();
    this.draw();
  }

  private get changed(): Row[] {
    return this.rows.filter(({ kind }) => kind !== 'same');
  }

  private draw(): void {
    this.drawSlots();
    this.drawRows();
    this.drawPanel();
  }

  private drawSlots(): void {
    const slot = (i: number) => {
      const version = this.versions[i];
      const name = element('small', {}, SIDES[i]);
      if (!version) return element('div', { className: 'versus-slot' }, element('div', {}, name, element('b', {}, '아직 고르지 않음')));
      const erase = button('', () => {
        this.drop(i);
        this.compare();
        this.draw();
      }, { ariaLabel: `${version.file.name} 빼기`, title: '빼기', className: 'card-tool' });
      erase.dataset.icon = 'erase';
      return element(
        'div',
        { className: 'versus-slot', title: `${version.file.folder}\\${version.file.name}` },
        fileIcon(version.file.name),
        element('div', {}, name, element('b', {}, version.file.name), element('small', { className: version.failed ? 'failed' : '' }, version.state)),
        erase,
      );
    };
    const swap = button('', () => this.swap(), { ariaLabel: '개정 전과 후를 바꾸기', title: '개정 전과 후를 바꾸기', disabled: !this.versions.some((version) => version) });
    swap.dataset.icon = 'swap';
    this.slots.replaceChildren(slot(0), swap, slot(1));
    drawIcons(this.slots);
  }

  private drawRows(): void {
    const missing = this.versions.filter((version) => !version).length;
    const failed = this.versions.some((version) => version?.failed);
    this.empty.hidden = this.ready;
    this.list.hidden = !this.ready;
    if (!this.ready) {
      const text = missing
        ? missing === 2
          ? '비교할 문서 두 개를 고르거나 이 창에 끌어다 놓으세요. 한글, Word, PDF, PPT를 섞어도 됩니다.'
          : '비교할 문서를 하나 더 고르거나 끌어다 놓으세요.'
        : failed
          ? '열지 못한 문서가 있습니다. 위에서 빼고 다른 문서를 골라 주세요.'
          : '문서를 읽는 중입니다…';
      this.empty.replaceChildren(
        element('p', {}, text),
        ...(missing ? [button('파일 추가', () => void pickImages(false).catch(console.error), { className: 'primary' })] : []),
        ...(this.message ? [note(this.message)] : []),
      );
      return;
    }
    const shown = this.everything ? this.rows : this.changed;
    this.list.replaceChildren(...(shown.length ? shown.map((row) => this.row(row)) : [element('p', { className: 'versus-none' }, '바뀐 글이 없습니다. 띄어쓰기와 줄바꿈, 그림, 모양은 비교하지 않습니다.')]));
    this.list.scrollTop = 0;
  }

  private row(row: Row): HTMLElement {
    const label = this.labelOf(row);
    const cell = (clause: Clause | undefined, ranges: Range[], tag: 'del' | 'ins', side: 0 | 1) => {
      if (!clause) return element('div', { className: 'versus-cell none' }, side ? '삭제됨' : '없던 내용');
      return element('div', { className: `versus-cell${this.sealed ? ' sealed' : ''}` }, ...this.text(row, clause, ranges, tag, side));
    };
    const pages = [row.before, row.after].map((clause) => (clause ? `${clause.pieces[0].page + 1}페이지` : '없음'));
    const made = element(
      'section',
      { className: `versus-row ${row.kind}`, ariaLabel: label },
      element(
        'header',
        {},
        ...(row.kind === 'same' ? [] : [element('span', { className: `versus-kind ${row.kind}` }, this.kindOf(row))]),
        element('b', {}, label),
        button(`원본 보기 (${pages.join(' → ')})`, () => this.showPages(row), { className: 'versus-open' }),
      ),
      element('div', { className: 'versus-pair' }, cell(row.before, row.removed, 'del', 0), cell(row.after, row.added, 'ins', 1)),
    );
    return made;
  }

  /** 긴 글은 바뀐 줄과 그 둘레만 보여 준다. */
  private text(row: Row, clause: Clause, ranges: Range[], tag: 'del' | 'ins', side: 0 | 1): (Node | string)[] {
    const { text } = clause;
    if (text.length <= LONG || this.opened.has(row)) return marked(text, ranges, tag);
    const lines: Range[] = [];
    for (let from = 0; from <= text.length; ) {
      const end = text.indexOf('\n', from);
      const to = end < 0 ? text.length : end;
      lines.push([from, to]);
      from = to + 1;
    }
    const keep = new Set([0]);
    lines.forEach(([from, to], i) => {
      const hit = ranges.some(([a, b]) => a < to && b > from) || row.spots.some((spot) => spot[side] >= from && spot[side] <= to);
      if (hit && row.kind === 'changed') for (let j = i - AROUND; j <= i + AROUND; j++) keep.add(j);
      if (row.kind !== 'changed' && i < 8) keep.add(i);
    });
    const parts: (Node | string)[] = [];
    let skipped = false;
    const more = () => {
      if (skipped) parts.push(button('… 줄인 부분 보기', () => this.expand(row), { className: 'versus-more' }));
      skipped = false;
    };
    lines.forEach(([from, to], i) => {
      if (!keep.has(i)) return void (skipped = true);
      more();
      parts.push(...marked(text, ranges, tag, from, Math.min(to + 1, text.length)));
    });
    more();
    return parts;
  }

  private expand(row: Row): void {
    this.opened.add(row);
    const shown = this.everything ? this.rows : this.changed;
    this.list.children[shown.indexOf(row)]?.replaceWith(this.row(row));
  }

  private labelOf({ before, after }: Row): string {
    const name = (clause: Clause) => (this.byClause && !clause.number && !clause.section && !clause.name ? '첫머리' : nameOf(clause));
    const [old, now] = [before && name(before), after && name(after)];
    if (!this.byClause || !old || !now || old.replace(/\s/g, '') === now.replace(/\s/g, '')) return now ?? old!;
    return `${old} → ${now}`;
  }

  private kindOf(row: Row): string {
    return onlyRenumbered(row) ? '번호만 바뀜' : KINDS[row.kind];
  }

  private showPages(row: Row): void {
    const [before, after] = this.versions;
    showPages(this.labelOf(row), [
      { title: `${SIDES[0]} · ${before!.file.name}`, engine: before!.engine!, content: before!.content!, clause: row.before, ranges: row.removed },
      { title: `${SIDES[1]} · ${after!.file.name}`, engine: after!.engine!, content: after!.content!, clause: row.after, ranges: row.added },
    ]);
  }

  private drawPanel(): void {
    this.status.textContent = '';
    this.status.classList.remove('failed');
    this.markupStatus.replaceChildren();
    this.index.replaceChildren();
    if (!this.ready) {
      return this.panel.replaceChildren(
        element('h2', {}, '두 문서 비교'),
        note('개정 전후의 규정이나 계약서에서 바뀐 글을 찾습니다. 제1조, 제2조가 있는 문서는 조문끼리, 없는 문서는 문단끼리 비교합니다.'),
        note('조문이 끼어들어 번호가 밀려도 같은 조문을 찾아 비교합니다.'),
        note('글만 비교합니다. 띄어쓰기와 줄바꿈, 그림, 모양이 달라진 것은 알려 주지 않습니다.'),
        note('원본은 바꾸지 않습니다.'),
      );
    }
    const { changed } = this;
    const unit = this.byClause ? '조문' : '문단';
    const count = (kind: Row['kind']) => changed.filter((row) => row.kind === kind && !onlyRenumbered(row)).length;
    const renumbered = changed.filter(onlyRenumbered).length;
    const totals = [`변경 ${count('changed')}`, `신설 ${count('added')}`, `삭제 ${count('removed')}`, ...(renumbered ? [`번호만 바뀜 ${renumbered}`] : [])];
    this.index.append(
      ...changed.map((row, i) => {
        const go = button('', () => this.goTo(i));
        go.append(element('span', { className: `versus-kind ${row.kind}` }, this.kindOf(row)), this.labelOf(row));
        return element('li', {}, go);
      }),
    );
    this.panel.replaceChildren(
      element('h2', {}, changed.length ? `바뀐 ${unit} ${changed.length}개` : `바뀐 ${unit} 없음`),
      note(totals.join(' · ')),
      ...(this.versions.some((version) => version!.content!.unread.length) ? [note('글을 읽지 못한 페이지가 있어 그 부분은 비교하지 못했습니다.')] : []),
      pills('보기', [['바뀐 곳만', false], ['전체', true]], this.everything, (value) => {
        this.everything = value;
        this.current = -1;
        this.draw();
      }),
      element(
        'div',
        { className: 'buttons' },
        button('이전', () => this.step(-1), { title: '이전 바뀐 곳 (Shift+F3)', disabled: !changed.length }),
        button('다음', () => this.step(1), { title: '다음 바뀐 곳 (F3)', disabled: !changed.length }),
        button('대비표 복사', () => void this.copy(), { title: '바뀐 곳을 표로 복사합니다. 한글이나 Word에 붙여 넣으세요', disabled: !changed.length }),
      ),
      this.status,
      ...this.markupPart(),
      heading('바뀐 곳'),
      this.index,
      note('띄어쓰기와 줄바꿈, 그림, 모양은 비교하지 않습니다. 표 안의 글은 형식이 다르면 순서 때문에 바뀐 것으로 나올 수 있습니다.'),
    );
  }

  private markupPart(): Node[] {
    const usable = this.versions.every((version) => canMarkUp(version!.file.name));
    const save = (text: string, kind: 'docx' | 'pdf', className = '') => button(text, () => void this.markUp(kind), { className, disabled: !usable || !this.changed.length });
    return [
      heading('마크업 버전 만들기'),
      note(
        usable
          ? '개정 후 문서에 지운 글은 취소선, 넣은 글은 밑줄로 표시한 새 파일을 만듭니다. Word 파일은 변경 내용 추적으로 표시해 하나씩 적용하거나 되돌릴 수 있습니다.'
          : '한글, Word, PDF끼리 비교할 때 만들 수 있습니다.',
      ),
      element('div', { className: 'buttons' }, save('Word로 저장', 'docx', 'primary'), save('PDF로 저장', 'pdf')),
      this.markupStatus,
    ];
  }

  /** 두 문서를 Word 로 맞춘 뒤, 달라진 글을 변경 내용으로 적은 새 파일을 만든다. */
  private async markUp(kind: 'docx' | 'pdf'): Promise<void> {
    if (this.marking) return;
    const { signal } = (this.marking = new AbortController());
    const [before, after] = this.versions as Version[];
    const buttons = this.panel.querySelectorAll('button');
    const say = (text: string, failed = false, ...more: Node[]) => {
      this.markupStatus.replaceChildren(text, ...more);
      this.markupStatus.classList.toggle('failed', failed);
    };
    const wasOff = [...buttons].map((each) => each.disabled);
    buttons.forEach((each) => (each.disabled = true));
    try {
      const { markUp } = await import('../word/convert.ts');
      const word: ArrayBuffer[] = [];
      const notes: string[] = [];
      for (const { file, password } of [before, after]) {
        say(`${file.name}을(를) 읽는 중…`);
        const data = await readImage(file.id, true);
        signal.throwIfAborted();
        const moved = file === after.file && detectFormat(new Uint8Array(data)) !== 'docx';
        word.push(await asWord(data, password, signal, (text) => say(text)));
        if (moved) notes.push('개정 후 문서를 Word로 옮겨 만들어 모양이 원본과 다를 수 있음');
      }
      say('달라진 글을 표시하는 중…');
      const made = await markUp(word[0], word[1], signal);
      notes.push(...made.notes);
      let { data } = made;
      if (kind === 'pdf') {
        const { convert } = await import('../pdf/convert.ts');
        ({ data } = await convert(data, signal, (text) => say(text), { changes: true }));
      }
      signal.throwIfAborted();
      const name = await saveImage(after.file.id, 'markup', kind, data).catch((error) => {
        console.error(error);
        throw new DocumentError('이 폴더에 저장할 수 없음', '');
      });
      say([`${name}로 저장했습니다. 바뀐 곳 ${made.count}군데를 표시했습니다.`, ...notes.map((each) => `${each}.`), ''].join(' '), false, button('폴더 열기', () => void showSaved().catch(console.error), { className: 'link' }));
    } catch (error) {
      if (signal.aborted) return say('');
      const known = error instanceof DocumentError;
      if (!known) console.error(error);
      say(known ? `${error.title}.` : String(error).includes(CHANGED) ? '비교한 뒤에 파일이 바뀌었습니다. 뺐다가 다시 추가해 주세요.' : '마크업 버전을 만들지 못했습니다.', true);
    } finally {
      this.marking = undefined;
      buttons.forEach((each, i) => (each.disabled = wasOff[i]));
    }
  }

  private step(by: number): void {
    const { length } = this.changed;
    if (length) this.goTo(this.current < 0 ? (by > 0 ? 0 : length - 1) : (this.current + by + length) % length);
  }

  private goTo(i: number): void {
    this.current = i;
    const row = this.changed[i];
    const shown = this.everything ? this.rows : this.changed;
    const target = this.list.children[shown.indexOf(row)] as HTMLElement;
    for (const each of this.list.querySelectorAll('.current')) each.classList.remove('current');
    target.classList.add('current');
    target.scrollIntoView({ block: 'start' });
    [...this.index.children].forEach((item, at) => item.classList.toggle('current', at === i));
    this.index.children[i].scrollIntoView({ block: 'nearest' });
  }

  /** 복사를 막아 둔 문서가 있는가 */
  private get sealed(): boolean {
    return this.versions.some((version) => version?.content?.copyBlocked);
  }

  /** 신구조문대비표처럼 두 칸 표로 복사한다. 표를 받지 않는 곳에는 글로 붙는다. */
  private async copy(): Promise<void> {
    if (this.sealed) {
      this.status.textContent = '만든 사람이 복사를 막아 둔 문서가 있어 복사할 수 없습니다.';
      this.status.classList.add('failed');
      return;
    }
    const cell = (clause: Clause | undefined, ranges: Range[], none: string) => {
      const box = element('td', {}, ...(clause ? marked(clause.text, ranges, 'ins').map((part) => (typeof part === 'string' ? part : element('u', {}, element('b', {}, part.textContent!)))) : [none]));
      box.style.cssText = 'border:1px solid #000;padding:6px;vertical-align:top;white-space:pre-wrap;text-decoration:none';
      return box;
    };
    const head = SIDES.map((name) => {
      const box = element('th', {}, name);
      box.style.cssText = 'border:1px solid #000;padding:6px;width:50%';
      return box;
    });
    const table = element(
      'table',
      {},
      element('tr', {}, ...head),
      ...this.changed.map(({ before, after, removed, added }) => element('tr', {}, cell(before, removed, '<신설>'), cell(after, added, '<삭제>'))),
    );
    table.style.cssText = 'border-collapse:collapse;width:100%';
    // 받는 프로그램이 white-space 를 모를 수 있어 줄바꿈을 태그로 적는다.
    const html = table.outerHTML.replaceAll('\n', '<br>');
    const plain = this.changed.map((row) => `[${this.kindOf(row)}] ${this.labelOf(row)}\n${SIDES[0]}: ${row.before?.text ?? '없음'}\n${SIDES[1]}: ${row.after?.text ?? '없음'}`).join('\n\n');
    const kinds = { 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([plain], { type: 'text/plain' }) };
    const done = await copyItem(kinds).then(
      () => true,
      (error) => (console.error(error), false),
    );
    this.status.textContent = done ? '복사했습니다. 한글이나 Word에 붙여 넣으면 두 칸 표가 됩니다.' : '복사하지 못했습니다. 다시 눌러 주세요.';
    this.status.classList.toggle('failed', !done);
  }
}
