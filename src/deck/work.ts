import type { DocumentError } from '../errors.ts';
import type { Change, Pick } from './build.ts';

export type DeckJob = { op: 'open'; sources: ArrayBuffer[] } | { op: 'make'; picks: Pick[] };
/** problem 은 사용자에게 그대로 보여 줄 까닭이다. */
export type DeckAnswer = { counts: number[] } | { data: Uint8Array<ArrayBuffer>; changes: Change[] } | { problem: DocumentError['title'] };
