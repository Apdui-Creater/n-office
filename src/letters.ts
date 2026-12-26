const graphemes = new Intl.Segmenter('ko', { granularity: 'grapheme' });

/** 눈에 보이는 글자 하나하나의 처음과 끝. 이모지나 드문 한자, 글자에 덧붙는 부호는 코드가 여럿이어도 한 글자다. */
export const letters = (text: string): [from: number, to: number][] => Array.from(graphemes.segment(text), ({ index, segment }) => [index, index + segment.length]);

/** 한 글자를 가르지 않고 자른다. 끝이 글자 가운데면 그 글자를 통째로 뺀다. 이모지의 반쪽이 남은 글은 저장하지도 못한다. */
export function cut(text: string, from: number, to: number): string {
  from = Math.max(0, from);
  to = Math.min(text.length, to);
  const parts = graphemes.segment(text);
  const first = parts.containing(from);
  if (first && first.index < from) from = first.index + first.segment.length;
  const last = parts.containing(to);
  if (last) to = last.index;
  return from < to ? text.slice(from, to) : '';
}
