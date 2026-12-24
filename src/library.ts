import { pageList } from './content.ts';
import { ask } from './dialog.ts';
import { button, element } from './dom.ts';
import { fileIcon } from './icons.ts';
import {
  clearIndex,
  enableIndex,
  excludeFolder,
  includeFolder,
  indexStatus,
  onIndex,
  openIndexed,
  pauseIndex,
  removeIndexed,
  retryIndexed,
  searchIndex,
  type FoundDocument,
  type IndexedDocument,
  type IndexSource,
  type IndexStatus,
} from './platform.ts';
import { find, fold, indexTerms, snippet } from './search.ts';

const TYPING_DELAY = 250;
const SHOWN_PAGES = 3;
const SOURCE_TEXT: Record<IndexSource, string> = {
  same: '',
  changed: '이전 내용: 파일이 바뀌었습니다. 열면 다시 색인합니다',
  missing: '파일 없음',
  unsure: '파일을 읽지 못해 바뀌었는지 모릅니다. 잠시 뒤 다시 확인합니다',
};

/** 시작 화면의 전체 문서 검색과 색인 관리 */
export class Library {
  /** 찾는 중이거나 색인을 관리하는 중이면 최근 문서를 가린다. */
  onBusy?: (busy: boolean) => void;
  private host: HTMLElement;
  private input = element('input', { type: 'search', placeholder: '열었던 문서 전체에서 찾기', ariaLabel: '전체 문서에서 찾을 내용' });
  private bar: HTMLElement;
  private note = element('p', { className: 'library-note' });
  private results = element('div');
  private status: IndexStatus | null = null;
  private managing = false;
  private timer: number | undefined;
  /** 늦게 온 앞의 검색 결과를 버린다. */
  private turn = 0;

  constructor(host: HTMLElement) {
    this.host = host;
    this.bar = element('div', { className: 'library-bar' }, this.input, button('색인 관리', () => this.manage(!this.managing)));
    this.input.oninput = () => {
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => {
        this.managing = false;
        void this.search();
      }, TYPING_DELAY);
    };
    onIndex(() => {
      if (!this.host.hidden) void this.refresh();
    });
  }

  focus(): void {
    this.input.focus();
    this.input.select();
  }

  /** 시작 화면이 나타나거나 색인이 바뀌었을 때 부른다. */
  async refresh(): Promise<void> {
    this.status = await indexStatus().catch((error) => (console.error(error), null));
    const { status } = this;
    this.host.hidden = !status || status.managed;
    if (!status || status.managed) return this.onBusy?.(false);
    if (status.enabled === null) {
      this.host.replaceChildren(this.consent(status));
      return this.onBusy?.(false);
    }
    if (this.bar.parentElement !== this.host) this.host.replaceChildren(this.bar, this.note, this.results);
    if (this.managing) this.drawManagement(status);
    else await this.search();
  }

  private consent({ file }: IndexStatus): HTMLElement {
    const choose = (on: boolean) => () => void enableIndex(on);
    return element(
      'div',
      { className: 'consent' },
      element('h2', {}, '열었던 문서 전체에서 찾기'),
      element(
        'p',
        {},
        '켜면 문서를 열 때 글을 모아 두고, 다음부터 여러 문서를 한 번에 찾습니다. 모은 글은 이 PC에만 암호화 없이 저장하며 밖으로 보내지 않습니다. 언제든 끄고 지울 수 있습니다.',
      ),
      element('p', { className: 'recent-place' }, `저장 위치: ${file}`),
      element('div', { className: 'buttons' }, button('사용 안 함', choose(false)), button('사용', choose(true))),
    );
  }

  private manage(open: boolean): void {
    this.managing = open;
    void this.refresh();
  }

  private async search(): Promise<void> {
    const query = this.input.value;
    const { wanted, first } = indexTerms(query);
    const turn = ++this.turn;
    this.onBusy?.(!!wanted);
    if (!wanted) {
      this.results.replaceChildren();
      this.note.textContent = this.progress();
      return;
    }
    const found = await searchIndex(wanted, first).catch((error) => (console.error(error), undefined));
    if (turn !== this.turn) return;
    const shown = found?.flatMap((document) => this.document(document, query)) ?? [];
    this.results.replaceChildren(...shown);
    this.note.textContent = !found
      ? '색인을 읽지 못했습니다. 프로그램을 다시 켜 주세요.'
      : [shown.length ? `문서 ${shown.length}개에서 찾았습니다.` : this.nothing(), this.progress()].filter(Boolean).join(' ');
  }

  /** 결과가 없는 까닭을 나눠 알린다. */
  private nothing(): string {
    const documents = this.status?.documents ?? [];
    if (!documents.length) return '아직 색인한 문서가 없습니다. 문서를 열면 여기에서 찾을 수 있습니다.';
    const partly = documents.filter(({ unread }) => unread.length).length;
    const pictures = documents.filter(({ empty }) => empty).length;
    return `일치하는 글이 없습니다. 더 짧은 낱말로 찾아 보세요.${pictures ? ` 그림으로 된 문서 ${pictures}개는 찾을 수 없습니다.` : ''}${partly ? ` 문서 ${partly}개는 일부 페이지의 글을 읽지 못했습니다. 색인 관리에서 다시 시도할 수 있습니다.` : ''}`;
  }

  private progress(): string {
    const { documents = [], enabled, paused } = this.status ?? {};
    const left = documents.filter(({ state, source }) => state === 'running' || (state === 'waiting' && source !== 'missing')).length;
    if (!enabled) return '색인을 꺼 두었습니다. 새로 연 문서는 여기에서 찾을 수 없습니다.';
    if (!left) return '';
    return paused ? `문서 ${left}개의 색인을 멈춰 두었습니다.` : `문서 ${left}개를 색인하는 중이라 결과가 아직 일부입니다.`;
  }

  private document({ id, name, folder, source, total, pages }: FoundDocument, query: string): HTMLElement[] {
    const matches = pages.flatMap(({ page, source: text }) => {
      const [match] = find([{ source: text, ...fold(text) }], query);
      return match ? [{ page, text, match }] : [];
    });
    if (!matches.length) return [];
    // 조문의 제목이 든 페이지를 먼저 보여 준다.
    matches.sort((a, b) => Number(b.match.heading) - Number(a.match.heading));
    const place = element('span', { className: 'recent-place' }, [SOURCE_TEXT[source], folder].filter(Boolean).join(' · '));
    const open = (page: number) => async () => {
      if (await openIndexed(id, { page, query })) return;
      place.textContent = '파일을 찾을 수 없습니다. 옮긴 파일은 새 위치에서 한 번 열면 다시 이어집니다.';
    };
    const row = ({ page, text, match }: (typeof matches)[number]) => {
      const [before, word, after] = snippet(text, match);
      const item = button('', () => void open(page)(), { className: 'side-item found' });
      item.append(
        element('span', { className: 'side-page' }, `${page + 1}페이지${match.heading ? ' · 조문' : ''}`),
        element('span', {}, before, element('b', {}, word), after),
      );
      return item;
    };
    const rest = matches.slice(SHOWN_PAGES);
    const more = button(`${total - SHOWN_PAGES}페이지 더 있음`, () => {
      more.replaceWith(...rest.map(row), ...(total > pages.length ? [element('p', { className: 'side-note' }, '나머지는 문서를 열어 찾아 보세요.')] : []));
    });
    return [
      element(
        'section',
        { className: 'found-document' },
        element('header', {}, fileIcon(name), element('b', {}, name), place, ...(source === 'missing' ? [this.removal(id)] : [])),
        ...matches.slice(0, SHOWN_PAGES).map(row),
        ...(rest.length ? [more] : []),
      ),
    ];
  }

  private removal(id: number): HTMLButtonElement {
    return button('색인에서 지우기', () => void removeIndexed(id), { title: '모아 둔 글만 지웁니다. 원본 파일은 그대로입니다' });
  }

  private drawManagement(status: IndexStatus): void {
    this.onBusy?.(true);
    const { enabled, paused, documents, excluded, size, file } = status;
    this.note.textContent = this.progress();
    this.results.replaceChildren(
      element(
        'div',
        { className: 'buttons' },
        button(enabled ? '색인 끄기' : '색인 켜기', () => void enableIndex(!enabled)),
        ...(enabled ? [button(paused ? '다시 시작' : '잠시 멈춤', () => void pauseIndex(!paused))] : []),
        button('제외할 폴더 추가', () => void excludeFolder()),
        button('모두 지우기', () => void this.clear()),
      ),
      element('p', { className: 'library-note' }, `문서 ${documents.length}개 · ${(size / 1024 / 1024).toFixed(1)}MB · ${file}`),
      ...excluded.map((folder) =>
        element('p', { className: 'excluded' }, `제외한 폴더: ${folder} `, button('제외 풀기', () => void includeFolder(folder))),
      ),
      element('ul', {}, ...documents.map((document) => this.managed(document))),
    );
  }

  private managed({ id, name, folder, state, error, source, empty, unread }: IndexedDocument): HTMLElement {
    const states = {
      waiting: '대기',
      running: '색인하는 중',
      done: unread.length ? `일부만 완료: ${pageList(unread)}의 글을 읽지 못했습니다` : empty ? '글자가 없는 문서' : '완료',
      failed: `실패: ${error ?? ''}`,
    };
    return element(
      'li',
      {},
      element(
        'div',
        { className: 'managed' },
        element('span', { className: 'recent-name' }, name),
        element('span', { className: 'recent-place' }, [states[state], state !== 'waiting' && SOURCE_TEXT[source], folder].filter(Boolean).join(' · ')),
      ),
      ...(state === 'failed' || (state === 'done' && unread.length) ? [button('다시 시도', () => void retryIndexed(id))] : []),
      this.removal(id),
    );
  }

  private async clear(): Promise<void> {
    const answer = await ask(
      '모아 둔 글을 모두 지울까요?',
      '저장된 문서 글만 지웁니다. 원본 문서, 최근 문서 목록, 발표노트는 그대로 남습니다.',
      '취소',
      '모두 지우기',
    );
    if (answer === 1) await clearIndex();
  }
}
