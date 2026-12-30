import { version } from '../package.json';
import { copyText } from './copy.ts';
import { button, element } from './dom.ts';
import { FORMATS } from './formats.ts';
import logo from './logo.png';
import { dataFolder, latestVersion, openOutside, openPanel } from './platform.ts';

const CONTACT = 'ndir.supply@gmail.com';

/** 정식판은 1.0 부터이다. */
const kind = Number.parseInt(version, 10) < 1 || version.includes('-') ? '시험판' : '정식판';

/** 눌러서 복사하고, 됐는지를 단추에 잠깐 보여 준다. */
function copyButton(label: string, text: string): HTMLButtonElement {
  const made = button(label, async () => {
    made.textContent = await copyText(text).then(
      () => '복사함',
      (error) => (console.error(error), '복사 실패'),
    );
    setTimeout(() => (made.textContent = label), 1500);
  });
  return made;
}

/** 버전, 새 버전, 지원하는 확장자, 연락처, 저장 위치, 오픈소스 고지 */
export async function drawAbout(host: HTMLElement): Promise<void> {
  const state = element('p', { className: 'update', role: 'status' }, '새 버전이 있는지 확인하는 중입니다…');
  const failed = element('p', { className: 'side-note', role: 'status' });
  const go = (what: 'download' | 'report' | 'suggest', instead: string) => () =>
    void openOutside(what).then(
      () => (failed.textContent = ''),
      (error) => (console.error(error), (failed.textContent = instead)),
    );
  const mail = (what: 'report' | 'suggest') => go(what, `메일 프로그램을 열지 못했습니다. ${CONTACT}로 직접 보내 주세요.`);

  const path = element('p', { className: 'path' });
  const licenses = element('pre', { hidden: true, tabIndex: 0 });
  const more = button('오픈소스 고지 보기', async () => {
    licenses.hidden = !licenses.hidden;
    more.ariaExpanded = String(!licenses.hidden);
    licenses.textContent ||= await fetch('/licenses.txt')
      .then((reply) => (reply.ok ? reply.text() : Promise.reject(reply.status)))
      .catch((error) => (console.error(error), '고지문을 읽지 못했습니다.'));
  });

  host.replaceChildren(
    element(
      'header',
      {},
      element('img', { src: logo, alt: '' }),
      element('div', {}, element('h1', {}, 'N-Vkit'), element('p', {}, `버전 ${version} (${kind})`)),
      copyButton('버전 복사', `N-Vkit ${version}`),
    ),
    state,
    element('h2', {}, '열 수 있는 확장자'),
    element('p', { className: 'extensions' }, ...FORMATS.flatMap(({ extensions }) => extensions).map((it) => element('span', {}, it.toUpperCase()))),
    button('형식마다 알아둘 점', () => void openPanel('help')),
    element('h2', {}, '오류 제보와 개선 제안'),
    element('p', {}, '누르면 메일 쓰는 창이 열립니다. 회사 내부 문서는 붙이지 말아 주세요.'),
    element('div', { className: 'buttons' }, button('오류 제보', mail('report'), { className: 'primary' }), button('개선 제안', mail('suggest')), copyButton('메일 주소 복사', CONTACT)),
    element('p', { className: 'path' }, CONTACT),
    failed,
    element('h2', {}, '저장 위치'),
    element('p', {}, '최근 문서, 발표노트, 색인은 이 PC의 아래 폴더에만 저장하고 밖으로 보내지 않습니다. 인터넷은 새 버전 번호를 확인할 때만 씁니다.'),
    path,
    element('h2', {}, '오픈소스'),
    element('p', {}, '여러 오픈소스를 써서 만들었습니다.'),
    more,
    licenses,
  );

  void dataFolder().then(
    (folder) => (path.textContent = folder),
    (error) => (console.error(error), (path.textContent = '알 수 없음')),
  );
  try {
    const latest = await latestVersion(true);
    state.classList.toggle('newer', latest.newer);
    if (latest.newer) state.replaceChildren(element('span', {}, `새 버전 ${latest.version}이 나왔습니다.`), button('내려받기', go('download', '브라우저를 열지 못했습니다.'), { className: 'primary' }));
    else state.textContent = latest.version ? '가장 새로운 버전을 쓰고 있습니다.' : '아직 정식으로 배포한 버전이 없습니다. 나오면 여기와 [정보] 단추에 주황색 점으로 알려 드립니다.';
  } catch (error) {
    console.error(error);
    state.textContent = '새 버전을 확인하지 못했습니다. 인터넷 연결을 확인해 주세요.';
  }
}
