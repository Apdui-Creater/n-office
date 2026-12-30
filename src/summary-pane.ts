import type { Content } from './content.ts';
import { copyText } from './copy.ts';
import { button, element } from './dom.ts';
import { NO_TEXT } from './side.ts';
import { summarize, toText, type Length, type Sentence, type Summary } from './summary.ts';
import type { Mark, PageView } from './viewer.ts';

const LENGTH_NAMES: Record<Length, string> = { short: '짧게', normal: '보통', long: '자세히' };

/** 왼쪽 칸의 요약. 원문의 문장을 골라 보여 주고, 누르면 그 자리로 간다. */
export class SummaryPane {
  readonly body = element('div', { className: 'side-body summary' }, element('p', { className: 'side-note' }, '문서를 읽는 중입니다…'));
  private length: Length = 'normal';
  private asked = false;
  /** 눌러서 보고 있는 문장 */
  private pointed: Sentence | undefined;
  private view: PageView;
  private content: Content;
  private name: string;
  private search: (word: string) => void;

  constructor(view: PageView, content: Content, name: string, search: (word: string) => void) {
    this.view = view;
    this.content = content;
    this.name = name;
    this.search = search;
  }

  refresh(): void {
    if (this.asked || !this.content.complete) return;
    this.asked = true;
    this.draw();
  }

  async marksOn(page: number): Promise<Mark[]> {
    const { pointed } = this;
    if (pointed?.page !== page || this.body.hidden) return [];
    const text = await this.content.textOf(page);
    return text.boxes(pointed.from, pointed.to).map((box) => ({ box, strong: false }));
  }

  private draw(): void {
    if (this.content.empty) {
      this.body.replaceChildren(element('p', { className: 'side-note' }, NO_TEXT));
      return;
    }
    const summary = summarize(
      this.content.pages.map(({ source }) => source),
      this.length,
    );
    const lengths = (Object.entries(LENGTH_NAMES) as [Length, string][]).map(([length, label]) => {
      const choice = button(label, () => {
        this.length = length;
        this.draw();
      });
      choice.ariaPressed = String(length === this.length);
      return choice;
    });
    const copy = button('복사', () => void this.copy(summary, copy), { title: '페이지 번호와 함께 복사합니다' });
    const group = (title: string, ...parts: Node[]) => (parts.length ? [element('h4', {}, title), ...parts] : []);
    const pages = summary.pages.filter((sentence) => sentence !== undefined);
    this.body.replaceChildren(
      element('div', { className: 'buttons' }, ...lengths, copy),
      element('p', { className: 'side-note' }, '문서에 있는 문장을 그대로 골랐습니다. 앞뒤 맥락은 눌러서 원문으로 확인하세요.'),
      ...(summary.sentences.length ? [] : [element('p', { className: 'side-note' }, '핵심 문장으로 고를 만한 글이 없습니다.')]),
      ...group('핵심 문장', ...summary.sentences.map((sentence) => this.item(sentence))),
      ...group(
        '핵심어',
        ...(summary.keywords.length
          ? [element('div', { className: 'buttons' }, ...summary.keywords.map((word) => button(word, () => this.search(word))))]
          : []),
      ),
      ...group('페이지별 요점', ...pages.map((sentence) => this.item(sentence))),
    );
  }

  private item(sentence: Sentence): HTMLButtonElement {
    const { text, page, article, exception } = sentence;
    const item = button('', () => void this.go(sentence, item), { className: 'side-item found' });
    item.append(
      element('span', { className: 'side-page' }, `${this.content.placeOf(page)}${article ? ` · ${article}` : ''}`),
      element('span', {}, text),
      ...(exception ? [element('span', { className: 'exception' }, `예외: ${exception}`)] : []),
    );
    return item;
  }

  private async go(sentence: Sentence, item: HTMLElement): Promise<void> {
    this.body.querySelector('.current')?.classList.remove('current');
    item.classList.add('current');
    this.pointed = sentence;
    const box = (await this.content.textOf(sentence.page)).boxes(sentence.from, sentence.to)[0];
    if (box) this.view.reveal(sentence.page, box);
    else this.view.goTo(sentence.page);
    this.view.refreshMarks();
  }

  private async copy(summary: Summary, copy: HTMLButtonElement): Promise<void> {
    copy.textContent = this.content.copyBlocked
      ? '복사 막힌 문서'
      : await copyText(toText(summary, this.name)).then(
          () => '복사함',
          (error) => (console.error(error), '복사 실패'),
        );
    setTimeout(() => (copy.textContent = '복사'), 1500);
  }
}
