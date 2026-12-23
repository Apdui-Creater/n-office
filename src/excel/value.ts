import { format, formatColor } from 'numfmt';

/** 파일에 식 없이 번호만 적는 표시 형식. 한국어 엑셀이 보여 주는 대로이다. */
export const BUILT_IN: Record<number, string> = {
  1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 5: '"₩"#,##0;-"₩"#,##0', 6: '"₩"#,##0;[Red]-"₩"#,##0', 7: '"₩"#,##0.00;-"₩"#,##0.00', 8: '"₩"#,##0.00;[Red]-"₩"#,##0.00',
  9: '0%', 10: '0.00%', 11: '0.00E+00', 12: '# ?/?', 13: '# ??/??', 14: 'yyyy-mm-dd', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'yyyy-mm-dd h:mm',
  27: 'yyyy"年" mm"月" dd"日"', 28: 'mm-dd', 29: 'mm-dd', 30: 'mm-dd-yy', 31: 'yyyy"년" mm"월" dd"일"', 32: 'h"시" mm"분"', 33: 'h"시" mm"분" ss"초"', 34: 'yyyy-mm-dd', 35: 'yyyy-mm-dd', 36: 'yyyy"年" mm"月" dd"日"',
  37: '#,##0;-#,##0', 38: '#,##0;[Red]-#,##0', 39: '#,##0.00;-#,##0.00', 40: '#,##0.00;[Red]-#,##0.00',
  41: '_-* #,##0_-;-* #,##0_-;_-* "-"_-;_-@_-', 42: '_-"₩"* #,##0_-;-"₩"* #,##0_-;_-"₩"* "-"_-;_-@_-', 43: '_-* #,##0.00_-;-* #,##0.00_-;_-* "-"??_-;_-@_-', 44: '_-"₩"* #,##0.00_-;-"₩"* #,##0.00_-;_-"₩"* "-"??_-;_-@_-',
  45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mm:ss.0', 48: '##0.0E+0', 49: '@',
  50: 'yyyy"年" mm"月" dd"日"', 51: 'mm-dd', 52: 'yyyy-mm-dd', 53: 'yyyy-mm-dd', 54: 'mm-dd', 55: 'yyyy-mm-dd', 56: 'yyyy-mm-dd', 57: 'yyyy"年" mm"月" dd"日"', 58: 'mm-dd',
};

export type Value = number | string | boolean;

export interface Shown {
  text: string;
  /** 회계 형식에서 칸의 왼쪽 끝에 붙는 통화 기호 */
  left?: string;
  color?: string;
}

const SKIP = '\u0002';
const FILL = '\u0001';

/** 표시 형식대로 적은 글. 형식이 잘못됐으면 값을 그대로 적는다. */
export function show(value: Value, pattern: string, date1904: boolean): Shown {
  if (typeof value === 'boolean') return { text: value ? 'TRUE' : 'FALSE' };
  // Windows 의 긴 날짜와 시각을 따르라는 형식은 한국어 Windows 의 것으로 적는다.
  if (/^\[\$-F800\]/i.test(pattern)) pattern = 'yyyy"년" m"월" d"일" aaaa';
  else if (/^\[\$-F400\]/i.test(pattern)) pattern = '[$-412]AM/PM h:mm:ss';
  // 요일(aaa)은 우리말로, 나머지 이름은 영어로 적는다. [$-412] 같은 표시가 있으면 그것을 따른다.
  const options = { locale: /a{3}/i.test(pattern) ? 'ko-KR' : 'en-US', epoch1904: date1904, skipChar: SKIP, fillChar: FILL };
  try {
    const color = formatColor(pattern, value);
    // 건너뛴 글자는 그만큼의 빈칸이다.
    const made = format(pattern, value, options).replace(/\u0002./gsu, ' ');
    const [left, right] = made.split(/\u0001./su);
    const shown: Shown = right === undefined ? { text: made } : { text: right, left: left.trimEnd() };
    if (color) shown.color = String(color);
    return shown;
  } catch {
    return { text: String(value) };
  }
}

/** 좁은 칸에서 '일반' 형식의 숫자는 소수 자리부터 줄인다. 그래도 안 들어가면 없다. */
export function shorter(value: number, fits: (text: string) => boolean): string | undefined {
  const [whole, digits = ''] = String(value).split('.');
  if (/e/i.test(digits) || /e/i.test(whole)) return undefined;
  for (let places = Math.min(9, digits.length - 1); places >= 0; places--) {
    const text = value.toFixed(places).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
    if (fits(text)) return text;
  }
  return undefined;
}
