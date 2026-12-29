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
    'Word 수정',
    [
      ['Ctrl+S', '저장'],
      ['F12, Ctrl+Shift+S', '다른 이름으로 저장'],
      ['Ctrl+Z, Ctrl+Y', '되돌리기, 다시 하기'],
      ['Ctrl+B, I, U', '굵게, 기울임, 밑줄'],
      ['Ctrl+L, E, R, J', '왼쪽, 가운데, 오른쪽, 양쪽 맞춤'],
      ['Ctrl+F, Ctrl+H', '찾기, 찾아 바꾸기'],
      ['Ctrl+Enter', '다음 페이지로 넘기기'],
    ],
  ],
  [
    '엑셀 수정',
    [
      ['F2', '고른 칸 고치기'],
      ['Alt+Enter', '칸 안에서 줄 바꾸기'],
      ['Ctrl+1', '칸 모양 자세히'],
      ['Alt+=', '합계 넣기'],
      ['F4', '수식의 칸 고정하기'],
      ['Ctrl+D, Ctrl+R', '아래로, 오른쪽으로 채우기'],
    ],
  ],
  [
    'PPT 수정',
    [
      ['빈 자리 누르기, 글 두 번 누르기', '글 쓰기, 글 고치기'],
      ['Esc', '글 쓰기를 마치고 그 칸 고르기'],
      ['Delete', '고른 것 지우기, 왼쪽 목록에서는 슬라이드 지우기'],
      ['Ctrl+D', '똑같이 하나 더'],
      ['Ctrl+G, Ctrl+Shift+G', '묶기, 묶음 풀기'],
      ['←, →, ↑, ↓', '고른 것 옮기기'],
      ['Ctrl+B, I, U', '굵게, 기울임, 밑줄'],
      ['Ctrl+L, E, R, J', '왼쪽, 가운데, 오른쪽, 양쪽 맞춤'],
      ['Ctrl+H', '찾아 바꾸기'],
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
    element('h2', {}, 'Word·엑셀·PPT 문서 고치기'),
    element('p', {}, '저장하면 원본 파일이 바뀝니다. 고치기 전의 파일은 이 PC에 문서마다 10개까지 남겨 두고, [이전 파일]에서 되돌릴 수 있습니다. 남겨 둔 파일에는 문서 내용이 들어 있으니, 여럿이 쓰는 PC라면 설정의 [모든 기록 지우기]로 지워 주세요.'),
    element('p', {}, '함께 넣은 글꼴(Pretendard, Noto Sans KR, 나눔고딕, 나눔명조, Arimo, Tinos, Carlito, Caladea)은 N-Vkit 안에서만 보입니다. 그 글꼴이 없는 PC에서 문서를 열면 다른 글꼴로 보일 수 있습니다.'),
    ...KEYS.flatMap(([group, keys]) => [
      element('h2', {}, `${group} 단축키`),
      element('dl', {}, ...keys.flatMap(([key, what]) => [element('dt', {}, key), element('dd', {}, what)])),
    ]),
  );
}
