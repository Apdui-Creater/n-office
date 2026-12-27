import { element } from './dom.ts';
import { FORMATS, UNSUPPORTED } from './formats.ts';

const KEYS: [group: string, keys: [key: string, what: string][]][] = [
  [
    '문서',
    [
      ['Ctrl+O', '문서 열기'],
      ['Page Up, Page Down', '이전 페이지, 다음 페이지'],
      ['Home, End', '첫 페이지, 마지막 페이지'],
      ['Ctrl+마우스 휠', '확대, 축소'],
      ['끌기, 두 번 누르기', '글 고르기, 낱말 고르기'],
      ['Ctrl+C', '고른 글 복사'],
      ['Ctrl+Z', '형광펜을 들고 있을 때 마지막에 칠한 것 되돌리기'],
      ['Ctrl+F', '문서 안 검색'],
      ['F3, Shift+F3', '다음 결과, 이전 결과'],
      ['Ctrl+Shift+F', '열었던 문서 전체에서 찾기'],
      ['Ctrl+Tab, Ctrl+Shift+Tab', '다음 탭, 이전 탭'],
      ['Ctrl+W', '탭 닫기'],
      ['탭 끌기', '순서 바꾸기, 창 밖에 놓으면 별도 창, 다른 창의 탭 줄에 놓으면 합치기'],
      ['Esc', '고른 글 풀기, 형광펜 놓기, 왼쪽 칸 닫기'],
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

/** 열 수 있는 확장자와 단축키 */
export function drawHelp(host: HTMLElement): void {
  host.replaceChildren(
    element('h1', {}, '도움말'),
    element('h2', {}, '열 수 있는 확장자'),
    element(
      'dl',
      {},
      ...FORMATS.flatMap(({ name, extensions, limits }) => [
        element('dt', {}, name),
        element('dd', {}, element('span', { className: 'extensions' }, ...extensions.map((it) => element('span', {}, it.toUpperCase()))), element('p', {}, limits)),
      ]),
    ),
    element('p', {}, UNSUPPORTED),
    ...KEYS.flatMap(([group, keys]) => [
      element('h2', {}, `${group} 단축키`),
      element('dl', {}, ...keys.flatMap(([key, what]) => [element('dt', {}, key), element('dd', {}, what)])),
    ]),
  );
}
