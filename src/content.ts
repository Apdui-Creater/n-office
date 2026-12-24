import type { Engine, PageText } from './engines/types.ts';
import { detectOutline, type Heading } from './outline.ts';
import { fold, type Folded } from './search.ts';

/** 페이지 번호를 몇 개만 늘어놓는다: 3, 7페이지 / 1, 2, 3, 4, 5페이지 외 8페이지 */
export function pageList(pages: readonly number[]): string {
  const shown = pages.slice(0, 5).map((page) => page + 1).join(', ');
  return `${shown}페이지${pages.length > 5 ? ` 외 ${pages.length - 5}페이지` : ''}`;
}

/** 문서 전체의 글. 찾기나 목차를 처음 쓸 때 뒤에서 차례로 읽는다. */
export class Content {
  readonly pages: (Folded & { source: string })[] = [];
  /** 글을 읽지 못한 페이지(0부터). 글자가 없는 페이지와는 다르다. */
  readonly unread: number[] = [];
  /** 뒤쪽 페이지를 끝내 불러오지 못했다. 있는 페이지까지만 다룬다. */
  cut = false;
  /** 새로 읽은 페이지가 있거나 다 읽었을 때 불린다. */
  onProgress?: () => void;

  private engine: Engine;
  private texts: PageText[] = [];
  /** 차례가 오기 전에 먼저 물은 페이지 */
  private early = new Map<number, Promise<PageText>>();
  private reading: Promise<void> | undefined;

  constructor(engine: Engine) {
    this.engine = engine;
  }

  get complete(): boolean {
    return (this.engine.complete || this.cut) && this.pages.length === this.engine.pages.length;
  }

  /** 그림으로만 된 문서처럼 글자가 하나도 없는가 */
  get empty(): boolean {
    return !this.unread.length && this.pages.every((page) => !page.text);
  }

  /** 결과가 어디에 있는지 적는 말 */
  placeOf(page: number): string {
    return this.engine.placeOf?.(page) ?? `${page + 1}페이지`;
  }

  /** 만든 사람이 복사를 막아 둔 페이지가 있는가 */
  get copyBlocked(): boolean {
    return this.engine.pages.some((_, page) => this.engine.copyBlocked?.(page));
  }

  textOf(page: number): Promise<PageText> {
    const known = this.texts[page];
    if (known) return Promise.resolve(known);
    let asked = this.early.get(page);
    if (!asked) {
      // 글자표가 잘못된 PDF 에는 반쪽 글자가 들어 있을 수 있고, 그대로는 저장하지 못한다. 길이는 바뀌지 않는다.
      asked = this.engine.text(page).then((found) => (found.text.isWellFormed() ? found : { text: found.text.toWellFormed(), boxes: (from, to) => found.boxes(from, to) }));
      asked.catch(() => this.early.delete(page));
      this.early.set(page, asked);
    }
    return asked;
  }

  /** 아직 정해지지 않은 페이지가 있으면 거기까지만 읽는다. 페이지가 늘면 다시 부른다. */
  read(): Promise<void> {
    return (this.reading ??= this.readPages().finally(() => (this.reading = undefined)));
  }

  private async readPages(): Promise<void> {
    let reported = performance.now();
    let rested = reported;
    while (this.pages.length < this.engine.pages.length) {
      const page = this.pages.length;
      const text = await this.textOf(page).catch((error): PageText => {
        console.error(error);
        this.unread.push(page);
        return { text: '', boxes: () => [] };
      });
      this.texts.push(text);
      this.early.delete(page);
      this.pages.push({ source: text.text, ...fold(text.text) });
      // 화면 쪽에서 글을 뽑는 형식이 있어, 그사이 화면이 멈추지 않게 한다.
      if (performance.now() - rested > 40) {
        await new Promise((done) => setTimeout(done));
        rested = performance.now();
      }
      if (performance.now() - reported > 200) {
        this.onProgress?.();
        reported = performance.now();
      }
    }
    this.onProgress?.();
  }

  /** 문서에 든 목차를 쓰고, 없으면 글에서 찾는다. 다 읽은 뒤에 부른다. */
  async outline(): Promise<{ headings: Heading[]; detected: boolean }> {
    const own = await this.engine.outline().catch((error) => (console.error(error), []));
    return own.length
      ? { headings: own, detected: false }
      : { headings: detectOutline(this.pages.map((page) => page.source)), detected: true };
  }
}
