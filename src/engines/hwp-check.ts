/** 엔진이 돌려주는 글 조각 가운데 검사에 쓰는 부분 */
interface Run {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  fontFamily: string;
  secIdx?: number;
  paraIdx?: number;
  charStart?: number;
  parentParaIdx?: number;
  cellPath?: CellStep[];
}

interface CellStep {
  controlIndex: number;
  cellIndex: number;
  cellParaIndex: number;
}

/** 검사에 쓰는 엔진 기능. HwpDocument 가 이 모양을 갖추고 있다. */
export interface CheckedDocument {
  getPageInfo(page: number): string;
  getPageTextLayout(page: number): string;
  getParagraphCount(section: number): number;
  getParagraphLength(section: number, paragraph: number): number;
  getTextRange(section: number, paragraph: number, from: number, count: number): string;
  getCellParagraphCountByPath(section: number, parent: number, path: string): number;
  getCellParagraphLengthByPath(section: number, parent: number, path: string): number;
  getTextInCellByPath(section: number, parent: number, path: string, from: number, count: number): string;
}

/** 본문 구역 하나 또는 표의 칸 하나 */
interface Container {
  section: number;
  parent: number;
  path?: CellStep[];
  /** 문단마다 화면에 나온 마지막 글자와 페이지 */
  drawn: Map<number, { end: number; page: number }>;
}

const MIN_OVERLAP_WIDTH = 8;
const MIN_OVERLAP_HEIGHT = 0.45;

export function hasOverlap(runs: readonly Pick<Run, 'text' | 'x' | 'y' | 'w' | 'h'>[]): boolean {
  const visible = runs.filter((run) => run.text.trim() && run.w > 4).sort((a, b) => a.y - b.y);
  return visible.some((a, i) => {
    for (let j = i + 1; j < visible.length && visible[j].y < a.y + a.h; j++) {
      const b = visible[j];
      const width = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const height = Math.min(a.y + a.h, b.y + b.h) - b.y;
      if (width > MIN_OVERLAP_WIDTH && height > MIN_OVERLAP_HEIGHT * Math.min(a.h, b.h)) return true;
    }
    return false;
  });
}

/**
 * 엔진은 글을 잘못 그려도 알려 주지 않는다. 페이지마다 그려진 글을 모아 겹친 곳을 찾고,
 * 다 모은 뒤 파일에 든 글과 견주어 화면에 나오지 않은 글을 찾는다.
 * 한 글자도 그려지지 않은 표의 칸은 찾지 못한다.
 */
export class HwpCheck {
  readonly fonts = new Set<string>();
  private problems = new Set<number>();
  private containers = new Map<string, Container>();
  private doc: CheckedDocument;

  constructor(doc: CheckedDocument) {
    this.doc = doc;
  }

  addPage(page: number): void {
    const { runs } = JSON.parse(this.doc.getPageTextLayout(page)) as { runs: Run[] };
    const { width, height } = JSON.parse(this.doc.getPageInfo(page)) as { width: number; height: number };
    // 페이지를 넘어간 표는 나머지가 다음 페이지에 나오지 않고 잘려 나간다.
    const outside = runs.some(({ text, x, y, w, h }) => /[\p{L}\p{N}]/u.test(text) && (y + h / 2 > height || y + h / 2 < 0 || x > width || x + w < 0));
    if (outside || hasOverlap(runs)) this.problems.add(page);
    for (const run of runs) {
      this.fonts.add(run.fontFamily);
      // 페이지 번호처럼 엔진이 만들어 넣은 글에는 원문 위치가 없다.
      if (run.secIdx === undefined || run.charStart === undefined) continue;
      const { drawn } = this.containerOf(run);
      const paragraph = run.cellPath ? run.cellPath.at(-1)!.cellParaIndex : run.paraIdx!;
      const end = Math.max(drawn.get(paragraph)?.end ?? 0, run.charStart + run.text.length);
      drawn.set(paragraph, { end, page });
    }
  }

  /** 글이 겹치거나 빠진 페이지(0부터) */
  finish(): number[] {
    for (const container of this.containers.values()) {
      let page = Math.min(...[...container.drawn.values()].map((d) => d.page));
      for (let i = 0; i < this.paragraphCount(container); i++) {
        const drawn = container.drawn.get(i);
        if (drawn) page = drawn.page;
        if (/[\p{L}\p{N}]/u.test(this.textAfter(container, i, drawn?.end ?? 0))) this.problems.add(page);
      }
    }
    return [...this.problems].sort((a, b) => a - b);
  }

  private containerOf(run: Run): Container {
    const path = run.cellPath && withParagraph(run.cellPath, 0);
    const key = JSON.stringify([run.secIdx, path && run.parentParaIdx, path]);
    let container = this.containers.get(key);
    if (!container) {
      container = { section: run.secIdx!, parent: run.parentParaIdx ?? 0, path, drawn: new Map() };
      this.containers.set(key, container);
    }
    return container;
  }

  private paragraphCount({ section, parent, path }: Container): number {
    return path
      ? this.doc.getCellParagraphCountByPath(section, parent, JSON.stringify(path))
      : this.doc.getParagraphCount(section);
  }

  private textAfter({ section, parent, path }: Container, paragraph: number, from: number): string {
    if (!path) {
      const rest = this.doc.getParagraphLength(section, paragraph) - from;
      return rest > 0 ? this.doc.getTextRange(section, paragraph, from, rest) : '';
    }
    const place = JSON.stringify(withParagraph(path, paragraph));
    const rest = this.doc.getCellParagraphLengthByPath(section, parent, place) - from;
    return rest > 0 ? this.doc.getTextInCellByPath(section, parent, place, from, rest) : '';
  }
}

const withParagraph = (path: CellStep[], paragraph: number): CellStep[] =>
  path.map((step, i) => (i === path.length - 1 ? { ...step, cellParaIndex: paragraph } : step));
