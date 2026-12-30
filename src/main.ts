import { BundleEditor, type Draft } from './bundle/editor.ts';
import { JoinedEngine, openMember, type Member } from './bundle/joined.ts';
import { JoinedNotes } from './bundle/notes.ts';
import { Comparer } from './compare/comparer.ts';
import { Content } from './content.ts';
import { copyText } from './copy.ts';
import { drawDefaultsNotice } from './default-apps.ts';
import { ask, askSecret, dialogOpen } from './dialog.ts';
import { button, element, toolCards } from './dom.ts';
import { LIGHTS } from './lights.ts';
import { detectFormat, detectImage, type Format, type ImageKind } from './detect.ts';
import { openDocument } from './engines/index.ts';
import type { Engine, Limit } from './engines/types.ts';
import { canEdit, Desk } from './edit/desk.ts';
import type { Spot } from './edit/editor.ts';
import { pageOf, spotOf } from './edit/spot.ts';
import { DocumentError } from './errors.ts';
import { toolsFor, type Group } from './file-tools.ts';
import { DECK_EXITS, DECK_TOOLS, DeckBench, type DeckTool } from './deck/bench.ts';
import { HWP_EXITS, HWP_TOOLS, HwpBench, hwpIcon, type HwpTool } from './hwp/bench.ts';
import { fingerprint } from './fingerprint.ts';
import { drawIcons, fileIcon } from './icons.ts';
import { Indexer } from './indexer.ts';
import { bytes, type Tool } from './images/edit.ts';
import { Photo } from './images/photo.ts';
import { Tools, TOOLS } from './images/tools.ts';
import { Library } from './library.ts';
import type { Shown } from './link.ts';
import { Marker, swatches, type Stroke } from './marker.ts';
import { NotesPane } from './notes-pane.ts';
import { Notebook } from './notebook.ts';
import {
  bundles,
  closeWindow,
  documentName,
  fillScreen,
  goToImage,
  imagePlace,
  onCleared,
  onCloseAsked,
  onFullEnded,
  onImagesAdded,
  isHome,
  onJump,
  onTask,
  removeBundle,
  setBenchKind,
  showHome,
  takeFresh,
  takeTask,
  viewBundle,
  type ImageFile,
  openPanel,
  latestVersion,
  takeJump,
  titleBundle,
  newDocument,
  onDocument,
  pickFiles,
  readDocument,
  readImage,
  releaseDocument,
  removeImage,
  rememberDocument,
  saveView,
  type Jump,
  type ViewState,
  useTabKeys,
} from './platform.ts';
import { tasksOf, type Task } from './tasks.ts';
import { Organizer, PDF_TOOLS, type PdfTool } from './pdf/organizer.ts';
import { applyListSize, prefs, savePrefs } from './prefs.ts';
import { listing, listRow, rowButton } from './listing.ts';
import { showRecent } from './recent.ts';
import { when } from './when.ts';
import { Renamer } from './rename/renamer.ts';
import { Show, type Source } from './show.ts';
import { Side } from './side.ts';
import { TurnMenu } from './turn-menu.ts';
import { TurnedEngine, type Turns } from './turned.ts';
import { PageView } from './viewer.ts';

const SAVE_DELAY = 500;
const AUTO_ADVANCE = 5000;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const scroller = $('view');
const pageInput = $<HTMLInputElement>('page');
const status = $('status');
const home = isHome();

let view: PageView | undefined;
let side: Side | undefined;
let content: Content | undefined;
let notes: NotesPane | undefined;
let marker: Marker | undefined;
let source: Source | undefined;
let show: Show | undefined;
/** 이 창에서 연 문서의 암호. PDF 도구가 다시 묻지 않게 한다. */
let password = '';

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

/** 이 창에 연 파일의 형식. 묶음이면 없다. */
let fileKind: Format | 'photo' | undefined;

const PARTS = ['start', 'message', 'pages', 'photo', 'edit', 'tools', 'pdf-tools', 'hwp-tools', 'deck-tools', 'renamer', 'bundle', 'versus'] as const;
type Part = (typeof PARTS)[number];

function showPart(part: Part): void {
  for (const id of PARTS) $(id).hidden = id !== part;
  $('tool-box').hidden = $('side-toggle').hidden = $('show-start').hidden = $('fit-width').hidden = part !== 'pages';
  $('page-box').hidden = $('zoom-box').hidden = part !== 'pages' && part !== 'photo';
  $('photo-box').hidden = part !== 'photo';
  $('file-tools').hidden = !fileKind || (part !== 'pages' && part !== 'photo');
  $('edit-open').hidden = !canEdit(fileKind) || part !== 'pages';
  document.body.dataset.part = part;
  if (part === 'start') {
    void showRecent($('recent'));
    void library.refresh();
    showTasks();
    void showBundles().catch(console.error);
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

/** 표시 제한. 해당 페이지가 있으면 누를 때마다 다음 페이지로 간다. */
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

/** 보던 페이지와 확대율을 되살리고, 바뀌면 잠시 뒤 저장한다. */
class ViewMemory {
  private timer: number | undefined;
  /** 아직 불러오지 않아 기다리는 페이지 */
  private waiting: number | undefined;
  private view: PageView;
  private side: Side;
  /** 묶음은 보던 자리를 적어 두지 않는다. */
  private keep: boolean;

  constructor(view: PageView, side: Side, saved: ViewState | null, keep: boolean) {
    this.keep = keep;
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

  /** 기다리는 페이지가 준비됐으면 간다. 그사이 사용자가 직접 움직였으면 그대로 둔다. */
  arrive(complete: boolean): void {
    if (this.waiting === undefined) return;
    if (this.view.current === 0) {
      if (!complete && this.waiting >= this.view.pageCount) return;
      this.view.goTo(this.waiting);
    }
    this.waiting = undefined;
  }

  get notice(): string {
    return this.waiting === undefined ? '' : `지난번에 본 ${this.waiting + 1}페이지를 불러오는 중`;
  }

  changed(): void {
    if (this.waiting !== undefined || !this.keep) return;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      const { current: page, scale, fit } = this.view;
      saveView({ page, scale, fit, pane: this.side.pane }).catch(console.error);
    }, SAVE_DELAY);
  }
}

const photo = new Photo($('photo'));
/** 폴더 안에서 지금 사진의 자리. 사진을 보고 있지 않으면 undefined */
let place: { index: number; total: number } | undefined;
let photoInfo = '';
let filled = false;
let advance: number | undefined;

photo.onChange = () => {
  if (!place) return;
  $('zoom').textContent = `${Math.round(photo.scale * 100)}%`;
  if (document.activeElement !== pageInput) pageInput.value = String(place.index + 1);
  $('page-count').textContent = String(place.total);
  const { width, height } = photo.natural;
  const parts: Node[] = [element('span', {}, photoInfo && `${width} × ${height} · ${photoInfo}`)];
  if (photo.pages > 1) {
    parts.push(
      button('이전 페이지', () => void photo.goToPage(photo.page - 1), { className: 'limit calm', disabled: photo.page === 0 }),
      element('span', {}, `${photo.page + 1} / ${photo.pages}페이지`),
      button('다음 페이지', () => void photo.goToPage(photo.page + 1), { className: 'limit calm', disabled: photo.page === photo.pages - 1 }),
    );
  }
  status.replaceChildren(...parts);
};

async function showPhoto(data: ArrayBuffer, kind: ImageKind): Promise<void> {
  photoInfo = `${kind.toUpperCase()} · ${bytes(data.byteLength)}`;
  try {
    await photo.show(data, kind);
  } catch (error) {
    console.error(error);
    photoInfo = '';
    photo.fail('사진을 열 수 없습니다', '파일이 손상됐거나 아직 지원하지 않는 방식으로 만들어졌습니다.');
  }
  document.body.dataset.state = 'complete';
}

let stepping = false;

/** 같은 폴더의 다른 사진으로 간다. 앞 사진을 여는 동안 누른 것은 버린다. */
async function goToPhoto(index: number): Promise<void> {
  if (!place || stepping) return;
  stepping = true;
  try {
    const next = await goToImage(index);
    if (!next) return;
    place = next;
    document.title = `${await documentName()} - N-Vkit`;
    const data = await readDocument();
    const kind = detectImage(new Uint8Array(data));
    if (!kind) throw new DocumentError('사진을 열 수 없습니다', '이름은 사진이지만 내용은 사진이 아닙니다.');
    await showPhoto(data, kind);
  } catch (error) {
    const known = error instanceof DocumentError;
    if (!known) console.error(error);
    photoInfo = '';
    photo.fail(known ? error.title : '사진을 읽을 수 없습니다', known ? error.message : '파일이 옮겨졌거나 읽을 권한이 없습니다.');
  } finally {
    stepping = false;
  }
}

/** 저절로 넘기는 중에 직접 넘기면 시간을 다시 잰다. */
function stepPhoto(by: number): void {
  if (!place) return;
  if (advance) startAdvance();
  void goToPhoto(place.index + by);
}

function startAdvance(): void {
  stopAdvance();
  advance = window.setInterval(() => {
    if (!place || place.index === place.total - 1) return stopAdvance();
    void goToPhoto(place.index + 1);
  }, AUTO_ADVANCE);
}

function stopAdvance(): void {
  clearInterval(advance);
  advance = undefined;
}

async function fillWithPhoto(on: boolean): Promise<void> {
  if (filled === on) return;
  filled = on;
  stopAdvance();
  document.body.classList.toggle('filled', on);
  $('photo-hint').hidden = !on;
  await fillScreen(on).catch(console.error);
}

const tools = new Tools($('tools'));

function openTools(tool: Tool, task?: Task): void {
  void fillWithPhoto(false);
  status.replaceChildren();
  showPart('tools');
  void tools.show(tool, !!place, task).catch(console.error);
}
tools.onClose = () => {
  showPart(place ? 'photo' : 'start');
  if (place) photo.fit();
};

const organizer = new Organizer($('pdf-tools'));

/** 문서나 사진을 보다가 열었으면 닫을 때 보던 자리와 아래 안내로 돌아간다. */
function lendScreen(to: 'pdf-tools' | 'hwp-tools' | 'deck-tools' | 'versus'): { own: boolean; back: () => void } {
  void fillWithPhoto(false);
  const { part } = document.body.dataset;
  const own = part === 'pages' || part === 'photo';
  const notes = [...status.childNodes];
  status.replaceChildren();
  if (part === 'pages') view?.leave();
  showPart(to);
  const back = () => {
    showPart(own ? part : 'start');
    if (!own) return;
    status.replaceChildren(...notes);
    if (part === 'pages') view?.comeBack();
    else photo.fit();
  };
  return { own, back };
}

function openPdfTools(tool: PdfTool, task?: Task, seen?: { turns: Turns; strokes?: Stroke[]; lost?: number }): void {
  const { own, back } = lendScreen('pdf-tools');
  organizer.onClose = back;
  void organizer.show(tool, { own, shown: own && source && 'file' in source.content ? source.content.file : undefined, password: own ? password : '', task, seen }).catch(console.error);
}

const turnMenu = $('turn-menu');

/** 문서 하나를 볼 때만 돌린다. 이어 놓은 묶음은 파일마다 따로 저장해야 해서 돌리지 않는다. */
function offerTurns(engine: TurnedEngine, file: Blob): void {
  const redraw = () => {
    // 발표하는 창이 따로 여는 문서도 같은 모양이어야 한다.
    if (source) source.content = { file, password, turns: engine.turns };
    view?.resized();
    side?.resized();
    marker?.moved(true);
  };
  const menu = new TurnMenu(turnMenu, {
    get pageCount() {
      return engine.pages.length;
    },
    get current() {
      return view!.current;
    },
    get turned() {
      return engine.changed;
    },
    turn: (by, pages) => (engine.turn(by, pages), redraw()),
    reset: () => (engine.reset(), redraw()),
    save: () => openPdfTools('arrange', undefined, { turns: engine.turns }),
  });
  side!.onSaveLights = () => void marker!.strokes().then(({ strokes, lost }) => openPdfTools('write', undefined, { turns: engine.turns, strokes, lost })).catch(console.error);
  turnMenu.addEventListener('beforetoggle', (event) => {
    if (event.newState !== 'open') return;
    menu.refresh();
    placeBelow($('turn'), turnMenu, TURN_WIDTH);
  });
  turnMenu.addEventListener('toggle', (event) => ($('turn').ariaExpanded = String(event.newState === 'open')));
  $('turn').hidden = false;
}

const hangul = new HwpBench($('hwp-tools'));

function openHwpTools(tool: HwpTool): void {
  const { own, back } = lendScreen('hwp-tools');
  hangul.onClose = back;
  void hangul.show(tool, own, own ? password : '').catch(console.error);
}

/** 도구에 담아 둔 문서를 PDF 도구에 빌려주고, 닫으면 그 도구로 돌아온다. */
function lendToPdf(tool: PdfTool, lent: ImageFile[], from: 'hwp' | 'deck', password?: (file: ImageFile) => string): void {
  showPart('pdf-tools');
  void setBenchKind('pdf').catch(console.error);
  organizer.onClose = () => {
    showPart(`${from}-tools`);
    void setBenchKind(from).catch(console.error);
  };
  void organizer.show(tool, { lent, password }).catch(console.error);
}

hangul.onExit = (tool, lent, password) => lendToPdf(tool, lent, 'hwp', password);

const hwpCards = (tools = HWP_TOOLS): HTMLElement[] => [
  ...toolCards(HWP_EXITS, (tool) => openPdfTools(tool)),
  ...toolCards(tools.map((each) => ({ ...each, icon: hwpIcon(each.tool) })), openHwpTools),
];

const deck = new DeckBench($('deck-tools'));

function openDeckTools(tool: DeckTool): void {
  const { own, back } = lendScreen('deck-tools');
  deck.onClose = back;
  void deck.show(tool, own).catch(console.error);
}

deck.onExit = (tool, lent) => lendToPdf(tool, lent, 'deck');

const deckCards = (tools = DECK_TOOLS): HTMLElement[] => [...toolCards(tools, openDeckTools), ...toolCards(DECK_EXITS, (tool) => openPdfTools(tool))];

/** 저장해 둔 작업을 시작 화면에 단추로 보여 준다. */
function showTasks(): void {
  const cards = [...tasksOf('pdf'), ...tasksOf('photo')].map((task) => {
    const card = button('', () => (task.kind === 'pdf' ? openPdfTools('steps', task) : openTools('steps', task)), { className: 'tool-card', title: `저장해 둔 단계를 ${task.kind === 'pdf' ? 'PDF' : '사진'}에 한 번에 합니다` });
    card.dataset.icon = 'steps';
    card.append(element('span', {}, task.name, element('small', {}, task.kind === 'pdf' ? 'PDF' : '사진')));
    return card;
  });
  $('task-cards').replaceChildren(...cards);
  $('tasks').hidden = !cards.length;
  drawIcons($('task-cards'));
}

const desk = new Desk($('edit'));
// 고친 문서는 처음부터 다시 연다. 페이지 나눔과 찾기, 노트가 모두 새 내용을 따라야 한다.
desk.onLeave = (spot) => {
  sessionStorage.setItem(EDITED, JSON.stringify(spot));
  location.reload();
};
desk.onRename = (name) => (document.title = `${name} - N-Vkit`);

/** 고치기를 끝내고 화면을 새로 불러올 때 보던 자리를 넘기는 자리 */
const EDITED = 'edited';

/** 고치기를 끝낸 자리의 페이지 */
async function pageAfterEdit(engine: Engine, words: Content): Promise<number | undefined> {
  const kept = sessionStorage.getItem(EDITED);
  sessionStorage.removeItem(EDITED);
  return kept === null ? undefined : pageOf(JSON.parse(kept) as Spot, engine, words);
}

/** 이 문서를 고치는 화면을 연다. 보던 화면은 다 고치면 새로 연다. */
let opening = false;
async function edit(name: string): Promise<void> {
  // 여는 동안 또 누르면 편집기가 두 개 뜬다.
  if (opening || desk.open) return;
  opening = true;
  try {
    await startEditing(await readDocument(), name);
  } catch (error) {
    console.error(error);
    await ask('이 문서를 고칠 수 없습니다', '파일이 옮겨졌거나 읽을 권한이 없습니다.', '확인');
  } finally {
    opening = false;
  }
}

async function startEditing(data: ArrayBuffer, name: string): Promise<void> {
  // 보던 화면에서 쓰던 노트를 먼저 저장한다.
  await source?.notebook.flush();
  marker?.hold(undefined);
  const back = document.body.dataset.part as Part;
  const shown = [...status.childNodes];
  if (back === 'pages') view?.leave();
  status.replaceChildren();
  showPart('edit');
  document.body.dataset.state = 'opening';
  try {
    await desk.show(data, name, fileKind!, view && source && content ? await spotOf(view.current, fileKind!, source.engine, content) : { page: 0 });
    document.body.dataset.state = 'editing';
  } catch (error) {
    const known = error instanceof DocumentError;
    if (!known) console.error(error);
    showPart(back);
    status.replaceChildren(...shown);
    if (back === 'pages') view?.comeBack();
    document.body.dataset.state = 'complete';
    if (known && !error.title) return;
    await ask(known ? error.title : '이 문서는 고칠 수 없습니다', known ? error.message : '편집 화면으로 열지 못했습니다. 보기는 그대로 할 수 있습니다.', '확인');
  }
}

const renamer = new Renamer($('renamer'));
renamer.onClose = () => showPart('start');

function openRenamer(): void {
  status.replaceChildren();
  showPart('renamer');
  void renamer.show().catch(console.error);
}

const comparer = new Comparer($('versus'));
function openComparer(): void {
  const { own, back } = lendScreen('versus');
  comparer.onClose = back;
  void comparer.show(own, own ? password : '').catch(console.error);
}
$('compare-big').onclick = openComparer;
const makeNew = (kind: 'docx' | 'xlsx' | 'pptx') => newDocument(kind).catch(async (error) => {
  console.error(error);
  await ask('새 문서를 만들지 못했습니다', error === 'open' ? '그 파일은 N-Vkit의 다른 탭에 열려 있습니다. 다른 이름을 골라 주세요.' : '그 폴더에 저장할 수 없습니다. 다른 폴더를 골라 주세요.', '확인');
});
$('new-word').onclick = () => void makeNew('docx');
$('new-sheet').onclick = () => void makeNew('xlsx');
$('new-deck').onclick = () => void makeNew('pptx');

const toolMenu = $('tool-menu');
/** style.css 의 #tool-menu, #turn-menu 와 같다. */
const MENU_WIDTH = 480;
const TURN_WIDTH = 300;

function menuCards(group: Group): HTMLElement[] {
  const pick = <T extends string, E extends { tool: T }>(all: E[], tools: T[]) => tools.map((tool) => all.find((each) => each.tool === tool)!);
  switch (group.bench) {
    case 'pdf':
      return toolCards(pick(PDF_TOOLS, group.tools).map((each) => ({ ...each, ...group.names?.[each.tool] })), (tool) => openPdfTools(tool));
    case 'hwp':
      return hwpCards(pick(HWP_TOOLS, group.tools));
    case 'deck':
      return deckCards(pick(DECK_TOOLS, group.tools));
    case 'photo':
      return toolCards(pick(TOOLS, group.tools), (tool) => openTools(tool));
    case 'compare':
      return toolCards([{ tool: 'versus', name: '다른 문서와 비교', what: '이 문서와 다른 문서를 나란히 놓고 바뀐 조문과 문장을 찾습니다' }], openComparer);
  }
}

/** 연 파일로 할 수 있는 도구를 단추 아래에 펼친다. 고르면 그 파일을 담은 채 도구가 열린다. */
function drawToolMenu(): void {
  if (!fileKind) return;
  toolMenu.replaceChildren(
    ...toolsFor(fileKind).map((group) => {
      const cards = menuCards(group);
      // 도구 화면으로 바뀌기 전에 접는다.
      for (const card of cards) card.addEventListener('click', () => toolMenu.hidePopover(), { capture: true });
      return element('section', {}, element('h2', {}, group.title), element('div', { className: 'tool-grid' }, ...cards));
    }),
    element('p', { className: 'hint' }, '원본은 그대로 두고 새 파일을 만듭니다.'),
  );
  drawIcons(toolMenu);
  placeBelow($('file-tools'), toolMenu, MENU_WIDTH);
}

function placeBelow(opener: HTMLElement, menu: HTMLElement, width: number): void {
  const { left, bottom } = opener.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(left, innerWidth - width - 8))}px`;
  menu.style.top = `${bottom + 6}px`;
  menu.style.maxHeight = `${innerHeight - bottom - 14}px`;
}

const editor = new BundleEditor($('bundle'));
/** 이어서 보고 있는 묶음 */
let joined: JoinedEngine | undefined;
/** 화면을 새로 불러올 때 고치던 묶음을 넘기는 자리 */
const DRAFT = 'bundle';

function showTitle(name: string | null): void {
  document.title = name === null ? 'N-Vkit' : `${name} - N-Vkit`;
  void titleBundle(name).catch(console.error);
}

editor.onClose = () => {
  // 이어서 보던 탭에서 고쳤으면 그 탭을 닫고 홈으로 간다.
  if (!home) return void showHome().then(closeWindow).catch(console.error);
  showTitle(null);
  showPart('start');
};
editor.onUse = (use) => {
  if (use !== 'pdf') return void (home ? viewStored(use === 'show') : openJoined(use === 'show')).catch(console.error);
  const lent = editor.current.files.filter(({ missing }) => !missing).map(({ file }) => file);
  showPart('pdf-tools');
  organizer.onClose = () => showPart('bundle');
  void organizer.show('merge', { lent }).catch(console.error);
};

function openEditor(open: () => void | Promise<void>): void {
  status.replaceChildren();
  showPart('bundle');
  void Promise.resolve(open())
    .then(() => showTitle(editor.title))
    .catch(console.error);
}

/** 만든 묶음을 저장하고 새 탭에서 연다. 홈에는 목록이 남는다. */
async function viewStored(present: boolean): Promise<void> {
  const id = await editor.stored();
  if (id === null) return;
  await viewBundle(id, present);
  await editor.close();
}

/** 새 탭에서 저장한 묶음을 연다. */
async function openSaved(id: number, present: boolean): Promise<void> {
  showPart('message');
  await editor.show(id);
  if (!editor.current.files.length) return showMessage('묶음을 찾을 수 없습니다', '그사이 지운 묶음입니다.', button('닫기', () => void closeWindow()));
  await openJoined(present);
}

/** 지금 그려 둔 묶음 목록 */
let listed = '';

/** 저장한 묶음을 홈에 목록으로 보여 준다. */
async function showBundles(): Promise<void> {
  const saved = await bundles();
  const next = JSON.stringify(saved);
  if (next === listed) return;
  listed = next;
  const edit = (id: number | null) => openEditor(() => editor.show(id));
  const rows = saved.map(({ id, name, files, saved: at }) => {
    const see = (present: boolean) => void viewBundle(id, present).catch(console.error);
    const open = button('', () => see(false), { className: 'recent-open', title: '새 탭에서 이어서 봅니다' });
    const icon = element('span', { className: 'row-icon' });
    icon.dataset.icon = 'bundle';
    open.append(icon, element('span', { className: 'recent-name' }, name));
    const remove = async () => {
      const answer = await ask(`"${name}" 묶음을 지울까요?`, '묶음 이름과 파일 목록만 지웁니다. 원본 파일과 노트는 그대로 남습니다.', '취소', '지우기');
      if (answer !== 1) return;
      await removeBundle(id);
      await showBundles();
    };
    return listRow(
      open,
      element('span', { className: 'recent-place', title: files.join('\n') }, files.join(', ')),
      `${files.length}개`,
      when(at),
      element(
        'span',
        {},
        rowButton('show', '발표', '새 탭에서 이어서 발표합니다', () => see(true)),
        rowButton('edit', '고치기', '파일과 순서, 발표를 시작할 페이지를 고칩니다', () => edit(id)),
        rowButton('drop', '지우기', '묶음을 지웁니다 (파일은 지우지 않습니다)', () => void remove().catch(console.error)),
      ),
    );
  });
  const fresh = button('새 묶음', () => edit(null), { id: 'bundle-new' });
  fresh.dataset.icon = 'in';
  const host = $('bundles');
  host.replaceChildren(
    element('h2', {}, '문서 묶음', ...(saved.length ? [element('small', {}, `${saved.length}개`)] : []), fresh),
    rows.length
      ? listing('문서 묶음', [['이름', ''], ['담은 파일', 'wide'], ['파일', 'narrow extra'], ['저장한 날', 'narrow'], ['', 'actions']], rows)
      : element('p', { className: 'list-empty' }, '회의에 쓸 한글, PPT, 엑셀, PDF, 사진을 묶어 한 문서처럼 이어서 보고, 찾고, 발표합니다. 만든 묶음은 여기에 목록으로 남습니다.'),
  );
  drawIcons(host);
}

/** 묶음의 문서를 모두 열어 하나로 잇는다. 열지 못한 것은 빼고 볼지 묻는다. */
async function openJoined(present: boolean): Promise<void> {
  const { title } = editor;
  const { files } = editor.current;
  const abort = new AbortController();
  const { signal } = abort;
  const opened: { name: string; start: number; engine: Engine; member: Member; notebook: Notebook }[] = [];
  const failed: string[] = [];
  const back = () => {
    abort.abort();
    for (const { engine } of opened) engine.close();
    showPart('bundle');
  };
  const progress = element('p', {}, '문서를 여는 중입니다…');
  $('message').replaceChildren(element('h2', {}, title), progress, button('취소', back));
  showPart('message');
  for (const [i, { file, start }] of files.entries()) {
    const { id, name } = file;
    progress.textContent = `문서를 여는 중입니다… ${i + 1} / ${files.length}`;
    try {
      const data = await readImage(id);
      let secret = '';
      const member: Member = { name, start, file: new Blob([data]), password: '' };
      const hash = await fingerprint(data);
      const engine = await openMember(member.file, {
        signal,
        askPassword: async (retry) => {
          const answer = await askSecret(name, retry ? '암호가 맞지 않습니다. 다시 입력해 주세요.' : '암호가 걸린 문서입니다. 암호를 입력해 주세요.');
          if (answer === undefined) throw new DocumentError('암호를 넣지 않아 열지 않음', '');
          return (secret = answer);
        },
      });
      if (signal.aborted) return engine.close();
      member.password = secret;
      opened.push({ name, start, engine, member, notebook: new Notebook(engine, new Content(engine), name, hash, secret !== '', id) });
    } catch (error) {
      if (signal.aborted) return;
      const known = error instanceof DocumentError;
      if (!known) console.error(error);
      failed.push(`${name}: ${known ? error.title : '파일이 없거나 읽을 수 없음'}`);
    }
  }
  if (failed.length) {
    const choices = opened.length ? ['돌아가기', '빼고 계속'] : ['돌아가기'];
    if ((await ask(`파일 ${failed.length}개를 열 수 없습니다`, failed.join('\n'), ...choices)) !== 1) return back();
  }
  const engine = (joined = new JoinedEngine(opened));
  showTitle(title);
  $('bundle-edit').hidden = false;
  showDocument(engine, {
    name: title,
    words: new Content(engine),
    saved: null,
    notes: new JoinedNotes(engine, opened.map(({ notebook }) => notebook)),
    books: opened.map(({ notebook }) => notebook),
    content: { members: opened.map(({ member }) => member) },
  });
  if (present) void startShow('dialog');
}

/** 저장하지 않은 묶음이 있는 창을 닫으려 할 때. 이어서 보는 중이어도 묻는다. */
async function closeAfterAsking(): Promise<void> {
  if (!(await editor.settle()) || !(await organizer.settle()) || !(await desk.settle())) return;
  await source?.notebook.flush();
  await closeWindow();
}

/** 보던 화면을 모두 치우고 묶음을 고치는 화면으로 간다. */
async function backToEditor(): Promise<void> {
  await source?.notebook.flush();
  sessionStorage.setItem(DRAFT, JSON.stringify(editor.current));
  location.reload();
}

onImagesAdded((files) => {
  if (comparer.open) return void comparer.add(files).catch(console.error);
  if (!editor.open && !joined) return;
  // 발표 중에 떨어뜨린 파일은 담지 않는다. 나중에 다시 추가할 수 있게 목록에서도 뺀다.
  if (show) return files.forEach(({ id }) => void removeImage(id).catch(console.error));
  editor.add(files);
  if (joined && files.length) void backToEditor();
});

interface Opened {
  name: string;
  words: Content;
  saved: ViewState | null;
  notes: Notebook | JoinedNotes;
  /** 노트를 따로 저장하는 문서들. 묶음이 아니면 하나이다. */
  books: readonly Notebook[];
  content: Shown;
  /** 열기 시작한 때. 첫 페이지가 나올 때까지 걸린 시간을 알려 준다. */
  started?: number;
  /** 모든 페이지가 정해졌을 때 */
  onLoaded?(): void;
}

/** 연 문서나 이어 놓은 묶음을 화면에 띄운다. 한 창에서 한 번만 한다. */
/** 마지막에 쓴 형광펜 색 */
let ink = LIGHTS[0][1];

function offerPen(marker: Marker): void {
  const [opener, bar] = [$('pen'), $('pen-bar')];
  marker.onPen = (color) => {
    opener.ariaPressed = String(!!color);
    bar.hidden = !color;
    if (!color) return;
    ink = color;
    bar.replaceChildren(
      swatches(color, (next) => marker.hold(next)),
      element('span', { className: 'hint' }, '그은 자리가 칠해집니다'),
      button('펜 놓기', () => marker.hold(undefined), { title: 'Esc' }),
    );
    placeBelow(opener, bar, bar.offsetWidth);
  };
  window.addEventListener('resize', () => bar.hidden || placeBelow(opener, bar, bar.offsetWidth));
  opener.onclick = () => marker.hold(opener.ariaPressed === 'true' ? undefined : ink);
  marker.hold(undefined);
}

function showDocument(engine: Engine, { name, words, saved, notes: notebook, books, content: file, started, onLoaded }: Opened): void {
  const group = notebook instanceof JoinedNotes ? notebook : undefined;
  /** 묶음에서 지금 보는 파일 */
  const here = element('b');
  showPart('pages');
  const current = (view = new PageView(scroller, $('pages'), engine));
  content = words;
  const shelves = group ? books.map((book, i) => ({ book, first: (engine as JoinedEngine).parts[i].first })) : [{ book: books[0], first: 0 }];
  const highlighter = (marker = new Marker(scroller, $('pages'), current, engine, words, shelves));
  offerPen(highlighter);
  const panel = (side = new Side($('side'), current, engine, words, name, highlighter));
  const memory = new ViewMemory(current, panel, saved, !group);
  let pane!: NotesPane;
  /** 노트 칸이 보여 주는 문서 */
  let shown: Notebook | undefined;
  const drawPane = () => {
    const book = group ? group.bookAt(current.current) : books[0];
    if (book === shown) return pane.update();
    shown = book;
    pane = notes = new NotesPane($('notes'), group ? group.placeAt(current.current, current) : current, book);
    pane.onToggle = (open) => {
      $('notes-toggle').ariaPressed = String(open);
      savePrefs({ notesOpen: open });
    };
  };
  drawPane();
  source = { engine, notebook, content: file };
  let firstPage = '';

  let scale = current.scale;
  const refresh = () => {
    if (scale !== current.scale) highlighter.moved();
    scale = current.scale;
    if (document.activeElement !== pageInput) pageInput.value = String(current.current + 1);
    $('page-count').textContent = engine.complete ? String(current.pageCount) : `${current.pageCount}…`;
    $('zoom').textContent = `${Math.round(current.scale * 100)}%`;
    panel.update();
    drawPane();
    if (engine.placeOf) here.textContent = engine.placeOf(current.current);
    memory.changed();
  };
  let handedOver = false;
  const report = (error?: unknown) => {
    words.cut = error !== undefined;
    current.addPages();
    panel.pagesAdded();
    for (const book of books) book.pagesAdded();
    show?.pagesAdded();
    memory.arrive(engine.complete || error !== undefined);
    const notices = [error ? '뒤쪽 일부를 불러오지 못했습니다' : '', memory.notice, firstPage].filter(Boolean);
    status.replaceChildren(...(group ? [here] : []), ...engine.limits.map(limitItem), ...notices.map((note) => element('span', {}, note)));
    if (engine.complete && !handedOver) {
      handedOver = true;
      onLoaded?.();
    }
    document.body.dataset.state = error ? 'partial' : engine.complete ? 'complete' : 'loading';
  };
  current.onChange = refresh;
  panel.onChange = () => {
    $('side-toggle').ariaPressed = String(!!panel.pane);
    memory.changed();
  };
  $('side-toggle').ariaPressed = String(!!panel.pane);
  $('notes-toggle').ariaPressed = String(pane.open);
  for (const book of books) {
    book.onChange = () => {
      pane.refresh();
      highlighter.refresh();
      show?.notesChanged();
      panel.noted = (page) => notebook.textAt(page) !== '';
    };
  }
  current.onFirstDraw = () => {
    if (started !== undefined) firstPage = `첫 페이지 ${((performance.now() - started) / 1000).toFixed(1)}초`;
    report();
  };
  engine.onProgress = report;
  for (const book of books) {
    book.open().catch((error) => {
      console.error(error);
      if (book === shown) pane.fail();
    });
  }
  report();
  refresh();
  scroller.focus();
}

async function load(): Promise<void> {
  const draft = sessionStorage.getItem(DRAFT);
  sessionStorage.removeItem(DRAFT);
  if (draft) return openEditor(() => editor.restore(JSON.parse(draft) as Draft));
  const task = await takeTask();
  if (typeof task?.bundle === 'number') return openSaved(task.bundle, task.present);
  const name = await documentName();
  if (!name) {
    showPart('start');
    // 지난번에 다 하지 못한 색인을 이어서 한다.
    return indexer.work();
  }
  document.title = `${name} - N-Vkit`;
  document.body.dataset.state = 'opening';
  status.replaceChildren();
  const abort = new AbortController();
  const { signal } = abort;
  const cancel = async () => {
    abort.abort();
    await closeWindow();
  };
  showOpening(name, () => void cancel());
  const started = performance.now();
  try {
    const data = await readDocument();
    const kind = detectImage(new Uint8Array(data));
    if (signal.aborted) return;
    if (kind) {
      await rememberDocument(prefs().keepRecent).catch(console.error);
      place = (await imagePlace()) ?? { index: 0, total: 1 };
      fileKind = 'photo';
      showPart('photo');
      await showPhoto(data, kind);
      return scroller.focus();
    }
    // 엔진이 data 를 가져가므로, 노트를 찾을 고유값과 청중 화면에 보낼 사본을 먼저 만든다.
    const file = new Blob([data]);
    const hash = await fingerprint(data);
    const format = detectFormat(new Uint8Array(data));
    password = '';
    const engine = new TurnedEngine(
      await openDocument(data, {
        signal,
        changes: true,
        askLarge: async () => (await ask('아주 큰 문서입니다', '본문이 보통 문서보다 훨씬 커서, 여는 동안 몇 분씩 화면이 멈출 수 있습니다. 그래도 열까요?', '열지 않기', '열기')) === 1,
        askPassword: async (retry) => (password = await askPassword(name, retry, () => void cancel())),
      }),
    );
    if (signal.aborted) return engine.close();
    // 기록을 읽지 못해도 문서는 보여 준다.
    const saved = await rememberDocument(prefs().keepRecent).catch((error) => (console.error(error), null));
    const to = await takeJump().catch((error) => (console.error(error), null));
    fileKind = format;
    const words = new Content(engine);
    const edited = await pageAfterEdit(engine, words).catch((error) => (console.error(error), undefined));
    if (signal.aborted) return engine.close();
    if ((to || edited !== undefined) && saved) saved.page = 0;
    const notebook = new Notebook(engine, words, name, hash, password !== '');
    showDocument(engine, { name, words, saved, notes: notebook, books: [notebook], content: { file, password }, started, onLoaded: () => indexer.opened(words, hash, password !== '') });
    offerTurns(engine, file);
    if (to) jump(to);
    else if (edited) view?.goTo(edited);
    if (canEdit(format)) {
      $('edit-open').onclick = () => void edit(name);
      if (await takeFresh()) void edit(name);
    }
    if (task?.present) void startShow('dialog');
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
      button('닫기', () => void closeWindow()),
    );
    document.body.dataset.state = 'failed';
  }
}

let starting = false;

/** 발표하는 동안 문서 화면은 크기와 자리를 그대로 둔 채 가려 둔다. */
async function startShow(how: 'dialog' | 'first' | 'current' | 'presenter'): Promise<void> {
  if (!view || !source || show || starting) return;
  starting = true;
  toolMenu.hidePopover();
  turnMenu.hidePopover();
  marker?.clear();
  const from = source;
  const started = await Show.start(from, view.current, how).catch((error) => (console.error(error), undefined));
  starting = false;
  if (!started) {
    if (!from.notebook.needsReview) return;
    if (from.notebook instanceof JoinedNotes) view.goTo(from.notebook.reviewPage!);
    notes?.review(true);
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
  if (source?.engine.copyBlocked?.(view.current)) label = '복사 막힌 문서';
  else if (text.trim()) {
    label = await copyText(text).then(
      () => '복사함',
      (error) => (console.error(error), '복사 실패'),
    );
  }
  $('copy-label').textContent = label;
  setTimeout(() => ($('copy-label').textContent = '글 복사'), 1500);
}

/** 새 정식판이 나왔으면 정보 단추에 점을 찍는다. */
async function markUpdate(): Promise<void> {
  const { version, newer } = await latestVersion(false);
  $('about').classList.toggle('newer', newer);
  $('about').title = newer ? `새 버전 ${version}이 나왔습니다` : '버전, 지원하는 확장자, 오류 제보';
}

const panel = (kind: Parameters<typeof openPanel>[0]) => void openPanel(kind).catch(console.error);

$('open').onclick = $('open-big').onclick = () => void pickFiles();
$('page-previous').onclick = () => place ? stepPhoto(-1) : view?.goTo(view.current - 1);
$('page-next').onclick = () => place ? stepPhoto(1) : view?.goTo(view.current + 1);
$('zoom-in').onclick = () => place ? photo.zoom(photo.scale * 1.25) : view?.setScale(view.scale * 1.1);
$('zoom-out').onclick = () => place ? photo.zoom(photo.scale / 1.25) : view?.setScale(view.scale / 1.1);
$('fit-width').onclick = () => view?.setFit('width');
$('fit-page').onclick = () => place ? photo.fit() : view?.setFit('page');
toolMenu.addEventListener('beforetoggle', (event) => {
  if (event.newState === 'open') drawToolMenu();
});
toolMenu.addEventListener('toggle', (event) => {
  const open = event.newState === 'open';
  $('file-tools').ariaExpanded = String(open);
  if (open) toolMenu.querySelector('button')?.focus();
});
window.addEventListener('resize', () => {
  toolMenu.hidePopover();
  turnMenu.hidePopover();
});
$('bundle-edit').onclick = () => void backToEditor();
$('present-big').onclick = () => void pickFiles(true).catch(console.error);
$('home').hidden = home;
$('home').onclick = () => void showHome().catch(console.error);
$('photo-full').onclick = () => void fillWithPhoto(!filled);
$('side-toggle').onclick = () => side?.toggle();
$('search-open').onclick = () => side?.open('search');
$('notes-toggle').onclick = () => notes?.toggle();
$('show-start').onclick = () => void startShow('dialog');
$('library-open').onclick = () => void showHome().catch(console.error);
$('settings').onclick = () => panel('settings');
$('help').onclick = $('formats-all').onclick = () => panel('help');
$('about').onclick = () => panel('about');
$('copy').onclick = () => void copyPage();
pageInput.onchange = () => {
  const page = Number.parseInt(pageInput.value, 10);
  if (page > 0 && place) void goToPhoto(Math.min(page, place.total) - 1);
  else if (page > 0) view?.goTo(page - 1);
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

useTabKeys(() => !!show || filled || dialogOpen());

function photoKey(event: KeyboardEvent): void {
  if (event.target instanceof HTMLInputElement || event.ctrlKey || event.altKey) return;
  const keys: Record<string, () => void> = {
    ArrowRight: () => stepPhoto(1),
    PageDown: () => stepPhoto(1),
    ArrowLeft: () => stepPhoto(-1),
    PageUp: () => stepPhoto(-1),
    Home: () => void goToPhoto(0),
    End: () => void goToPhoto(place!.total - 1),
    '+': () => photo.zoom(photo.scale * 1.25),
    '=': () => photo.zoom(photo.scale * 1.25),
    '-': () => photo.zoom(photo.scale / 1.25),
    '0': () => photo.fit(),
    F5: () => void fillWithPhoto(!filled),
    F11: () => void fillWithPhoto(!filled),
    Escape: () => void fillWithPhoto(false),
  };
  // 단추에 있을 때의 Space 는 그 단추를 누르는 것이다.
  if (filled) keys[' '] = () => (advance ? stopAdvance() : startAdvance());
  const act = keys[event.key];
  if (!act) return;
  event.preventDefault();
  act();
}

window.addEventListener('keydown', (event) => {
  if (dialogOpen() || toolMenu.matches(':popover-open')) return;
  if (event.ctrlKey && event.key.toLowerCase() === 'o') {
    event.preventDefault();
    void pickFiles();
    return;
  }
  if (event.key === 'F1') {
    event.preventDefault();
    if (!show) panel('help');
    return;
  }
  if (event.ctrlKey && event.shiftKey && event.code === 'KeyF') {
    event.preventDefault();
    if (!home) void showHome().catch(console.error);
    else library.focus();
    return;
  }
  if (comparer.open) return comparer.key(event);
  if (desk.open) return;
  if (tools.open || organizer.open || hangul.open || deck.open || renamer.open || editor.open) return;
  if (place) return photoKey(event);
  if (!view || !side) return;
  if (marker?.key(event)) return event.preventDefault();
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
onTask(() => void takeTask().then((task) => void (task?.present && startShow('dialog'))));
onJump(() => void takeJump().then((to) => to && view && jump(to)));
onCleared(() => {
  if (!$('start').hidden) showPart('start');
  source?.notebook.reset().catch((error) => {
    console.error(error);
    notes?.fail();
  });
});
onFullEnded(() => void fillWithPhoto(false));
onCloseAsked(() => {
  void (async () => {
    if (show ? await show.askClose() : !dialogOpen()) await closeAfterAsking();
  })().catch(console.error);
});
drawIcons(document);
$('formats').append(...['hwp', 'hwpx', 'pptx', 'xlsx', 'pdf', 'docx', 'jpg'].map((kind) => fileIcon(`.${kind}`)));
$('tool-cards').append(...toolCards(TOOLS, (tool) => openTools(tool)), ...toolCards([{ tool: 'rename', name: '이름 바꾸기', what: '사진과 문서의 이름을 한꺼번에 바꿉니다' }], openRenamer));
$('hwp-cards').append(...hwpCards());
$('deck-cards').append(...deckCards());
$('pdf-cards').append(...toolCards(PDF_TOOLS, (tool) => openPdfTools(tool)));
drawIcons($('start'));
applyListSize();
void load();
// 못 물었으면 다음에 다시 묻는다. 인터넷이 없는 PC 에서도 아무 말 없이 넘어간다.
const updates = () => void markUpdate().catch(console.warn);
updates();
setInterval(updates, 60 * 60 * 1000);
if (home) {
  // Windows 설정에서 기본 앱을 고르고 돌아오면 안내가 사라진다.
  const notice = () => void drawDefaultsNotice($('defaults-notice')).catch(console.warn);
  notice();
  window.addEventListener('focus', notice);
}

// 설정 창에서 바꾼 글자 크기
window.addEventListener('storage', applyListSize);
// 다른 창에서 문서를 열면 목록이 바뀐다.
window.addEventListener('focus', () => {
  updates();
  if ($('start').hidden) return;
  void showRecent($('recent'));
  void showBundles().catch(console.error);
});
