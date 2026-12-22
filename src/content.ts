import type { Engine, PageText } from './engines/types.ts';
import { detectOutline, type Heading } from './outline.ts';
import { fold, type Folded } from './search.ts';

/** 문서 전체의 글. 찾기나 목차를 처음 쓸 때 뒤에서 차례로 읽는다. */
export class Content {
  readonly pages: (Folded & { source: string })[] = [];
  /** 읽지 못한 쪽이 있는가 */
  failed = false;
  /** 뒤쪽 쪽을 끝내 불러오지 못했다. 있는 쪽까지만 다룬다. */
  cut = false;
  /** 새로 읽은 쪽이 있거나 다 읽었을 때 불린다. */
  onProgress?: () => void;

  private engine: Engine;
  private texts: PageText[] = [];
  private reading: Promise<void> | undefined;

  constructor(engine: Engine) {
    this.engine = engine;
  }

  get complete(): boolean {
    return (this.engine.complete || this.cut) && this.pages.length === this.engine.pages.length;
  }

  /** 그림으로만 된 문서처럼 글자가 하나도 없는가 */
  get empty(): boolean {
    return this.pages.every((page) => !page.text);
  }

  textOf(page: number): Promise<PageText> {
    const known = this.texts[page];
    return known ? Promise.resolve(known) : this.engine.text(page);
  }

  /** 아직 정해지지 않은 쪽이 있으면 거기까지만 읽는다. 쪽이 늘면 다시 부른다. */
  read(): Promise<void> {
    return (this.reading ??= this.readPages().finally(() => (this.reading = undefined)));
  }

  private async readPages(): Promise<void> {
    let reported = performance.now();
    let rested = reported;
    while (this.pages.length < this.engine.pages.length) {
      const text = await this.engine.text(this.pages.length).catch((error): PageText => {
        console.error(error);
        this.failed = true;
        return { text: '', boxes: () => [] };
      });
      this.texts.push(text);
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
