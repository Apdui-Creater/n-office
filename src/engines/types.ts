import type { Heading } from '../outline.ts';
import type { Box } from './text.ts';

/** 한 페이지의 글과 그 자리 */
export interface PageText {
  /** 문단마다 줄바꿈으로 나눈 글 */
  readonly text: string;
  boxes(from: number, to: number): Box[];
}

export interface PageSize {
  /** 확대율 100%일 때의 화면 크기(px) */
  width: number;
  height: number;
}

/** 상태 줄에 알릴 표시 제한 */
export interface Limit {
  text: string;
  /** 움직임처럼 PDF 로 바꾸면 어차피 사라지는 것 */
  screenOnly?: boolean;
  /** 더 자세한 내용. 마우스를 올리면 보인다. */
  detail?: string;
  /** 해당하는 페이지(0부터). 있으면 눌러서 차례로 가 볼 수 있다. */
  pages?: readonly number[];
}

export interface OpenOptions {
  /** 여는 중에 취소하면 중단된다. */
  signal: AbortSignal;
  /** 암호를 묻는다. retry 는 앞서 넣은 암호가 틀렸다는 뜻이다. 거절하면 열기를 그만둔다. */
  askPassword(retry: boolean): Promise<string>;
  /** 여는 데 아주 오래 걸릴 문서를 그래도 열지 묻는다. 없으면 열지 않는다. */
  askLarge?(): Promise<boolean>;
  /** Word 의 변경 내용 추적을 표시한 채로 그린다. 없으면 모두 적용한 모습으로 그린다. */
  changes?: boolean;
}

/** 형식마다 다른 부분을 감추는 공통 규칙. 화면 쪽 코드는 이것만 쓴다. */
export interface Engine {
  /** 지금까지 크기가 정해진 페이지. 큰 문서는 여는 동안 늘어난다. */
  readonly pages: readonly PageSize[];
  /** 모든 페이지가 정해졌는가 */
  readonly complete: boolean;
  /** 여러 파일을 이었을 때, 그 페이지가 든 파일의 이름과 그 안에서의 페이지 */
  placeOf?(page: number): string;
  /** 발표할 때 건너뛰도록 숨긴 페이지 */
  readonly hidden?: ReadonlySet<number>;
  /** 문서를 살피는 동안 늘어날 수 있다. */
  readonly limits: readonly Limit[];
  /** 페이지나 표시 제한이 늘거나 끝나면 불린다. 뒤에서 계산하다 실패하면 error 를 넘긴다. */
  onProgress?: (error?: unknown) => void;
  /** host 안에 한 페이지를 그린다. 돌려준 함수는 그 페이지가 쓰던 자원을 놓는다. */
  render(page: number, host: HTMLElement, scale: number): Promise<() => void>;
  /** PDF 로 찍을 페이지를 host 안에 그린다. 화면에는 그림으로 그리는 형식에만 있다. 나머지는 render 를 쓴다. */
  paint?(page: number, host: HTMLElement): Promise<void>;
  /** 표시 제한을 모두 찾았을 때. 없으면 처음부터 다 적혀 있다. */
  readonly checked?: Promise<void>;
  text(page: number): Promise<PageText>;
  /** 문서에 든 목차. 없으면 빈 목록이다. 모든 페이지가 정해진 뒤에 부른다. */
  outline(): Promise<Heading[]>;
  /** 파일에 든 페이지별 발표노트. 노트를 담는 형식에만 있다. */
  notes?(): Promise<string[]>;
  /** 만든 사람이 글을 복사하지 못하게 막은 페이지인가. 모르면 막지 않은 것이다. */
  copyBlocked?(page: number): boolean;
  /** 원본보다 오른쪽으로 몇 번(90도씩) 돌려서 보여 주는 페이지인가. 없으면 돌리지 않는다. */
  turnsOf?(page: number): number;
  /** 암호화된 파일인가. 권한만 막아 두어 암호 없이 열리는 PDF 도 그렇다. */
  readonly encrypted?: boolean;
  close(): void;
}
