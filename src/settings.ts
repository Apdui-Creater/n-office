import { ask } from './dialog.ts';
import { button, element } from './dom.ts';
import { removeDrafts } from './notebook.ts';
import { clearRecords, enableIndex, indexStatus, type RecordKind } from './platform.ts';
import { applyListSize, prefs, resetPrefs, savePrefs, type Prefs } from './prefs.ts';

const RECORDS: Record<RecordKind, string> = { recent: '최근 문서 목록', notes: '발표노트', bundles: '문서 묶음', index: '모아 둔 글' };

type Choices<T> = [value: T, label: string][];

/** 고르면 바로 저장하는 설정 창. 닫힐 때까지 기다린다. */
export function showSettings(): Promise<void> {
  return new Promise((resolve) => {
    const dialog = element('dialog', { className: 'settings', ariaLabel: '환경 설정' });
    const close = () => {
      dialog.remove();
      resolve();
    };
    dialog.oncancel = close;
    void draw(dialog, close);
    document.body.append(dialog);
    dialog.showModal();
  });
}

async function draw(dialog: HTMLElement, close: () => void): Promise<void> {
  const index = await indexStatus().catch((error) => (console.error(error), null));
  const now = prefs();

  function choice<K extends keyof Prefs>(label: string, key: K, choices: Choices<Prefs[K]>, changed?: () => void): HTMLElement {
    const select = element('select', {}, ...choices.map(([value, text]) => element('option', { selected: value === now[key] }, text)));
    select.onchange = () => {
      savePrefs({ [key]: choices[select.selectedIndex][0] });
      changed?.();
    };
    return element('label', { className: 'setting' }, label, select);
  }
  const toggle = (label: string, checked: boolean, change: (on: boolean) => void, disabled = false) => {
    const input = element('input', { type: 'checkbox', checked, disabled });
    input.onchange = () => change(input.checked);
    return element('label', { className: 'setting check' }, input, label);
  };
  const saved = element('p', { className: 'side-note' });
  saved.setAttribute('role', 'status');

  dialog.replaceChildren(
    element('h2', {}, '환경 설정'),
    element('h3', {}, '처음 여는 문서'),
    choice('확대율', 'fit', [
      ['width', '폭 맞춤'],
      ['page', '페이지 맞춤'],
      ['actual', '100%'],
    ]),
    choice('왼쪽 칸', 'pane', [
      [null, '닫아 두기'],
      ['outline', '목차'],
      ['pages', '페이지 미리보기'],
      ['summary', '요약'],
    ]),
    element('p', { className: 'side-note' }, '본 적이 있는 문서는 지난번에 보던 대로 열립니다.'),
    element('h3', {}, '화면'),
    choice(
      '목록 글자 크기',
      'listSize',
      [
        [14, '보통'],
        [16, '크게'],
        [19, '아주 크게'],
      ],
      applyListSize,
    ),
    element('h3', {}, '발표'),
    choice('화면에 맞추기', 'showFit', [
      ['page', '페이지 전체'],
      ['width', '폭 맞춤'],
    ]),
    toggle('모니터가 두 대면 발표자 화면 함께 쓰기', now.presenter, (presenter) => savePrefs({ presenter })),
    toggle('끝내기 전에 묻기', now.askBeforeEnd, (askBeforeEnd) => savePrefs({ askBeforeEnd })),
    element('h3', {}, '기록'),
    toggle('최근 문서와 보던 자리 기억하기', now.keepRecent, (keepRecent) => savePrefs({ keepRecent })),
    toggle(
      index?.managed ? '전체 검색 색인 (회사 설정으로 꺼져 있습니다)' : '전체 검색을 위해 연 문서의 글을 이 PC에 모아 두기',
      !!index?.enabled && !index.managed,
      (on) => void enableIndex(on).catch((error) => {
        console.error(error);
        saved.textContent = '색인 설정을 바꾸지 못했습니다. 프로그램을 다시 켜 주세요.';
      }),
      !index || index.managed,
    ),
    element('p', { className: 'side-note' }, '꺼도 이미 쌓인 기록은 남습니다. 지우려면 아래 단추를 누르세요.'),
    saved,
    element(
      'div',
      { className: 'buttons' },
      button('노트까지 모든 기록 지우기', async () => {
        const answer = await ask(
          '기록을 모두 지울까요?',
          '모든 문서의 발표노트, 최근 문서 목록, 저장한 문서 묶음, 모아 둔 글을 지웁니다. 되돌릴 수 없습니다. 원본 문서와 환경 설정은 그대로 남습니다.',
          '취소',
          '모두 지우기',
        );
        if (answer !== 1) return;
        const left = await clearRecords().catch((error) => (console.error(error), undefined));
        if (left) removeDrafts();
        saved.textContent = !left
          ? '기록을 지우지 못했습니다. 프로그램을 다시 켜고 해 보세요.'
          : left.length
            ? `다음은 다 지우지 못했습니다: ${left.map((kind) => RECORDS[kind]).join(', ')}. 프로그램을 다시 켜고 해 보세요. 나머지는 지웠습니다.`
            : '기록을 모두 지웠습니다.';
      }),
      button('처음 값으로', () => {
        resetPrefs();
        applyListSize();
        void draw(dialog, close);
      }, { title: '색인 사용 여부와 쌓인 기록은 그대로 둡니다' }),
      button('닫기', close),
    ),
  );
}
