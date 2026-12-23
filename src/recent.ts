import { button, element } from './dom.ts';
import { fileIcon, isPhoto } from './icons.ts';
import {
  clearRecent,
  openRecent,
  recentDocuments,
  relocateRecent,
  removeRecent,
  type RecentDocument,
} from './platform.ts';

/** 시작 화면의 최근 문서 목록 */
export async function showRecent(host: HTMLElement): Promise<void> {
  const documents = await recentDocuments();
  host.hidden = documents.length === 0;
  const redraw = () => void showRecent(host);
  host.replaceChildren(
    element('h2', {}, '최근 문서'),
    element('ul', {}, ...documents.map((entry) => row(entry, redraw))),
    clearing(redraw),
  );
}

function row(entry: RecentDocument, redraw: () => void): HTMLLIElement {
  const open = button('', () => void tryOpen(), { className: 'recent-open', title: entry.path });
  open.append(
    fileIcon(entry.name),
    element(
      'span',
      { className: 'recent-text' },
      element('span', { className: 'recent-name' }, entry.name),
      element('span', { className: 'recent-place' }, isPhoto(entry.name) ? entry.folder : `${entry.page + 1}페이지까지 봄 · ${entry.folder}`),
    ),
  );
  const remove = button('×', () => void removeRecent(entry.path).then(redraw), {
    className: 'recent-remove',
    ariaLabel: '목록에서 제거',
    title: '목록에서 제거 (파일은 지우지 않습니다)',
  });
  const item = element('li', {}, open, remove);

  const tryOpen = async () => {
    if (await openRecent(entry.path)) return;
    open.disabled = true;
    open.querySelector('.recent-place')!.textContent = '파일을 찾을 수 없습니다. 옮겼다면 위치를 다시 지정해 주세요.';
    if (item.children.length === 2) {
      remove.before(button('위치 다시 지정', () => void relocateRecent(entry.path)));
    }
  };
  return item;
}

function clearing(redraw: () => void): HTMLElement {
  const box = element('p', { className: 'recent-clear' });
  const ask = () =>
    box.replaceChildren(
      '문서 목록과 마지막으로 본 페이지, 확대율을 지웁니다. 원본 파일은 지워지지 않습니다. ',
      button('지우기', () => void clearRecent().then(redraw)),
      ' ',
      button('취소', reset),
    );
  const reset = () => box.replaceChildren(button('목록 비우기', ask));
  reset();
  return box;
}
