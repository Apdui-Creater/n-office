import type { Content } from './content.ts';
import type { Engine } from './engines/types.ts';
import { fromFile, markOf, merge, relink, toFile, toText, type Note, type NoteFile } from './note-links.ts';
import { exportNotes, importNotes, loadNotes, removeNotes, saveNotes } from './platform.ts';

const SAVE_DELAY = 500;
const RETRY_DELAY = 5000;
const DRAFTS = 'notes:';

/** 열지 않은 문서의 것까지, 저장하기 전에 남겨 둔 초안을 모두 지운다. */
export function removeDrafts(): void {
  for (const key of Object.keys(localStorage)) if (key.startsWith(DRAFTS)) localStorage.removeItem(key);
}

/** 저장하는 모양 */
interface Book {
  /** 노트를 연결한 문서 내용의 고유값 */
  hash: string;
  notes: Note[];
  /** 다시 연결하거나 불러오기 전의 노트 */
  previous?: Note[];
  /** 다시 연결한 결과를 사용자가 확인했는가 */
  reviewed: boolean;
}

export type SaveState = 'idle' | 'saving' | 'saved' | 'failed';

/** 한 문서의 발표노트. 고치면 스스로 저장하고, 문서가 바뀌었으면 쪽을 다시 찾아 연결한다. */
export class Notebook {
  /** 노트를 불러와 쪽에 연결하기 전에는 고칠 수 없다. */
  ready = false;
  state: SaveState = 'idle';
  onChange?: () => void;

  private book: Book;
  private engine: Engine;
  private content: Content;
  private name: string;
  private timer: number | undefined;
  private saving: Promise<void> | undefined;
  private changed = false;
  private wake: (() => void) | undefined;

  constructor(engine: Engine, content: Content, name: string, hash: string) {
    this.engine = engine;
    this.content = content;
    this.name = name;
    this.book = { hash, notes: [], reviewed: true };
  }

  async open(): Promise<void> {
    const { hash } = this.book;
    const draft = this.draft();
    const stored = draft ?? ((await loadNotes(hash)) as Book | null);
    if (stored) {
      const { notes } = stored;
      const same = stored.hash === hash && (await this.stillMatches(notes));
      if (same) this.book = stored;
      else this.book = { hash, notes: relink(notes, await this.allPages()), previous: notes, reviewed: false };
      if (!this.unsure.length) this.book.reviewed = true;
      if (draft || !same) this.touch();
    } else {
      this.book.notes = await this.notesInFile();
    }
    this.ready = true;
    this.onChange?.();
  }

  /** 쪽이 늘었을 때 부른다. */
  pagesAdded(): void {
    this.wake?.();
  }

  textAt(page: number): string {
    return this.book.notes.find((note) => note.page === page)?.text ?? '';
  }

  get notes(): readonly Note[] {
    return this.book.notes;
  }

  /** 문서가 바뀐 뒤 쪽이 달라졌거나 아직 연결하지 못한 노트 */
  get unsure(): Note[] {
    return this.book.notes.filter((note) => note.page === null || note.from !== undefined);
  }

  get needsReview(): boolean {
    return !this.book.reviewed && this.unsure.length > 0;
  }

  get canRevert(): boolean {
    return !!this.book.previous;
  }

  get hasFileNotes(): boolean {
    return !!this.engine.notes;
  }

  write(page: number, text: string): void {
    const note = this.book.notes.find((n) => n.page === page);
    if (note) note.text = text;
    else this.book.notes.push({ text, page, key: '', excerpt: '' });
    if (!text) this.book.notes = this.book.notes.filter((n) => n.page !== page);
    this.touch();
  }

  link(note: Note, page: number): void {
    const { text } = note;
    const others = this.book.notes.filter((n) => n !== note);
    this.replace(merge(others, [{ text, page, key: '', excerpt: '' }]));
  }

  /** 연결하지 못한 노트를 모두 바뀌기 전의 쪽 번호로 연결한다. */
  linkAllByNumber(): void {
    const next = () => this.unsure.find((note) => note.page === null && this.fits(note.from));
    for (let note = next(); note; note = next()) this.link(note, note.from!);
  }

  discard(note: Note): void {
    this.replace(this.book.notes.filter((n) => n !== note));
  }

  confirm(): void {
    for (const note of this.book.notes) if (note.page !== null) delete note.from;
    this.book.reviewed = true;
    this.touch();
  }

  /** 바로 앞의 연결로 되돌린다. 다시 누르면 되돌리기 전으로 간다. */
  revert(): void {
    const { previous, notes } = this.book;
    if (!previous) return;
    this.book.previous = notes;
    this.book.reviewed = true;
    this.replace(
      previous.map(({ text, page, key, excerpt, from }) =>
        page !== null && this.fits(page)
          ? { text, page, key: '', excerpt: '' }
          : { text, page: null, key, excerpt, from: page ?? from },
      ),
    );
  }

  /** 파일에 든 노트를 노트가 없는 쪽에만 채운다. 채운 개수를 돌려준다. */
  async fillFromFile(): Promise<number> {
    const added = (await this.notesInFile()).filter(({ page }) => !this.textAt(page!));
    if (added.length) this.replace([...this.book.notes, ...added]);
    return added.length;
  }

  async exportAs(kind: 'json' | 'txt'): Promise<boolean> {
    await this.fillMarks();
    const { hash, notes } = this.book;
    const text = kind === 'json' ? toFile({ document: { name: this.name, hash }, notes }) : toText(notes);
    return exportNotes(`${this.name} 노트.${kind}`, text);
  }

  /** 고른 노트 파일. 취소하면 null, 우리가 만든 파일이 아니면 undefined. */
  async pickFile(): Promise<NoteFile | null | undefined> {
    const text = await importNotes();
    return text === null ? null : fromFile(text);
  }

  isFromHere(file: NoteFile): boolean {
    return file.document.hash === this.book.hash;
  }

  async add(file: NoteFile): Promise<void> {
    const same = this.isFromHere(file) && (await this.stillMatches(file.notes));
    const added = same ? file.notes : relink(file.notes, await this.allPages());
    this.book.previous = this.book.notes;
    this.book.notes = merge(this.book.notes, added);
    this.book.reviewed = !this.unsure.length;
    this.touch();
  }

  async clear(): Promise<void> {
    clearTimeout(this.timer);
    this.changed = false;
    await this.saving;
    await removeNotes();
    this.forget();
  }

  /** 저장한 노트가 지워졌으므로 화면에 있던 것도 비운다. */
  forget(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.changed = false;
    localStorage.removeItem(this.draftKey);
    this.book = { hash: this.book.hash, notes: [], reviewed: true };
    this.state = 'idle';
    this.onChange?.();
  }

  /** 미뤄 둔 저장을 지금 한다. */
  async flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    await this.saving;
    if (this.changed) await (this.saving = this.save());
  }

  private replace(notes: Note[]): void {
    this.book.notes = notes;
    this.touch();
  }

  private fits(page: number | undefined): boolean {
    return page !== undefined && page < this.engine.pages.length;
  }

  /** 고친 내용을 곧바로 초안으로 남기고, 파일에는 잠깐 모았다가 쓴다. 갑자기 꺼져도 초안에서 되살린다. */
  private touch(): void {
    this.changed = true;
    this.state = 'saving';
    try {
      localStorage.setItem(this.draftKey, JSON.stringify(this.book));
    } catch (error) {
      console.error(error); // 초안 자리가 모자라도 파일에는 저장한다
    }
    this.timer ??= window.setTimeout(() => void this.flush(), SAVE_DELAY);
    this.onChange?.();
  }

  private async save(): Promise<void> {
    this.changed = false;
    try {
      await this.fillMarks();
      await saveNotes(this.book.hash, this.book);
      if (this.changed) return;
      localStorage.removeItem(this.draftKey);
      this.state = 'saved';
    } catch (error) {
      console.error(error);
      this.changed = true;
      this.state = 'failed';
      this.timer ??= window.setTimeout(() => void this.flush(), RETRY_DELAY);
    }
    this.onChange?.();
  }

  private get draftKey(): string {
    return `${DRAFTS}${this.name}:${this.book.hash}`;
  }

  private draft(): Book | null {
    try {
      return JSON.parse(localStorage.getItem(this.draftKey) ?? 'null');
    } catch {
      return null;
    }
  }

  /** 새로 쓰거나 연결한 노트에, 그 쪽의 글을 나타내는 값을 붙인다. */
  private async fillMarks(): Promise<void> {
    for (const note of this.book.notes) {
      if (note.page === null || note.key || note.excerpt) continue;
      Object.assign(note, markOf((await this.content.textOf(note.page)).text));
    }
  }

  private async notesInFile(): Promise<Note[]> {
    const texts = (await this.engine.notes?.().catch((error) => (console.error(error), []))) ?? [];
    return texts.flatMap((text, page) => (text ? [{ text, page, key: '', excerpt: '' }] : []));
  }

  /** 연결된 쪽의 글이 노트를 쓸 때와 같은가. 내용이 같은 문서도 쪽 나눔이 달라질 수 있어 확인한다. */
  private async stillMatches(notes: readonly Note[]): Promise<boolean> {
    for (const { page, key } of notes) {
      if (page === null || !key) continue;
      await this.until(() => page < this.engine.pages.length);
      if (!this.fits(page) || markOf((await this.content.textOf(page)).text).key !== key) return false;
    }
    return true;
  }

  private async allPages() {
    await this.until(() => false);
    await this.content.read();
    return this.content.pages.map(({ source }) => markOf(source));
  }

  /** 조건이 맞거나 쪽이 모두 정해질 때까지 기다린다. */
  private async until(met: () => boolean): Promise<void> {
    while (!met() && !this.engine.complete && !this.content.cut) {
      await new Promise<void>((done) => (this.wake = done));
    }
  }
}
