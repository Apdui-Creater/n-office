import { version } from '../package.json';
import { button, element } from './dom.ts';
import { dataFolder } from './platform.ts';

const KEYS: [group: string, keys: [key: string, what: string][]][] = [
  [
    '문서',
    [
      ['Ctrl+O', '문서 열기'],
      ['Page Up, Page Down', '이전 페이지, 다음 페이지'],
      ['Home, End', '첫 페이지, 마지막 페이지'],
      ['Ctrl+마우스 휠', '확대, 축소'],
      ['Ctrl+F', '문서 안 검색'],
      ['F3, Shift+F3', '다음 결과, 이전 결과'],
      ['Ctrl+Shift+F', '열었던 문서 전체에서 찾기'],
      ['Esc', '왼쪽 칸 닫기'],
    ],
  ],
  [
    '사진',
    [
      ['←, →', '같은 폴더의 이전 사진, 다음 사진'],
      ['마우스 휠, +, -', '확대, 축소'],
      ['0, 두 번 누르기', '창에 맞춤, 원래 크기'],
      ['F5, F11', '전체 화면'],
      ['Space', '전체 화면에서 5초마다 넘기기'],
      ['Esc', '전체 화면 끝내기'],
    ],
  ],
  [
    'PDF 도구',
    [
      ['끌기', '페이지나 파일의 순서 바꾸기'],
      ['Shift+누르기', '그 사이를 모두 고르기'],
      ['Ctrl+A, Esc', '모두 고르기, 고른 것 풀기'],
      ['Delete', '고른 페이지나 얹은 표시 지우기'],
      ['←, →, ↑, ↓', '표시와 가리기에서 고른 것 옮기기'],
      ['Ctrl+Z', '되돌리기'],
    ],
  ],
  ['문서 묶음', [['끌기, Alt+←, →', '순서 바꾸기']]],
  ['두 문서 비교', [['F3, Shift+F3', '다음 바뀐 곳, 이전 바뀐 곳']]],
  ['이름 바꾸기', [['Ctrl+Z', '방금 바꾼 이름 되돌리기']]],
  [
    '발표',
    [
      ['F5', '처음부터 발표'],
      ['Shift+F5', '지금 페이지부터 발표'],
      ['Alt+F5', '발표자 화면으로 시작'],
      ['→, Space, Page Down', '다음'],
      ['←, Page Up', '이전'],
      ['숫자, Enter', '그 페이지로 가기'],
      ['B, W', '검은 화면, 흰 화면'],
      ['Esc', '발표 끝내기'],
    ],
  ],
];

const FORMATS: [name: string, limits: string][] = [
  ['한글 HWP, HWPX', '드물게 글이 겹치거나 빠질 수 있으며, 그런 페이지는 위쪽 줄에 알려 줍니다. Word로 바꾸면 메모, 차트, 글맵시처럼 옮기지 못한 것을 파일 옆에 적어 줍니다.'],
  ['한쇼 SHOW', '일부만 열립니다. 열리지 않으면 한쇼에서 PPTX나 PDF로 저장해 열어 주세요.'],
  ['PowerPoint PPTX', '애니메이션과 동영상은 움직이지 않습니다. 예전 PPT 파일은 열 수 없습니다.'],
  ['PDF', '그림으로 스캔한 문서는 PDF 도구의 [글자 인식]으로 새 파일을 만들면 글을 찾고 복사할 수 있습니다. 한글, Word, PPT도 PDF로 바꿔 저장할 수 있습니다. PDF를 Word로 바꾸면 문단과 표를 짐작해 다시 짜므로 원본과 견주어 보세요. 편집을 막아 둔 문서는 다루지 않습니다.'],
  ['사진', 'JPG, PNG, GIF, WebP, BMP, SVG, AVIF, TIFF. 아이폰의 HEIC 사진은 아직 열 수 없습니다.'],
  ['Word DOCX', '페이지 나눔이 Word와 조금 다를 수 있습니다. 예전 DOC 파일은 열 수 없습니다.'],
];

/** 단축키, 지원 형식, 저장 위치, 오픈소스 고지 */
export async function showHelp(): Promise<void> {
  const folder = await dataFolder().catch((error) => (console.error(error), '알 수 없음'));
  const licenses = element('pre', { hidden: true, tabIndex: 0 });
  const more = button('오픈소스 고지 보기', async () => {
    licenses.hidden = !licenses.hidden;
    more.ariaExpanded = String(!licenses.hidden);
    licenses.textContent ||= await fetch('/licenses.txt')
      .then((reply) => (reply.ok ? reply.text() : Promise.reject(reply.status)))
      .catch((error) => (console.error(error), '고지문을 읽지 못했습니다.'));
  });
  const dialog = element(
    'dialog',
    { className: 'help', ariaLabel: '도움말' },
    element('h2', {}, `N-Vkit ${version}`),
    ...KEYS.flatMap(([group, keys]) => [
      element('h3', {}, `${group} 단축키`),
      element('dl', {}, ...keys.flatMap(([key, what]) => [element('dt', {}, key), element('dd', {}, what)])),
    ]),
    element('h3', {}, '열 수 있는 형식'),
    element('dl', {}, ...FORMATS.flatMap(([name, limits]) => [element('dt', {}, name), element('dd', {}, limits)])),
    element('p', {}, '보안 프로그램으로 잠긴 회사 문서는 열지 않습니다.'),
    element('h3', {}, '저장 위치'),
    element('p', {}, '최근 문서, 발표노트, 색인은 이 PC의 아래 폴더에만 저장하고 밖으로 보내지 않습니다.'),
    element('p', { className: 'path' }, folder),
    element('h3', {}, '오픈소스'),
    element('p', {}, '여러 오픈소스를 써서 만들었습니다.'),
    more,
    licenses,
    element('div', { className: 'buttons' }, button('닫기', () => dialog.remove())),
  );
  dialog.oncancel = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  dialog.scrollTop = 0;
}
