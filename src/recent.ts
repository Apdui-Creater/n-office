import { button, element } from './dom.ts';
import { fileIcon, isPhoto } from './icons.ts';
import { listing, listRow, rowButton } from './listing.ts';
import {
  clearRecent,
  openRecent,
  recentDocuments,
  relocateRecent,
  removeRecent,
  revealRecent,
  type RecentDocument,
} from './platform.ts';
import { when } from './when.ts';

const LOST = '파일을 찾을 수 없습니다';
/** 지금 그려 둔 목록. 같으면 다시 그리지 않아, 스크롤한 자리와 누르던 단추가 남는다. */
let drawn = '';

/** 홈의 최근 문서 목록 */
export async function showRecent(host: HTMLElement): Promise<void> {
  const documents = await recentDocuments();
  host.hidden = documents.length === 0;
  const next = JSON.stringify(documents);
  if (next === drawn && host.firstChild) return;
  drawn = next;
  const top = host.querySelector('.listing')?.scrollTop ?? 0;
  const redraw = () => void showRecent(host);
  const table = listing('최근 문서', [['이름', ''], ['위치', 'wide'], ['보던 곳', 'narrow extra'], ['연 날', 'narrow'], ['', 'actions']], documents.map((entry) => row(entry, redraw)));
  host.replaceChildren(element('h2', {}, '최근 문서', element('small', {}, `${documents.length}개`)), table, clearing(redraw));
  table.scrollTop = top;
}

function row(entry: RecentDocument, redraw: () => void): HTMLTableRowElement {
  const open = button('', () => void tryOpen(), { className: 'recent-open', title: entry.path });
  open.append(fileIcon(entry.name), element('span', { className: 'recent-name' }, entry.name));
  const place = element('span', { className: 'recent-place', title: entry.folder }, entry.folder);
  const lost = () => {
    if (open.disabled) return;
    open.disabled = true;
    place.textContent = LOST;
    place.after(button('위치 다시 지정', () => void relocateRecent(entry.path), { title: '옮긴 파일을 찾아 주면 보던 페이지부터 이어집니다' }));
  };
  const tryOpen = async () => {
    if (!(await openRecent(entry.path))) lost();
  };
  const reveal = async () => {
    if (!(await revealRecent(entry.path))) lost();
  };
  return listRow(
    open,
    place,
    isPhoto(entry.name) ? '' : `${entry.page + 1}페이지`,
    when(entry.opened),
    element(
      'span',
      {},
      rowButton('open', '폴더 열기', '파일이 있는 폴더를 엽니다', () => void reveal().catch(console.error)),
      rowButton('drop', '목록에서 제거', '목록에서 제거 (파일은 지우지 않습니다)', () => void removeRecent(entry.path).then(redraw).catch(console.error)),
    ),
  );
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
