import type { Mark } from 'prosemirror-model';
import type { Transaction } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';

/** 영어 이름으로 부르는 한글 글꼴 */
const KOREAN = /[가-힣]|malgun|batang|dotum|gulim|gungsuh|nanum|hcr |pretendard|spoqa|(noto|source han) (sans|serif) (cjk|kr|k)\b/i;
export const isKorean = (font: string): boolean => KOREAN.test(font);

type Props = { fontFamilyEastAsia?: string; fontTheme?: Record<string, unknown> };

/**
 * Word 파일은 영문과 한글의 글꼴을 따로 적는데, 부품은 고른 글꼴을 영문 자리에만 적는다. 그대로 저장하면 Word 에서는 한글의 모양이 바뀌지 않는다.
 * 한글 글꼴을 고르면 한글 자리에도 함께 적는다. 영문 글꼴은 Word 처럼 영문에만 적용한다.
 */
export function followKoreanFonts(view: EditorView): void {
  const pass = view.props.dispatchTransaction!;
  view.setProps({
    dispatchTransaction(change) {
      pass.call(view, withHangul(change));
    },
  });
}

/** `marks` 의 한글 자리에 `font` 를 적은 표시 */
function hangul(marks: readonly Mark[], font: string, change: Transaction): Mark {
  const type = change.doc.type.schema.marks.runProperties;
  const { fontTheme, ...props }: Props = marks.find((mark) => mark.type === type)?.attrs.props ?? {};
  const { eastAsia, ...theme } = fontTheme ?? {};
  return type.create({ props: { ...props, fontFamilyEastAsia: font, ...(Object.keys(theme).length && { fontTheme: theme }) } });
}

const koreanFont = (mark: Mark | undefined): string | undefined => (mark?.type.name === 'font' && isKorean(mark.attrs.family ?? '') ? mark.attrs.family : undefined);

export function withHangul(change: Transaction): Transaction {
  const ranges = change.steps.flatMap((step, index) => {
    const { stepType, from, to } = step.toJSON();
    if (stepType !== 'addMark') return [];
    const font = koreanFont((step as unknown as { mark: Mark }).mark);
    const later = change.mapping.slice(index + 1);
    return font ? [{ font, from: later.map(from), to: later.map(to) }] : [];
  });
  for (const { font, from, to } of ranges) {
    change.doc.nodesBetween(from, to, (node, at) => {
      if (node.isText) change.addMark(Math.max(from, at), Math.min(to, at + node.nodeSize), hangul(node.marks, font, change));
    });
  }
  // 글을 고르지 않고 글꼴만 바꾸면 다음에 칠 글자의 모양으로 남는다.
  const next = change.storedMarksSet ? change.storedMarks : null;
  const font = next?.map(koreanFont).find(Boolean);
  return next && font ? change.addStoredMark(hangul(next, font, change)) : change;
}
