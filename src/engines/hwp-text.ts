import type { Piece } from './text.ts';

interface Run {
  text: string;
  /** 특수 글자를 바꿔 그린 글. 글자 수가 같을 때만 쓴다. */
  displayText?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  charX: number[];
  secIdx?: number;
  paraIdx?: number;
  parentParaIdx?: number;
  cellPath?: unknown;
}

/** 엔진이 돌려준 글 배치를 조각으로 바꾼다. */
export function piecesOf(layout: string): Piece[] {
  let last = '';
  return (JSON.parse(layout) as { runs: Run[] }).runs.map((run) => {
    const { text, displayText, x, y, w, h, charX } = run;
    // 페이지 번호처럼 원문 위치가 없는 글은 줄마다 따로 본다.
    const paragraph =
      run.secIdx === undefined ? `y${y}` : JSON.stringify([run.secIdx, run.paraIdx, run.parentParaIdx, run.cellPath]);
    const starts = paragraph !== last;
    last = paragraph;
    return { text: displayText?.length === text.length ? displayText : text, x, y, w, h, edges: charX, starts };
  });
}
