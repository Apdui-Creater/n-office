import { detectImage } from '../detect.ts';
import { openDocument } from '../engines/index.ts';
import { openPhoto } from '../engines/photo.ts';
import type { Engine, Limit, OpenOptions, PageSize, PageText } from '../engines/types.ts';
import { DocumentError } from '../errors.ts';
import { detectOutline, type Heading } from '../outline.ts';
import { allPages } from '../print.ts';

/** 이어서 보여 줄 파일 하나 */
export interface Member {
  name: string;
  file: Blob;
  password: string;
  /** 발표를 시작할 페이지. 0부터 */
  start: number;
}

export interface Part {
  name: string;
  engine: Engine;
  /** 이 파일의 첫 페이지가 전체에서 몇 번째인가 */
  first: number;
}

/** 이어 놓은 페이지의 너비. 문서와 사진의 크기가 제각각이라 파일마다 첫 페이지를 여기에 맞춘다. */
const WIDTH = 794;

/** 문서와 사진을 끝까지 연다. 앞 문서의 페이지 수를 알아야 뒤 문서의 자리가 정해진다. */
export async function openMember(file: Blob, options: OpenOptions): Promise<Engine> {
  const data = await file.arrayBuffer();
  const kind = detectImage(new Uint8Array(data));
  if (kind) return openPhoto(data, kind);
  const engine = await openDocument(data, options);
  try {
    await allPages(engine, options.signal);
    if (!engine.pages.length) throw new DocumentError('페이지가 없는 문서', '');
    return engine;
  } catch (error) {
    engine.close();
    throw error;
  }
}

/** 여러 파일을 한 문서처럼 이어서 보여 준다. 보기, 찾기, 발표가 모두 이것을 문서 하나로 다룬다. */
export class JoinedEngine implements Engine {
  readonly parts: readonly Part[];
  readonly pages: readonly PageSize[];
  readonly complete = true;
  /** 문서마다 시작 페이지 앞과, 그 문서가 숨긴 페이지는 발표에서 건너뛴다. */
  readonly hidden: ReadonlySet<number>;
  onProgress?: (error?: unknown) => void;
  private scales: number[];
  /** 목차를 찾을 때 다시 읽지 않도록 읽은 글을 적어 둔다. */
  private read: string[] = [];

  constructor(members: { name: string; engine: Engine; start: number }[]) {
    let first = 0;
    const hidden = new Set<number>();
    this.parts = members.map(({ name, engine, start }) => {
      const part = { name, engine, first };
      // 문서가 짧아졌으면 처음부터 보여 준다.
      const from = start < engine.pages.length ? start : 0;
      for (let page = 0; page < engine.pages.length; page++) if (page < from || engine.hidden?.has(page)) hidden.add(first + page);
      first += engine.pages.length;
      engine.onProgress = (error) => this.onProgress?.(error);
      return part;
    });
    this.hidden = hidden;
    this.scales = this.parts.map(({ engine }) => WIDTH / engine.pages[0].width);
    this.pages = this.parts.flatMap(({ engine }, i) => engine.pages.map(({ width, height }) => ({ width: width * this.scales[i], height: height * this.scales[i] })));
  }

  /** 그 페이지가 든 파일과, 그 파일에서 몇 번째 페이지인가 */
  at(page: number): { part: Part; index: number; page: number } {
    const index = this.parts.findLastIndex(({ first }) => first <= page);
    const part = this.parts[index];
    return { part, index, page: page - part.first };
  }

  placeOf(page: number): string {
    const { part, page: own } = this.at(page);
    return part.engine.pages.length > 1 ? `${part.name} ${own + 1}페이지` : part.name;
  }

  get limits(): readonly Limit[] {
    return this.parts.flatMap(({ name, engine, first }) =>
      engine.limits.map((limit) => ({ ...limit, text: `${name}: ${limit.text}`, pages: limit.pages?.map((page) => first + page) })),
    );
  }

  render(page: number, host: HTMLElement, scale: number): Promise<() => void> {
    const { part, index, page: own } = this.at(page);
    return part.engine.render(own, host, scale * this.scales[index]);
  }

  async text(page: number): Promise<PageText> {
    const { part, index, page: own } = this.at(page);
    const made = await part.engine.text(own);
    this.read[page] = made.text;
    const k = this.scales[index];
    return { text: made.text, boxes: (from, to) => made.boxes(from, to).map(({ x, y, w, h }) => ({ x: x * k, y: y * k, w: w * k, h: h * k })) };
  }

  /** 파일 이름 아래에 그 파일의 목차를 둔다. */
  async outline(): Promise<Heading[]> {
    const all: Heading[] = [];
    for (const { name, engine, first } of this.parts) {
      const own = await engine.outline().catch((error): Heading[] => (console.error(error), []));
      const headings = own.length ? own : detectOutline(Array.from(engine.pages, (_, page) => this.read[first + page] ?? ''));
      all.push({ title: name, level: 0, page: first }, ...headings.map(({ title, level, page }) => ({ title, level: level + 1, page: first + page })));
    }
    return all;
  }

  copyBlocked(page: number): boolean {
    const { part, page: own } = this.at(page);
    return !!part.engine.copyBlocked?.(own);
  }

  close(): void {
    for (const { engine } of this.parts) engine.close();
  }
}
