import type { ShowFit } from './deck.ts';

/** 문서와 관계없이 다음에도 이어 쓰는 설정 */
export interface Prefs {
  /** 노트 글자 크기(px). 발표자 화면은 이보다 크게 쓴다. */
  noteSize: number;
  presenterNoteSize: number;
  notesOpen: boolean;
  showFit: ShowFit;
  /** 모니터가 두 대일 때 발표자 화면을 함께 쓴다. */
  presenter: boolean;
  /** 끝내기 전에 묻는다. */
  askBeforeEnd: boolean;
}

const KEY = 'prefs';
const DEFAULTS: Prefs = {
  noteSize: 14,
  presenterNoteSize: 22,
  notesOpen: false,
  showFit: 'page',
  presenter: true,
  askBeforeEnd: false,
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

type SizePref = 'noteSize' | 'presenterNoteSize';

/** 글자 크기를 한 단계 바꾸고 새 크기를 돌려준다. */
export function stepSize(which: SizePref, by: number): number {
  const size = Math.min(60, Math.max(10, prefs()[which] + by * 2));
  savePrefs({ [which]: size });
  return size;
}
