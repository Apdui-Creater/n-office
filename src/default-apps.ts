import { button, element } from './dom.ts';
import { defaultTypes, openOutside } from './platform.ts';
import { prefs, savePrefs } from './prefs.ts';

const names = (extensions: string[]): string => extensions.map((it) => it.toUpperCase()).join(', ');

/** Windows 설정의 기본 앱 화면을 연다. 한 번 정해진 기본 앱은 사용자만 바꿀 수 있다. */
function chooser(label: string, failed: HTMLElement): HTMLButtonElement {
  return button(label, () => {
    openOutside('defaults').catch((error) => {
      console.error(error);
      failed.textContent = 'Windows 설정을 열지 못했습니다. 시작 단추에서 "기본 앱"을 찾아 주세요.';
    });
  });
}

/** 설정 창의 "기본 앱" 부분 */
export async function defaultsPart(): Promise<HTMLElement[]> {
  const { own, plain, waiting } = await defaultTypes().catch((error) => (console.error(error), { own: [], plain: [], waiting: [] }));
  const note = element('p', { className: 'side-note' });
  note.setAttribute('role', 'alert');
  return [
    element('h2', {}, '기본 앱'),
    element('p', {}, own.length + plain.length ? `두 번 누르면 N-Vkit로 열리는 파일: ${names([...own, ...plain])}` : '파일을 두 번 눌렀을 때 N-Vkit로 열리게 할 수 있습니다. 파일 아이콘은 형식마다 그대로 보입니다.'),
    ...(plain.length ? [element('p', { className: 'default-plain' }, `${names(plain)} 파일은 아직 모두 N-Vkit 아이콘으로 보입니다. 아래에서 N-Vkit를 한 번 더 고르면 형식마다 제 아이콘으로 바뀝니다.`)] : []),
    ...(waiting.length ? [element('p', { className: 'default-waiting' }, `설치할 때 고른 ${names(waiting)} 파일은 지금 다른 프로그램으로 열립니다. 바꾸려면 아래에서 N-Vkit를 고르세요.`)] : []),
    element('div', { className: 'buttons' }, chooser('Windows에서 기본 앱 고르기', note)),
    note,
  ];
}

/** 예전에 기본 앱으로 골라 아이콘이 모두 같게 보이면 홈에서 한 번 알린다. */
export async function drawDefaultsNotice(host: HTMLElement): Promise<void> {
  const plain = prefs().iconNotice ? (await defaultTypes()).plain : [];
  host.hidden = !plain.length;
  if (host.hidden) return void host.replaceChildren();
  const note = element('p', { className: 'side-note' });
  note.setAttribute('role', 'alert');
  host.replaceChildren(
    element('p', {}, `${names(plain)} 파일이 모두 N-Vkit 아이콘으로 보이나요? 기본 앱에서 N-Vkit를 한 번 더 고르면 Word, PDF처럼 형식마다 제 아이콘으로 바뀝니다.`),
    element(
      'div',
      { className: 'buttons' },
      chooser('기본 앱 다시 고르기', note),
      button('닫기', () => {
        savePrefs({ iconNotice: false });
        host.hidden = true;
      }, { title: '설정의 "기본 앱"에서 언제든 다시 할 수 있습니다' }),
    ),
    note,
  );
}
