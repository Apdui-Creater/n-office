import type { Notebook, Notes, SaveState } from '../notebook.ts';
import type { Place } from '../notes-pane.ts';
import type { JoinedEngine } from './joined.ts';

const WORST: SaveState[] = ['failed', 'saving', 'saved'];

/** 묶음에 든 문서들의 노트. 저장은 문서마다 따로 하므로, 문서를 혼자 열어도 같은 노트가 나온다. */
export class JoinedNotes implements Notes {
  private books: readonly Notebook[];
  private engine: JoinedEngine;

  constructor(engine: JoinedEngine, books: readonly Notebook[]) {
    this.engine = engine;
    this.books = books;
  }

  bookAt(page: number): Notebook {
    return this.books[this.engine.at(page).index];
  }

  /** 노트 칸이 그 페이지가 든 문서만 보게 한다. */
  placeAt(page: number, view: Place): Place {
    const { first } = this.engine.at(page).part;
    return {
      get current() {
        return view.current - first;
      },
      goTo: (own) => view.goTo(first + own),
    };
  }

  /** 확인할 노트가 있는 첫 문서의 첫 페이지 */
  get reviewPage(): number | undefined {
    return this.engine.parts[this.books.findIndex((book) => book.needsReview)]?.first;
  }

  get ready(): boolean {
    return this.books.every((book) => book.ready);
  }

  get state(): SaveState {
    return WORST.find((state) => this.books.some((book) => book.state === state)) ?? 'idle';
  }

  get needsReview(): boolean {
    return this.books.some((book) => book.needsReview);
  }

  get unsureCount(): number {
    return this.books.reduce((sum, book) => sum + (book.needsReview ? book.unsureCount : 0), 0);
  }

  isLocked(page: number): boolean {
    return this.bookAt(page).locked;
  }

  textAt(page: number): string {
    const { index, page: own } = this.engine.at(page);
    return this.books[index].textAt(own);
  }

  write(page: number, text: string): void {
    const { index, page: own } = this.engine.at(page);
    this.books[index].write(own, text);
  }

  async flush(): Promise<void> {
    await Promise.all(this.books.map((book) => book.flush()));
  }

  async reset(): Promise<void> {
    await Promise.all(this.books.map((book) => book.reset()));
  }
}
