export interface PageSize {
  /** 확대율 100%일 때의 화면 크기(px) */
  width: number;
  height: number;
}

/** 형식마다 다른 부분을 감추는 공통 규칙. 화면 쪽 코드는 이것만 쓴다. */
export interface Engine {
  /** 지금까지 크기가 정해진 쪽. 큰 문서는 여는 동안 늘어난다. */
  readonly pages: readonly PageSize[];
  /** 모든 쪽이 정해졌는가 */
  readonly complete: boolean;
  /** 화면에 알릴 표시 제한 */
  readonly limits: readonly string[];
  /** 쪽이 늘거나 끝나면 불린다. 뒤에서 계산하다 실패하면 error 를 넘긴다. */
  onProgress?: (error?: unknown) => void;
  /** host 안에 한 쪽을 그린다. 돌려준 함수는 그 쪽이 쓰던 자원을 놓는다. */
  render(page: number, host: HTMLElement, scale: number): Promise<() => void>;
  close(): void;
}
