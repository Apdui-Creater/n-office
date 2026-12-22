import { openDocument } from './engines/index.ts';
import { DocumentError } from './errors.ts';
import { documentName, onDocument, pickFiles, readDocument } from './platform.ts';
import { PageView } from './viewer.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const scroller = $('view');
const pageInput = $<HTMLInputElement>('page');
const status = $('status');

let view: PageView | undefined;

function show(part: 'start' | 'message' | 'pages'): void {
  for (const id of ['start', 'message', 'pages']) $(id).hidden = id !== part;
  $('page-box').hidden = $('zoom-box').hidden = part !== 'pages';
}

function showMessage(title: string, text: string): void {
  const heading = document.createElement('h2');
  heading.textContent = title;
  const body = document.createElement('p');
  body.textContent = text;
  $('message').replaceChildren(heading, body);
  show('message');
}

async function load(): Promise<void> {
  const name = await documentName();
  if (!name) return;
  view?.close();
  view = undefined;
  document.title = `${name} - N-office`;
  status.textContent = '';
  showMessage(name, '문서를 여는 중입니다…');
  const started = performance.now();
  try {
    const engine = await openDocument(await readDocument());
    show('pages');
    const current = (view = new PageView(scroller, $('pages'), engine));
    let firstPage = '';

    const refresh = () => {
      if (document.activeElement !== pageInput) pageInput.value = String(current.current + 1);
      $('page-count').textContent = engine.complete ? String(current.pageCount) : `${current.pageCount}…`;
      $('zoom').textContent = `${Math.round(current.scale * 100)}%`;
    };
    const report = (error?: unknown) => {
      current.addPages();
      if (error) status.textContent = '뒤쪽 일부를 불러오지 못했습니다';
      else status.textContent = [...engine.limits, firstPage].filter(Boolean).join(' · ');
      document.body.dataset.state = error ? 'partial' : engine.complete ? 'complete' : 'loading';
    };
    current.onChange = refresh;
    current.onFirstDraw = () => {
      firstPage = `첫 쪽 ${((performance.now() - started) / 1000).toFixed(1)}초`;
      report();
    };
    engine.onProgress = report;
    report();
    refresh();
    scroller.focus();
  } catch (error) {
    if (!(error instanceof DocumentError)) console.error(error);
    const known = error instanceof DocumentError;
    showMessage(
      known ? error.title : '문서를 읽을 수 없습니다',
      known ? error.message : '파일이 옮겨졌거나 읽을 권한이 없습니다. 위치를 확인한 뒤 다시 열어 주세요.',
    );
    document.body.dataset.state = 'failed';
  }
}

$('open').onclick = $('open-big').onclick = () => void pickFiles();
$('zoom-in').onclick = () => view?.setScale(view.scale * 1.1);
$('zoom-out').onclick = () => view?.setScale(view.scale / 1.1);
$('fit-width').onclick = () => view?.setFit('width');
$('fit-page').onclick = () => view?.setFit('page');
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

window.addEventListener('keydown', (event) => {
  if (event.ctrlKey && event.key.toLowerCase() === 'o') {
    event.preventDefault();
    void pickFiles();
    return;
  }
  if (!view || event.target === pageInput) return;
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
void load();
