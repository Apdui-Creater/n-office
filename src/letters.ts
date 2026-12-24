const graphemes = new Intl.Segmenter('ko', { granularity: 'grapheme' });

/** 눈에 보이는 글자 하나하나의 처음과 끝. 이모지나 드문 한자, 글자에 덧붙는 부호는 코드가 여럿이어도 한 글자다. */
export const letters = (text: string): [from: number, to: number][] => Array.from(graphemes.segment(text), ({ index, segment }) => [index, index + segment.length]);

/** 두 코드로 적은 글자를 반으로 가르지 않고 자른다. 반쪽이 남은 글은 저장하지 못한다. */
export function cut(text: string, from: number, to: number): string {
  const half = (at: number) => at > 0 && at < text.length && /[\uD800-\uDBFF]/.test(text[at - 1]) && /[\uDC00-\uDFFF]/.test(text[at]);
  from = Math.max(0, from);
  return text.slice(half(from) ? from + 1 : from, half(to) ? to - 1 : to);
}
