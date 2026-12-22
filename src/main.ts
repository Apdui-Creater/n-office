import { Content } from './content.ts';
import { dialogOpen } from './dialog.ts';
import { button, element } from './dom.ts';
import { openDocument } from './engines/index.ts';
import type { Limit } from './engines/types.ts';
import { DocumentError } from './errors.ts';
import { fingerprint } from './fingerprint.ts';
import { showHelp } from './help.ts';
import { drawIcons, fileIcon } from './icons.ts';
import { Indexer } from './indexer.ts';
import { Library } from './library.ts';
import { NotesPane } from './notes-pane.ts';
import { Notebook } from './notebook.ts';
import {
  documentName,
  onCleared,
  onCloseAsked,
  onJump,
  openLibrary,
  takeJump,
  onDocument,
  pickFiles,
  readDocument,
  releaseDocument,
  rememberDocument,
  saveView,
  type Jump,
  type ViewState,
} from './platform.ts';
import { applyListSize, prefs, savePrefs } from './prefs.ts';
import { showRecent } from './recent.ts';
import { showSettings } from './settings.ts';
import { Show, type Source } from './show.ts';
import { Side } from './side.ts';
import { PageView } from './viewer.ts';

const SAVE_DELAY = 500;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const scroller = $('view');
const pageInput = $<HTMLInputElement>('page');
const status = $('status');

let view: PageView | undefined;
let side: Side | undefined;
let content: Content | undefined;
let notes: NotesPane | undefined;
let source: Source | undefined;
let show: Show | undefined;

const indexer = new Indexer();
const library = new Library($('library'));
library.onBusy = (busy) => $('recent').classList.toggle('covered', busy);

/** 전체 검색 결과에서 연 문서는 찾은 자리로 간다. */
function jump({ page, query }: Jump): void {
  if (!view || !side) return;
  view.goTo(page);
  side.open('search');
  side.search.find(query, page);
}

function showPart(part: 'start' | 'message' | 'pages'): void {
  for (const id of ['start', 'message', 'pages']) $(id).hidden = id !== part;
  $('page-box').hidden = $('zoom-box').hidden = $('tool-box').hidden = $('side-toggle').hidden = $('show-start').hidden = part !== 'pages';
  document.body.dataset.part = part;
  if (part === 'start') {
    void showRecent($('recent'));
    void library.refresh();
  }
}

function showMessage(title: string, text: string, ...more: Node[]): void {
  $('message').replaceChildren(element('h2', {}, title), element('p', {}, text), ...more);
  showPart('message');
}

function showOpening(name: string, cancel: () => void): void {
  // 금방 열리는 문서에서 단추가 번쩍이지 않도록 조금 뒤에 나타난다.
  showMessage(name, '문서를 여는 중입니다…', button('취소', cancel, { className: 'late' }));
}

function askPassword(name: string, retry: boolean, cancel: () => void): Promise<string> {
  return new Promise((resolve) => {
    const input = element('input', { type: 'password', autocomplete: 'off', ariaLabel: '암호' });
    const form = element('form', {}, input, element('button', { type: 'submit' }, '열기'), button('취소', cancel));
    form.onsubmit = (event) => {
      event.preventDefault();
      showOpening(name, cancel);
      resolve(input.value);
    };
    showMessage(name, retry ? '암호가 맞지 않습니다. 다시 입력해 주세요.' : '암호가 걸린 문서입니다. 암호를 입력해 주세요.', form);
    input.focus();
  });
}

/** 표시 제한. 해당 쪽이 있으면 누를 때마다 다음 쪽으로 간다. */
function limitItem(limit: Limit): HTMLElement {
  const { text, detail = '', pages } = limit;
  if (!pages) return element('span', { title: detail }, text);
  return button(
    text,
    () => {
      if (!view) return;
      const now = view.current;
      view.goTo(pages.find((page) => page > now) ?? pages[0]);
    },
    { title: detail, className: 'limit' },
  );
}

/** 보던 쪽과 확대율을 되살리고, 바뀌면 잠시 뒤 저장한다. */
class ViewMemory {
  private timer: number | undefined;
  /** 아직 불러오지 않아 기다리는 쪽 */
  private waiting: number | undefined;
  private view: PageView;
  private side: Side;

  constructor(view: PageView, side: Side, saved: ViewState | null) {
    this.view = view;
    this.side = side;
    if (!saved) {
      const { fit, pane } = prefs();
      if (pane) side.show(pane);
      if (fit === 'actual') view.setScale(1);
      else view.setFit(fit);
      return;
    }
    if (saved.pane) side.show(saved.pane);
    if (saved.fit) view.setFit(saved.fit);
    else view.setScale(saved.scale);
    if (saved.page > 0) this.waiting = saved.page;
  }

  /** 기다리는 쪽이 준비됐으면 간다. 그사이 사용자가 직접 움직였으면 그대로 둔다. */
  arrive(complete: boolean): void {
    if (this.waiting === undefined) return;
    if (this.view.current === 0) {
      if (!complete && this.waiting >= this.view.pageCount) return;
      this.view.goTo(this.waiting);
    }
    this.waiting = undefined;
  }

  get notice(): string {
    return this.waiting === undefined ? '' : `지난번에 본 ${this.waiting + 1}쪽을 불러오는 중`;
  }

  changed(): void {
    if (this.waiting !== undefined) return;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      const { current: page, scale, fit } = this.view;
      saveView({ page, scale, fit, pane: this.side.pane }).catch(console.error);
    }, SAVE_DELAY);
  }
}

async function load(): Promise<void> {
  const name = await documentName();
  if (!name) {
    showPart('start');
    // 지난번에 다 하지 못한 색인을 이어서 한다.
    return indexer.work();
  }
  document.title = `${name} - N-office`;
  document.body.dataset.state = 'opening';
  status.replaceChildren();
  const abort = new AbortController();
  const { signal } = abort;
  const cancel = async () => {
    abort.abort();
    await releaseDocument();
    document.title = 'N-office';
    delete document.body.dataset.state;
    showPart('start');
  };
  showOpening(name, () => void cancel());
  const started = performance.now();
  try {
    const data = await readDocument();
    // 엔진이 data 를 가져가므로, 노트를 찾을 고유값과 청중 화면에 보낼 사본을 먼저 만든다.
    const file = new Blob([data]);
    const hash = await fingerprint(data);
    let password = '';
    const engine = await openDocument(data, {
      signal,
      askPassword: async (retry) => (password = await askPassword(name, retry, () => void cancel())),
    });
    if (signal.aborted) return engine.close();
    // 기록을 읽지 못해도 문서는 보여 준다.
    const saved = await rememberDocument(prefs().keepRecent).catch((error) => (console.error(error), null));
    const to = await takeJump().catch((error) => (console.error(error), null));
    if (signal.aborted) return engine.close();
    if (to && saved) saved.page = 0;
    showPart('pages');
    const current = (view = new PageView(scroller, $('pages'), engine));
    const words = (content = new Content(engine));
    const panel = (side = new Side($('side'), current, engine, words, name));
    const memory = new ViewMemory(current, panel, saved);
    const notebook = new Notebook(engine, words, name, hash);
    const pane = (notes = new NotesPane($('notes'), current, notebook));
    source = { engine, notebook, file, password };
    let firstPage = '';

    const refresh = () => {
      if (document.activeElement !== pageInput) pageInput.value = String(current.current + 1);
      $('page-count').textContent = engine.complete ? String(current.pageCount) : `${current.pageCount}…`;
      $('zoom').textContent = `${Math.round(current.scale * 100)}%`;
      panel.update();
      pane.update();
      memory.changed();
    };
    let handedOver = false;
    const report = (error?: unknown) => {
      words.cut = error !== undefined;
      current.addPages();
      panel.pagesAdded();
      notebook.pagesAdded();
      show?.pagesAdded();
      memory.arrive(engine.complete || error !== undefined);
      const notes = [error ? '뒤쪽 일부를 불러오지 못했습니다' : '', memory.notice, firstPage].filter(Boolean);
      status.replaceChildren(...engine.limits.map(limitItem), ...notes.map((note) => element('span', {}, note)));
      if (engine.complete && !handedOver) {
        handedOver = true;
        indexer.opened(words, hash, password !== '');
      }
      document.body.dataset.state = error ? 'partial' : engine.complete ? 'complete' : 'loading';
    };
    current.onChange = refresh;
    panel.onChange = () => {
      $('side-toggle').ariaPressed = String(!!panel.pane);
      memory.changed();
    };
    pane.onToggle = (open) => {
      $('notes-toggle').ariaPressed = String(open);
      savePrefs({ notesOpen: open });
    };
    $('side-toggle').ariaPressed = String(!!panel.pane);
    $('notes-toggle').ariaPressed = String(pane.open);
    notebook.onChange = () => {
      pane.refresh();
      show?.notesChanged();
      panel.noted = (page) => notebook.textAt(page) !== '';
    };
    current.onFirstDraw = () => {
      firstPage = `첫 쪽 ${((performance.now() - started) / 1000).toFixed(1)}초`;
      report();
    };
    engine.onProgress = report;
    notebook.open().catch((error) => {
      console.error(error);
      pane.fail();
    });
    report();
    refresh();
    scroller.focus();
    if (to) jump(to);
  } catch (error) {
    if (signal.aborted) return;
    const known = error instanceof DocumentError;
    if (!known) console.error(error);
    // 창을 비워 두어, 다시 열거나 다른 문서를 열면 이 창을 쓰게 한다.
    await releaseDocument().catch(console.error);
    showMessage(
      known ? error.title : '문서를 읽을 수 없습니다',
      known ? error.message : '파일이 옮겨졌거나 읽을 권한이 없습니다. 위치를 확인한 뒤 다시 열어 주세요.',
      button('다른 문서 열기', () => void pickFiles()),
    );
    document.body.dataset.state = 'failed';
  }
}

let starting = false;

/** 발표하는 동안 문서 화면은 크기와 자리를 그대로 둔 채 가려 둔다. */
async function startShow(how: 'dialog' | 'first' | 'current' | 'presenter'): Promise<void> {
  if (!view || !source || show || starting) return;
  starting = true;
  const from = source;
  const started = await Show.start(from, view.current, how).catch((error) => (console.error(error), undefined));
  starting = false;
  if (!started) {
    if (from.notebook.needsReview) notes?.review(true);
    return;
  }
  show = started;
  const body = $('body');
  body.style.cssText = `position:absolute;visibility:hidden;width:${body.offsetWidth}px;height:${body.offsetHeight}px`;
  show.onEnd = (page) => {
    show = undefined;
    body.style.cssText = '';
    view?.goTo(page);
    // 창 크기가 돌아오면서 자리가 어긋날 수 있어 한 번 더 맞춘다.
    setTimeout(() => view?.goTo(page), 300);
    notes?.refresh();
    scroller.focus();
  };
}

/** 결과를 단추에 잠깐 보여 준다. 상태 줄은 문서 안내에 쓰고 있다. */
async function copyPage(): Promise<void> {
  if (!view || !content) return;
  const { text } = await content.textOf(view.current);
  let label = '글자 없음';
  if (text.trim()) {
    label = await navigator.clipboard.writeText(text).then(
      () => '복사함',
      (error) => (console.error(error), '복사 실패'),
    );
  }
  $('copy-label').textContent = label;
  setTimeout(() => ($('copy-label').textContent = '글 복사'), 1500);
}

/** 기록을 지웠을 수 있으므로 닫은 뒤 시작 화면을 고친다. */
async function openSettings(): Promise<void> {
  await showSettings();
  if (!$('start').hidden) showPart('start');
}

$('open').onclick = $('open-big').onclick = () => void pickFiles();
$('page-previous').onclick = () => view?.goTo(view.current - 1);
$('page-next').onclick = () => view?.goTo(view.current + 1);
$('zoom-in').onclick = () => view?.setScale(view.scale * 1.1);
$('zoom-out').onclick = () => view?.setScale(view.scale / 1.1);
$('fit-width').onclick = () => view?.setFit('width');
$('fit-page').onclick = () => view?.setFit('page');
$('side-toggle').onclick = () => side?.toggle();
$('search-open').onclick = () => side?.open('search');
$('notes-toggle').onclick = () => notes?.toggle();
$('show-start').onclick = () => void startShow('dialog');
$('library-open').onclick = () => void openLibrary();
$('settings').onclick = () => void openSettings();
$('help').onclick = () => void showHelp();
$('copy').onclick = () => void copyPage();
pageInput.onchange = () => {
  const page = Number.parseInt(pageInput.value, 10);
  if (page > 0) view?.goTo(page - 1);
  pageInput.blur();
};

scroller.addEventListener(
  'wheel',
  (event) => {
    if (!event.ctrlKey || !view) return;
    event.preventDefault();
    view.setScale(view.scale * (event.deltaY < 0 ? 1.1 : 1 / 1.1));
  },
  { passive: false },
);

// 새로 고침은 발표와 쓰던 노트를 끊는다. 이 창에서는 쓸 일이 없으므로 먼저 막는다.
window.addEventListener(
  'keydown',
  (event) => {
    if (event.key === 'F5' || (event.ctrlKey && event.code === 'KeyR')) event.preventDefault();
  },
  { capture: true },
);

window.addEventListener('keydown', (event) => {
  if (dialogOpen()) return;
  if (event.ctrlKey && event.key.toLowerCase() === 'o') {
    event.preventDefault();
    void pickFiles();
    return;
  }
  if (event.key === 'F1') {
    event.preventDefault();
    if (!show) void showHelp();
    return;
  }
  if (event.ctrlKey && event.shiftKey && event.code === 'KeyF') {
    event.preventDefault();
    if (view) void openLibrary();
    else library.focus();
    return;
  }
  if (!view || !side) return;
  if (event.ctrlKey && event.key.toLowerCase() === 'f') {
    event.preventDefault();
    side.open('search');
    return;
  }
  if (event.key === 'F5') {
    void startShow(event.altKey ? 'presenter' : event.shiftKey ? 'current' : 'first');
    return;
  }
  if (event.key === 'F3') {
    event.preventDefault();
    side.search.step(event.shiftKey ? -1 : 1);
    return;
  }
  if (event.key === 'Escape' && side.pane) {
    side.close();
    scroller.focus();
    return;
  }
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
  const moves: Record<string, () => void> = {
    PageDown: () => view!.goTo(view!.current + 1),
    PageUp: () => view!.goTo(view!.current - 1),
    Home: () => view!.goTo(0),
    End: () => view!.goTo(view!.pageCount - 1),
  };
  const move = moves[event.key];
  if (!move) return;
  event.preventDefault();
  move();
});

onDocument(() => void load());
onJump(() => void takeJump().then((to) => to && view && jump(to)));
onCleared(() => {
  source?.notebook.reset().catch((error) => {
    console.error(error);
    notes?.fail();
  });
});
onCloseAsked(() => void show?.askClose());
drawIcons(document);
$('formats').append(...['hwp', 'hwpx', 'pptx', 'pdf', 'docx'].map((kind) => fileIcon(`.${kind}`)));
applyListSize();
void load();

// 다른 창에서 문서를 열면 목록이 바뀐다.
window.addEventListener('focus', () => {
  if (!$('start').hidden && !$('recent').contains(document.activeElement)) void showRecent($('recent'));
});
