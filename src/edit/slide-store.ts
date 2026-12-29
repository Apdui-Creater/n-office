import type { PptxSection, PptxSlide } from 'ooxml-core/pptx';
import { easeText } from './slide-fix.ts';

interface Size {
  slideSize?: object;
  canvasSize: { width: number; height: number };
  firstSlideNumber?: number;
}

interface Deck extends Size {
  slides: readonly PptxSlide[];
  currentSlide: number;
  sections: PptxSection[];
}

type Past = Size & object;

/** 부품이 문서를 담아 두는 곳. 부품이 밖에 알리지 않은 것이라, 부품을 올리면 tests/smoke.ts 로 확인한다. */
interface Insides {
  store: { get(): Deck; set(change: Partial<Deck>): void };
  editor: {
    history: Record<'undo' | 'redo', (now: Past) => { snapshot: Past } | undefined> & { record(past: Past, label?: string): void };
    updateSections(sections: PptxSection[]): void;
  };
}

const sizeOf = ({ slideSize, canvasSize, firstSlideNumber }: Size): Size => ({ slideSize, canvasSize, firstSlideNumber });

/**
 * 새로 넣거나 옮긴 슬라이드를 앞 슬라이드의 구역에 넣는다. 그러지 않으면 목록의 맨 아래로 가고, 저장한 파일의 구역에서도 빠진다.
 * 바꿀 것이 없으면 undefined. at 은 옮긴 슬라이드가 놓인 자리.
 */
export function keepSections(before: readonly PptxSlide[], after: readonly PptxSlide[], sections: PptxSection[], at?: number): Pick<Deck, 'slides' | 'sections'> | undefined {
  if (!sections.length || !before.length) return undefined;
  const old = new Set(before.map(({ id }) => id));
  const same = after.length === before.length && after.every(({ id }) => old.has(id));
  const moved = same && at !== undefined && after.some(({ id }, i) => id !== before[i].id) ? after[at]?.id : undefined;
  let changed = false;
  const slides: PptxSlide[] = [];
  after.forEach((slide, i) => {
    let next = slide;
    if (slide.id === moved || !old.has(slide.id)) {
      const [ahead, behind] = [slides[i - 1], after[i + 1]];
      const near = ahead ?? behind;
      const settled = slide.id === moved && [ahead, behind].some((each) => each?.sectionId === slide.sectionId);
      if (!settled && near?.sectionId) next = { ...slide, sectionId: near.sectionId, sectionName: near.sectionName };
      changed ||= !old.has(slide.id) || next !== slide;
    }
    slides.push(next);
  });
  if (!changed) return undefined;
  // 숫자가 아닌 번호가 있으면 부품이 저장할 때 슬라이드에 적힌 구역으로 다시 채운다.
  return { slides, sections: sections.map((section) => ({ ...section, slideIds: slides.filter(({ sectionId }) => sectionId === section.id).map(({ id }) => id) })) };
}

/** 슬라이드 크기와 시작 번호도 되돌릴 수 있게 하고, 새 슬라이드를 구역에 넣는다. 지금 슬라이드 크기를 알려 주는 함수를 돌려준다. */
export function mendStore(viewer: object): () => Size['canvasSize'] {
  const { store, editor } = viewer as Insides;
  const { history } = editor;
  const { set } = store;
  const { record } = history;
  store.set = (change) => {
    const now = store.get();
    // 크기를 직접 고칠 때는 부품이 되돌릴 자리를 남기지 않는다.
    if (!change.slides && (change.slideSize || change.canvasSize || (change.firstSlideNumber !== undefined && change.firstSlideNumber !== (now.firstSlideNumber ?? 1)))) editor.updateSections(now.sections);
    const at = change.slides ? (change.currentSlide ?? now.currentSlide) : 0;
    const eased = change.slides && now.slides[at]?.id === change.slides[at]?.id && easeText(now.slides[at].elements, change.slides[at].elements, now.canvasSize.height);
    if (eased) change = { ...change, slides: change.slides!.with(at, { ...change.slides![at], elements: eased }) };
    set(change.slides && !change.sections ? { ...change, ...keepSections(now.slides, change.slides, now.sections, change.currentSlide) } : change);
  };
  history.record = (past, label) => record(Object.assign(past, sizeOf(store.get())), label);
  for (const way of ['undo', 'redo'] as const) {
    const go = history[way];
    history[way] = (now) => {
      const back = go(Object.assign(now, sizeOf(store.get())));
      if (back) set(sizeOf(back.snapshot));
      return back;
    };
  }
  return () => store.get().canvasSize;
}
