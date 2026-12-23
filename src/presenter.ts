import type { Deck, Move } from './deck.ts';
import { button, element } from './dom.ts';
import type { Engine } from './engines/types.ts';
import type { Notes } from './notebook.ts';
import { prefs, stepSize } from './prefs.ts';
import { Slide } from './slide.ts';
import { bindNote } from './notes-pane.ts';

/** 발표를 시작한 뒤 지난 시간 */
class Stopwatch {
  private before = 0;
  private since: number | undefined = performance.now();

  get running(): boolean {
    return this.since !== undefined;
  }

  get seconds(): number {
    return Math.floor((this.before + (this.since === undefined ? 0 : performance.now() - this.since)) / 1000);
  }

  toggle(): void {
    if (this.since === undefined) this.since = performance.now();
    else {
      this.before += performance.now() - this.since;
      this.since = undefined;
    }
  }

  reset(): void {
    this.before = 0;
    if (this.running) this.since = performance.now();
  }
}

const two = (n: number) => String(n).padStart(2, '0');
const duration = (s: number) => `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;

export interface PresenterActions {
  go(move: Move): void;
  swap(): void;
  toggleFit(): void;
}

/** 발표자 화면: 현재 페이지, 다음 페이지, 노트, 시간 */
export class PresenterView {
  private watch = new Stopwatch();
  private elapsed = element('span', { className: 'elapsed' });
  private clock = element('span', { className: 'clock' });
  private place = element('span', { className: 'place' });
  private news = element('span', { className: 'news' });
  private banner = element('div', { className: 'banner', hidden: true });
  private now: Slide;
  private next: Slide;
  private nextBox: HTMLElement;
  private nextTitle = element('span');
  private screens: HTMLElement[];
  private fitButton: HTMLButtonElement;
  private swapButton: HTMLButtonElement;
  private covers: Record<'black' | 'white', HTMLButtonElement>;
  private note: { show(page: number): void };
  private host: HTMLElement;
  private deck: Deck;
  private engine: Engine;
  private ticking: number;
  /** 청중 화면의 상태. 청중 화면이 없으면 undefined */
  audience: { shown: number | undefined; failed: boolean } | undefined;

  constructor(host: HTMLElement, engine: Engine, deck: Deck, notebook: Notes, { go, swap, toggleFit }: PresenterActions) {
    this.host = host;
    this.deck = deck;
    this.engine = engine;
    const pause = button('멈춤', () => {
      this.watch.toggle();
      pause.textContent = this.watch.running ? '멈춤' : '계속';
      this.tick();
    });
    const reset = button('초기화', () => {
      this.watch.reset();
      this.tick();
    });
    this.fitButton = button('', toggleFit);
    this.swapButton = button('화면 바꾸기', swap, { title: '발표자 화면과 청중 화면을 서로 바꿉니다' });
    this.covers = {
      black: button('검은 화면', () => go('black'), { title: 'B' }),
      white: button('흰 화면', () => go('white'), { title: 'W' }),
    };

    const nowBox = element('div', { className: 'screen' });
    this.nextBox = element('div', { className: 'screen' });
    this.screens = [nowBox, this.nextBox];
    this.now = new Slide(nowBox, engine, true);
    this.next = new Slide(this.nextBox, engine, false);
    this.now.onShown = this.next.onShown = () => this.report();
    nowBox.onclick = () => go('next');

    const text = element('textarea', { ariaLabel: '발표노트' });
    text.style.fontSize = `${prefs().presenterNoteSize}px`;
    const resize = (by: number) => () => (text.style.fontSize = `${stepSize('presenterNoteSize', by)}px`);
    const noteState = element('span', { className: 'note-state' });
    this.note = bindNote(text, noteState, notebook);

    host.classList.add('presenter');
    host.replaceChildren(
      element('header', {}, this.elapsed, pause, reset, this.clock, this.place, this.news),
      this.banner,
      element(
        'div',
        { className: 'panes' },
        element('section', { className: 'now' }, element('div', { className: 'frame' }, nowBox)),
        element(
          'section',
          { className: 'side' },
          element('h3', {}, this.nextTitle),
          element('div', { className: 'frame' }, this.nextBox),
          element('h3', {}, '노트', noteState, button('가−', resize(-1), { ariaLabel: '노트 글자 작게' }), button('가+', resize(1), { ariaLabel: '노트 글자 크게' })),
          text,
        ),
      ),
      element(
        'footer',
        {},
        button('◀ 이전', () => go('previous')),
        button('다음 ▶', () => go('next')),
        this.covers.black,
        this.covers.white,
        this.fitButton,
        this.swapButton,
        button('발표 끝내기', () => go('end'), { className: 'end', title: 'Esc' }),
      ),
    );
    this.ticking = window.setInterval(() => this.tick(), 500);
    this.tick();
    this.update();
  }

  update(): void {
    const { deck, engine } = this;
    const { page, stop, fit, cover, ended } = deck.position;
    for (const screen of this.screens) screen.style.setProperty('--ratio', String(deck.screen.width / deck.screen.height));
    this.now.show(deck.position);
    const next = deck.nextPage;
    this.nextBox.style.visibility = next === undefined ? 'hidden' : '';
    if (next !== undefined) this.next.show({ ...deck.position, page: next, stop: 0 });
    this.showNote();

    const total = `${engine.pages.length}${engine.complete ? '' : '…'}`;
    const within = deck.stops > 1 ? ` · 페이지 안 ${stop + 1}/${deck.stops}` : '';
    this.place.textContent = [engine.placeOf?.(page), `${page + 1} / ${total}페이지${within}`].filter(Boolean).join(' · ');
    this.fitButton.textContent = fit === 'page' ? '폭 맞춤' : '페이지 맞춤';
    this.swapButton.hidden = !this.audience;
    this.covers.black.ariaPressed = String(cover === 'black');
    this.covers.white.ariaPressed = String(cover === 'white');
    this.nextTitle.textContent =
      next !== undefined ? `다음 ${engine.placeOf?.(next) ?? `${next + 1}페이지`}` : ended ? '끝 화면을 보여 주는 중' : engine.complete ? '마지막 페이지' : '다음 페이지를 불러오는 중';
    this.report();
  }

  showNote(): void {
    this.note.show(this.deck.position.page);
  }

  pagesAdded(): void {
    this.now.pagesAdded();
    this.update();
  }

  /** 발표자에게 알릴 일을 위쪽에 띄운다. */
  notify(text: string, ...choices: [string, () => void][]): void {
    this.banner.hidden = false;
    const close = () => (this.banner.hidden = true);
    this.banner.replaceChildren(
      text,
      ...[...choices, ['닫기', () => {}] as [string, () => void]].map(([label, act]) =>
        button(label, () => {
          close();
          act();
        }),
      ),
    );
  }

  close(): void {
    clearInterval(this.ticking);
    this.now.close();
    this.next.close();
    this.host.classList.remove('presenter');
    this.host.replaceChildren();
  }

  /** 아직 화면에 나타나지 않은 것을 알린다. */
  report(): void {
    const { audience, deck } = this;
    const { cover, page } = deck.position;
    const waiting = !this.now.settled || (deck.nextPage !== undefined && !this.next.settled);
    this.news.textContent = !audience
      ? '청중 화면 없음'
      : audience.failed
        ? '청중 화면에 문서를 띄우지 못했습니다. 발표를 끝내고 다시 시작해 주세요.'
        : audience.shown === undefined
          ? '청중 화면을 준비하는 중'
          : audience.shown !== page
            ? '청중 화면에 그리는 중'
            : cover
              ? `청중 화면을 ${cover === 'black' ? '검게' : '희게'} 가림`
              : waiting
                ? '다음 페이지를 그리는 중'
                : '';
  }

  private tick(): void {
    this.elapsed.textContent = duration(this.watch.seconds);
    this.elapsed.classList.toggle('paused', !this.watch.running);
    this.clock.textContent = new Date().toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
  }
}
