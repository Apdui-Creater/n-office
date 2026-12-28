/** 영어 이름으로 부르는 한글 글꼴 */
const KOREAN = /[가-힣]|malgun|batang|dotum|gulim|gungsuh|nanum|hcr |pretendard|spoqa|(noto|source han) (sans|serif) (cjk|kr|k)\b/i;
export const isKorean = (font: string): boolean => KOREAN.test(font);
