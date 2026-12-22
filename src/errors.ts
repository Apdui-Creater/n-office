/** 사용자에게 그대로 보여 줄 수 있는 실패. 그 밖의 오류는 '손상된 파일'로 안내한다. */
export class DocumentError extends Error {
  readonly title: string;
  constructor(title: string, message: string) {
    super(message);
    this.title = title;
  }
}

export const damaged = () =>
  new DocumentError('문서를 열 수 없습니다', '파일이 손상되어 열 수 없습니다. 원본을 다시 받아 열어 주세요.');

export const locked = () =>
  new DocumentError('암호가 걸린 문서입니다', '원래 프로그램에서 암호를 푼 뒤 다시 열어 주세요.');
