import { Deck, firstPage, Keys, move, type Move, type ShowFit } from './deck.ts';
import { ask, dialogOpen } from './dialog.ts';
import { button, element } from './dom.ts';
import type { Engine } from './engines/types.ts';
import { audienceLabelOf, openLink, type FromAudience, type Shown, type ToAudience } from './link.ts';
import type { Notes } from './notebook.ts';
import { endShow, placeShow, screens, windowLabel, type Screen } from './platform.ts';
import { prefs, savePrefs } from './prefs.ts';
import { PresenterView } from './presenter.ts';
import { AudienceStage } from './slide.ts';

const WATCH_SCREENS = 1000;

/** 발표에 쓰는 문서. 청중 화면은 같은 내용을 따로 연다. */
export interface Source {
  engine: Engine;
  notebook: Notes;
  /** 청중 화면이 따로 열 내용. 문서를 돌리면 바뀐다. */
  content: Shown;
}

interface Plan {
  page: number;
  fit: ShowFit;
  /** 이 창이 갈 모니터 */
  main: Screen;
  /** 이 창을 발표자 화면으로 쓴다. 아니면 이 창이 청중 화면이다. */
  presenter: boolean;
  /** 청중 화면을 따로 띄울 모니터 */
  audience: Screen | undefined;
}

const sameSpot = (a: Screen, b: Screen) =>
  a.name === b.name && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height && a.scale === b.scale;

/** 노트북 화면이 아닌 쪽을 청중에게 보여 준다. */
const outside = (all: Screen[]) => all.find((s) => !s.primary) ?? all[0];

/** 시작하기 전에 어느 모니터에 무엇이 뜨는지 보여 주고 고르게 한다. 그만두면 undefined. */
function choose(all: Screen[], first: number, current: number, fromStart: boolean): Promise<Plan | undefined> {
  return new Promise((resolve) => {
    let audience = outside(all);
    const many = all.length > 1;
    const { showFit, presenter, askBeforeEnd } = prefs();
    const check = (label: string, checked: boolean) => {
      const input = element('input', { type: 'checkbox', checked });
      return { input, row: element('label', {}, input, label) };
    };
    const useNotes = check(many ? '발표자 화면 함께 쓰기' : '발표자 화면으로 연습하기 (청중 화면 없음)', many && presenter);
    const width = check('폭 맞춤 (세로 문서를 크게 보여 주고 화면 단위로 내려갑니다)', showFit === 'width');
    const asking = check('끝내기 전에 묻기', askBeforeEnd);
    const map = element('div', { className: 'screen-map' });
    const dialog = element('dialog', { className: 'show-start' });

    const draw = () => {
      const left = Math.min(...all.map((s) => s.x));
      const top = Math.min(...all.map((s) => s.y));
      const right = Math.max(...all.map((s) => s.x + s.width));
      const bottom = Math.max(...all.map((s) => s.y + s.height));
      const scale = Math.min(420 / (right - left), 150 / (bottom - top));
      map.style.width = `${(right - left) * scale}px`;
      map.style.height = `${(bottom - top) * scale}px`;
      map.replaceChildren(
        ...all.map((screen) => {
          const shows = screen === audience ? '청중 화면' : useNotes.input.checked && screen === partner() ? '발표자 화면' : '쓰지 않음';
          const box = element('div', { className: screen === audience ? 'chosen' : '' }, shows, element('small', {}, `${screen.width}×${screen.height}`));
          box.style.cssText = `left:${(screen.x - left) * scale}px;top:${(screen.y - top) * scale}px;width:${screen.width * scale}px;height:${screen.height * scale}px`;
          return box;
        }),
      );
    };
    const partner = () => all.find((s) => s !== audience && s.primary) ?? all.find((s) => s !== audience);
    const close = (plan?: Plan) => {
      dialog.remove();
      resolve(plan);
    };
    const start = (page: number) => {
      const withNotes = useNotes.input.checked;
      const fit = width.input.checked ? 'width' : 'page';
      savePrefs({ showFit: fit, askBeforeEnd: asking.input.checked, ...(many && { presenter: withNotes }) });
      close(
        withNotes
          ? { page, fit, presenter: true, main: many ? partner()! : all[0], audience: many ? audience : undefined }
          : { page, fit, presenter: false, main: audience, audience: undefined },
      );
    };
    useNotes.input.onchange = draw;
    const starts = [
      button('처음부터', () => start(first), { title: 'F5' }),
      button(`지금 페이지부터 (${current + 1}페이지)`, () => start(current), { title: 'Shift+F5' }),
    ];
    dialog.append(
      element('h2', {}, '발표 시작'),
      ...(many
        ? [
            map,
            button('청중 화면 모니터 바꾸기', () => {
              audience = all[(all.indexOf(audience) + 1) % all.length];
              draw();
            }),
          ]
        : []),
      useNotes.row,
      width.row,
      asking.row,
      element('div', { className: 'buttons' }, button('취소', () => close()), ...starts),
    );
    dialog.oncancel = () => close();
    draw();
    document.body.append(dialog);
    dialog.showModal();
    starts[fromStart ? 0 : 1].focus();
  });
}

/** 발표 한 번. 이 창이 발표를 이끌고, 끝나면 원래 화면으로 돌아온다. */
export class Show {
  /** 발표를 끝낸 뒤 마지막으로 보여 준 페이지와 함께 불린다. */
  onEnd?: (page: number) => void;
  private root = element('div', { id: 'show' });
  private deck: Deck;
  private keys = new Keys();
  private plan: Plan;
  private source: Source;
  private stage: AudienceStage | undefined;
  private presenter: PresenterView | undefined;
  private link: BroadcastChannel | undefined;
  private shown: number | undefined;
  private failed = false;
  private known: Screen[];
  /** 청중 화면을 띄우겠느냐고 이미 물은 모니터 구성 */
  private offered = false;
  private watching: number | undefined;
  private awake: WakeLockSentinel | undefined;
  private size: ResizeObserver;
  private ending = false;

  /** 시작하지 않기로 하면 undefined */
  static async start(source: Source, current: number, how: 'dialog' | 'first' | 'current' | 'presenter'): Promise<Show | undefined> {
    const { notebook } = source;
    if (notebook.needsReview) {
      const answer = await ask(
        '확인하지 않은 노트가 있습니다',
        `문서가 바뀌어 노트 ${notebook.unsureCount}개의 연결을 확인해야 합니다. 그대로 발표하면 노트가 빠지거나 다른 페이지에 나올 수 있습니다.`,
        '먼저 확인하기',
        '그대로 발표',
      );
      if (answer !== 1) return undefined;
    }
    const all = await screens();
    const first = firstPage(source.engine);
    const page = how === 'first' || how === 'presenter' ? first : current;
    // 모니터가 하나면 고를 것이 없으므로 단축키로는 바로 시작한다.
    const plan: Plan | undefined =
      how !== 'dialog' && all.length === 1
        ? { page, fit: prefs().showFit, main: all[0], presenter: how === 'presenter', audience: undefined }
        : await choose(all, first, current, how !== 'current');
    return plan && new Show(source, plan, all);
  }

  private constructor(source: Source, plan: Plan, known: Screen[]) {
    this.source = source;
    this.plan = plan;
    this.known = known;
    this.deck = new Deck(source.engine, plan.page, plan.fit, plan.audience ?? plan.main);
    this.deck.onChange = () => this.update();
    document.body.append(this.root);
    window.addEventListener('keydown', this.pressed, { capture: true });
    document.addEventListener('visibilitychange', this.stayAwake);
    this.size = new ResizeObserver(() => {
      const { clientWidth: width, clientHeight: height } = this.root;
      if (!this.plan.audience && !this.plan.presenter && width && height) this.deck.setScreen({ width, height });
    });
    this.size.observe(this.root);
    this.buildView();
    void this.stayAwake();
    this.place().catch((error) => {
      console.error(error);
      void this.end();
    });
    this.watching = window.setInterval(() => void this.watchScreens(), WATCH_SCREENS);
  }

  pagesAdded(): void {
    this.stage?.slide.pagesAdded();
    this.presenter?.pagesAdded();
  }

  /** 노트를 저장했거나 고쳤을 때 부른다. */
  notesChanged(): void {
    this.presenter?.showNote();
  }

  /** 창을 닫으려 할 때 */
  /** 발표를 끝내고 창을 닫기로 했으면 발표를 끝내고 참을 돌려준다. */
  async askClose(): Promise<boolean> {
    if (dialogOpen()) return false;
    const answer = await ask('발표 중입니다', '발표를 끝내고 문서를 닫을까요?', '계속 발표', '끝내고 닫기');
    if (answer !== 1) return false;
    await this.end();
    return true;
  }

  private buildView(): void {
    this.stage?.close();
    this.presenter?.close();
    this.stage = this.presenter = undefined;
    const { engine, notebook } = this.source;
    if (this.plan.presenter) {
      this.presenter = new PresenterView(this.root, engine, this.deck, notebook, {
        go: this.go,
        swap: () => void this.swap(),
        toggleFit: () => this.toggleFit(),
      });
    } else {
      this.stage = new AudienceStage(this.root, engine, this.go);
    }
    this.update();
  }

  private go = (to: Move): void => {
    if (to === 'end') void this.askEnd();
    else move(this.deck, to);
  };

  private pressed = (event: KeyboardEvent): void => {
    if (dialogOpen()) return;
    event.stopPropagation();
    const writing = event.target instanceof HTMLTextAreaElement;
    // 노트를 쓰는 중에도 리모컨은 페이지를 넘긴다. 나머지 키는 글을 쓰는 데 쓴다.
    if (writing && !['PageDown', 'PageUp', 'Escape'].includes(event.key)) return;
    if (writing && event.key === 'Escape') {
      event.preventDefault();
      (event.target as HTMLElement).blur();
      return;
    }
    // Tab 과 단추를 누르는 키는 그대로 둔다.
    if (event.key === 'Tab' || event.altKey) return;
    if (event.ctrlKey || event.metaKey) return event.preventDefault();
    if (event.target instanceof HTMLButtonElement && ['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    if (!event.repeat) this.press(event);
  };

  private press(key: { key: string; code: string }): void {
    const to = this.keys.press(key);
    if (to) this.go(to);
  }

  private toggleFit(): void {
    const fit = this.deck.position.fit === 'page' ? 'width' : 'page';
    savePrefs({ showFit: fit });
    this.deck.setFit(fit);
  }

  private update(): void {
    this.stage?.show(this.deck.position);
    if (this.presenter) {
      this.presenter.audience = this.plan.audience && { shown: this.shown, failed: this.failed };
      this.presenter.update();
    }
    this.send({ kind: 'position', position: this.deck.position });
  }

  private send(message: ToAudience): void {
    this.link?.postMessage(message);
  }

  /** 계획대로 창을 모니터에 놓는다. */
  private async place(): Promise<void> {
    const { main, audience } = this.plan;
    if (audience && !this.link) {
      this.link = openLink(audienceLabelOf(windowLabel()));
      this.link.onmessage = ({ data }: MessageEvent<FromAudience>) => this.hear(data);
    }
    if (audience) this.deck.setScreen(audience);
    this.update();
    await placeShow(main.name, audience?.name ?? null);
  }

  private hear(message: FromAudience): void {
    if (message.kind === 'hello') {
      this.send({ kind: 'document', content: this.source.content });
      this.send({ kind: 'position', position: this.deck.position });
    } else if (message.kind === 'size') {
      if (this.plan.audience) this.deck.setScreen(message.size);
    } else if (message.kind === 'press') this.press(message);
    else if (message.kind === 'move') this.go(message.move);
    else {
      if (message.kind === 'shown') this.shown = message.page;
      else this.failed = true;
      if (this.presenter?.audience) Object.assign(this.presenter.audience, { shown: this.shown, failed: this.failed });
      this.presenter?.report();
    }
  }

  private async swap(): Promise<void> {
    const { main, audience } = this.plan;
    if (!audience) return;
    this.plan = { ...this.plan, main: audience, audience: main };
    await this.place().catch(console.error);
  }

  /** 모니터를 뽑거나 꽂거나 자리와 배율을 바꾸면 화면을 다시 맞춘다. */
  private async watchScreens(): Promise<void> {
    const now = await screens().catch(() => []);
    if (this.ending || !now.length) return;
    const before = this.known;
    if (now.length === before.length && now.every((screen, i) => sameSpot(screen, before[i]))) return;
    this.known = now;
    if (now.length !== before.length) this.offered = false;

    const { main, audience, presenter } = this.plan;
    const again = (screen: Screen | undefined) => screen && now.find(({ name }) => name === screen.name);
    const nextMain = again(main);
    const nextAudience = again(audience);
    if (audience && !nextAudience) {
      this.plan = { ...this.plan, main: nextMain ?? now[0], audience: undefined };
      this.presenter?.notify('청중 화면 모니터가 분리되었습니다. 페이지와 시간은 그대로 이어집니다.');
    } else if (audience && !nextMain) {
      // 남은 화면은 청중이 보고 있으므로 발표자 화면을 띄우지 않는다.
      this.plan = { ...this.plan, main: nextAudience!, audience: undefined, presenter: false };
      this.buildView();
    } else {
      this.plan = { ...this.plan, main: nextMain ?? now[0], audience: nextAudience };
    }
    await this.place().catch(console.error);

    if (presenter && this.plan.presenter && !this.plan.audience && now.length > 1 && !this.offered) {
      this.offered = true;
      this.presenter?.notify('모니터가 연결되었습니다. 청중 화면을 띄울까요?', ['띄우기', () => void this.showAudience()]);
    }
  }

  private async showAudience(): Promise<void> {
    const { main } = this.plan;
    const audience = this.known.find((s) => s.name !== main.name && !s.primary) ?? this.known.find((s) => s.name !== main.name);
    if (!audience) return;
    this.plan = { ...this.plan, audience };
    await this.place().catch(console.error);
  }

  /** 발표하는 동안 화면이 꺼지지 않게 한다. 창이 가려졌다 나오면 다시 부탁해야 한다. */
  private stayAwake = async (): Promise<void> => {
    if (document.visibilityState !== 'visible') return;
    const lock = await navigator.wakeLock?.request('screen').catch(() => undefined);
    if (this.ending) void lock?.release();
    else this.awake = lock;
  };

  private async askEnd(): Promise<void> {
    if (dialogOpen()) return;
    if (prefs().askBeforeEnd && (await ask('발표를 끝낼까요?', '문서 화면으로 돌아갑니다.', '계속 발표', '끝내기')) !== 1) return;
    await this.end();
  }

  private async end(): Promise<void> {
    if (this.ending) return;
    this.ending = true;
    clearInterval(this.watching);
    this.size.disconnect();
    window.removeEventListener('keydown', this.pressed, { capture: true });
    document.removeEventListener('visibilitychange', this.stayAwake);
    void this.awake?.release();
    this.link?.close();
    await endShow().catch(console.error);
    this.stage?.close();
    this.presenter?.close();
    this.root.remove();
    this.onEnd?.(this.deck.position.page);
  }
}
