import type { Member } from './bundle/joined.ts';
import type { Turns } from './turned.ts';
import type { Move, Position, Size } from './deck.ts';

/** 발표할 문서 하나, 또는 이어서 발표할 묶음 */
export type Shown = { file: Blob; password: string; turns?: Turns } | { members: Member[] };

/** 발표하는 창이 청중 화면에 보내는 말 */
export type ToAudience =
  /** 발표를 시작할 때의 문서. 그 뒤 원본이 바뀌어도 이 내용을 보여 준다. */
  | { kind: 'document'; content: Shown }
  | { kind: 'position'; position: Position };

/** 청중 화면이 발표하는 창에 보내는 말 */
export type FromAudience =
  | { kind: 'hello' }
  | { kind: 'size'; size: Size }
  | { kind: 'shown'; page: number }
  | { kind: 'failed' }
  | { kind: 'press'; key: string; code: string }
  | { kind: 'move'; move: Move };

/** 두 창은 같은 프로그램 안에서만 들리는 통로로 이야기한다. 통로 이름은 창마다 다르다. */
export const openLink = (audienceLabel: string): BroadcastChannel => new BroadcastChannel(audienceLabel);

export const audienceLabelOf = (mainLabel: string): string => `audience-${mainLabel}`;
