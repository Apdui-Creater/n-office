/** 엔진이 줄바꿈과 자간을 계산할 때 부르는 글자 폭 측정 함수를 둔다. 재는 데 쓰는 붓을 돌려준다. */
export function provideMeasure(): (font: string, text: string) => number {
  const pen = new OffscreenCanvas(1, 1).getContext('2d')!;
  let now = '';
  const measure = (font: string, text: string) => {
    if (font !== now) pen.font = now = font;
    return pen.measureText(text).width;
  };
  (globalThis as Record<string, unknown>).measureTextWidth = measure;
  return measure;
}
