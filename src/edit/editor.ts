export interface EditState {
  dirty: boolean;
  /** 지금 있는 자리. Word 는 페이지, 엑셀은 고른 칸과 그 합계 */
  place: string;
  /** 퍼센트 */
  zoom: number;
  canUndo: boolean;
  canRedo: boolean;
  /** 방금 한 것이 되지 않은 까닭 */
  refused?: string | undefined;
}

/** 보기와 고치기를 오갈 때 이어 갈 자리 */
export interface Spot {
  /** 0부터 */
  page: number;
  /** 그 자리의 앞에 있는 글이 문서 전체에서 차지하는 비율. 보기와 고치기는 페이지를 다르게 나누므로 Word 는 이것으로 찾는다. */
  before?: number;
  /** 엑셀의 시트 이름 */
  sheet?: string;
}

/** 문서를 고치는 부품이 갖출 것. Desk 는 이것만 쓰므로, 부품을 바꾸거나 형식을 더해도 Desk 는 그대로다. */
export interface Editor {
  /** 자리를 옮기거나 고칠 때마다 불린다. */
  onChange?: (state: EditState) => void;
  /** 문서가 바뀔 때마다 불린다. */
  onEdit?: () => void;
  readonly state: EditState;
  readonly dirty: boolean;
  /** 지금 보고 있는 자리 */
  readonly spot: Spot;
  goTo(spot: Spot): Promise<void> | void;
  /** 도구 줄을 채우고, 상태를 다시 보여 주는 함수를 돌려준다. */
  tools(host: HTMLElement): () => void;
  /** 초안으로 적을 내용. 확인은 하지 않는다. 지금 적으면 쓰던 것을 방해할 때는 없다. */
  bytes(): Promise<Uint8Array | undefined>;
  /** 저장할 내용. 다시 열어 화면의 문서와 견주어, 빠진 것이 있으면 던진다. `missing` 은 원본에 처음부터 없던 것이다. */
  checked(missing: Set<string>): Promise<Uint8Array>;
  /** 저장하기 전에 알릴 것. 알리고도 저장한 것은 다시 알리지 않는다. */
  concern(): string | undefined;
  /** 쓰던 글을 문서에 넣는다. 넣지 못했으면 그 까닭을 돌려준다. */
  settle(): Promise<string | undefined>;
  saved(): void;
  rename(name: string): void;
  undo(): void;
  redo(): void;
  zoom(percent: number): void;
  focus(): void;
  close(): void;
  /** 도구 줄에 없는 기능의 단축키인가. 모르고 켜면 끌 방법이 없어 막는다. */
  unwanted(event: KeyboardEvent): boolean;
}
