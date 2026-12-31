import type { ShowFit } from './deck.ts';
import type { Pane } from './platform.ts';

/** 문서와 관계없이 다음에도 이어 쓰는 설정 */
export interface Prefs {
  /** 처음 여는 문서의 확대율과 왼쪽 칸 */
  fit: 'width' | 'page' | 'actual';
  pane: Pane | null;
  /** 최근 문서와 왼쪽 칸의 글자 크기(px) */
  listSize: number;
  /** 최근 문서와 보던 자리를 기억한다. */
  keepRecent: boolean;
  /** 노트 글자 크기(px). 발표자 화면은 이보다 크게 쓴다. */
  noteSize: number;
  presenterNoteSize: number;
  notesOpen: boolean;
  showFit: ShowFit;
  /** 모니터가 두 대일 때 발표자 화면을 함께 쓴다. */
  presenter: boolean;
  /** 끝내기 전에 묻는다. */
  askBeforeEnd: boolean;
  /** 기본 앱을 다시 고르면 아이콘이 바뀐다고 홈에서 알린다. */
  iconNotice: boolean;
  /** Word 의 수정내역과 메모에 남길 이름. 비어 있으면 'N-Vkit 사용자' */
  author: string;
}

const KEY = 'prefs';
const DEFAULTS: Prefs = {
  fit: 'width',
  pane: null,
  listSize: 14,
  keepRecent: true,
  noteSize: 14,
  presenterNoteSize: 22,
  notesOpen: false,
  showFit: 'page',
  presenter: true,
  askBeforeEnd: false,
  iconNotice: true,
  author: '',
};

export function prefs(): Prefs {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return DEFAULTS;
  }
}

export function savePrefs(changed: Partial<Prefs>): void {
  localStorage.setItem(KEY, JSON.stringify({ ...prefs(), ...changed }));
}

export const resetPrefs = (): void => localStorage.removeItem(KEY);

export const applyListSize = (): void => document.documentElement.style.setProperty('--list-size', `${prefs().listSize}px`);

type SizePref = 'noteSize' | 'presenterNoteSize';

/** 글자 크기를 한 단계 바꾸고 새 크기를 돌려준다. */
export function stepSize(which: SizePref, by: number): number {
  const size = Math.min(60, Math.max(10, prefs()[which] + by * 2));
  savePrefs({ [which]: size });
  return size;
}
