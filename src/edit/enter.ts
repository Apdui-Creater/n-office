import type { Attrs } from 'prosemirror-model';
import type { EditorState, Transaction } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';

/** 앞 문단에만 속하는 값. 새 문단으로 넘기지 않는다. */
const OWN = ['id', 'markRevision', 'markInsertion', 'numberingRevision', 'formatRevision', 'restoredParagraphPropertiesXml', 'sourceParagraphPropertiesXml', 'pageBreakBefore', 'dropCap', 'frame', 'bookmarks', 'bookmarkAnchors', 'permissions', 'contentControl', 'outerContentControls'];
/** 이어서 칠 글도 따를 글자 모양. 링크나 메모, 변경 표시는 잇지 않는다. */
const LOOKS = ['bold', 'italic', 'underline', 'strike', 'highlight', 'verticalAlign', 'language', 'font', 'runProperties', 'characterStyle'];

/**
 * 부품은 문단 끝에서 Enter 를 누르면 목록, 맞춤, 글꼴을 모두 잃은 새 문단을 만든다. Word 처럼 앞 문단의 모양을 잇는다.
 * 빈 목록에서 빠져나오거나, 제목 다음에 본문이 오는 것은 부품이 잘하므로 넘긴다(undefined).
 */
export function nextParagraph(state: EditorState, nextStyle: (style: string) => string | undefined): Transaction | undefined {
  const { $from, empty } = state.selection;
  const { type, attrs, content } = $from.parent;
  if (!empty || type.name !== 'paragraph' || !content.size || $from.parentOffset !== content.size) return;
  const next = attrs.style && nextStyle(attrs.style);
  if (next && next !== attrs.style && attrs.numId == null) return;
  const marks = (state.storedMarks ?? $from.marks()).filter((mark) => LOOKS.includes(mark.type.name));
  const kept: Attrs = Object.fromEntries(Object.entries(attrs).filter(([name]) => !OWN.includes(name)));
  return state.tr.split($from.pos, 1, [{ type, attrs: kept }]).ensureMarks(marks).scrollIntoView();
}

export function keepLookOnEnter(view: EditorView, nextStyle: (style: string) => string | undefined): void {
  const pass = view.props.handleKeyDown;
  view.setProps({
    handleKeyDown(_view, event) {
      if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.isComposing && view.editable) {
        const change = nextParagraph(view.state, nextStyle);
        if (change) {
          view.dispatch(change);
          // 부품이 문단을 다듬으며 다음에 칠 글자의 모양을 지운다.
          view.dispatch(view.state.tr.setStoredMarks(change.storedMarks));
          return true;
        }
      }
      return pass?.call(this, view, event);
    },
  });
}
