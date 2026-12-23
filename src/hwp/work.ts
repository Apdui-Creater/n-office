import type { HwpDocument } from '@rhwp/core';
import { isReadOnlyHwp } from '../detect.ts';
import { join } from './join.ts';
import { pack, unpack, type Package } from './package.ts';
import { hidePreview } from './preview.ts';
import { cut, type Place } from './split.ts';

export type HwpKind = 'hwp' | 'hwpx';

/** 읽을 문서 하나 */
export interface Given {
  data: ArrayBuffer;
  kind: HwpKind;
  password: string;
}

export interface Pair {
  find: string;
  replace: string;
}

/** 여러 부로 만들 때 한 부에 채울 값. 이름은 누름틀의 이름이다. */
export type Values = Record<string, string>;

export type HwpJob =
  | { op: 'look'; from: Given }
  | { op: 'convert'; from: Given; to: HwpKind }
  | { op: 'join'; from: Given[]; to: HwpKind; restart: boolean }
  /** 페이지는 0부터 세고 to 는 넣지 않는다. */
  | { op: 'split'; from: Given; ranges: [from: number, to: number][]; restart: boolean }
  | { op: 'replace'; from: Given; pairs: Pair[]; exact: boolean }
  | { op: 'fill'; from: Given; rows: Values[] }
  | { op: 'lock'; from: Given; password: string }
  | { op: 'unlock'; from: Given }
  | { op: 'images'; from: Given }
  | { op: 'clean'; from: Given; author: boolean; memos: boolean };

/** 문서를 고르자마자 보여 줄 것 */
export interface Look {
  pages: number;
  /** 구역이 시작하는 페이지. 0부터 */
  sections: number[];
  /** 누름틀의 이름과 지금 적힌 글. 같은 이름은 한 번만 */
  fields: { name: string; value: string }[];
  author: string;
  memos: number;
  images: number;
}

export interface Made {
  data: Uint8Array<ArrayBuffer>;
  kind: string;
  /** 나눈 파일에 든 원래 페이지. 1부터 */
  pages?: [from: number, to: number];
}

/** 하지 못한 까닭. readonly 는 만든 사람이 복사와 인쇄를 막아 둔 배포용 문서이고, differs 는 만든 파일의 글이 원본과 달라 저장하지 않은 것이다. */
export type Problem = 'locked' | 'wrong' | 'readonly' | 'broken' | 'differs';

export type HwpAnswer = { look: Look } | { files: Made[]; notes: string[]; count?: number } | { problem: Problem };

type Engine = typeof HwpDocument;
type Doc = HwpDocument;

export class Refused extends Error {
  readonly problem: Problem;
  constructor(problem: Problem) {
    super(problem);
    this.problem = problem;
  }
}

const parsed = <T>(json: string): T => JSON.parse(json) as T;
const list = (n: number): number[] => Array.from({ length: n }, (_, i) => i);

interface Field {
  fieldId: number;
  fieldType: string;
  name: string;
  value: string;
}

/** 이름 붙인 누름틀. 한 이름을 여러 곳에 쓴 문서도 많다. */
const fieldsOf = (doc: Doc): Field[] => parsed<Field[]>(doc.getFieldList()).filter(({ fieldType, name }) => fieldType === 'clickhere' && name);

/** 회사 보안 프로그램이 남긴 추적 표시. 지우지 않는다. */
const TRACE = /\|?Fasoo_Trace_ID:\S*/;

export class HwpWork {
  private engine: Engine;
  /** 원본에 걸린 암호. 새 파일에도 건다. */
  private password = '';

  constructor(engine: Engine) {
    this.engine = engine;
  }

  async run(job: HwpJob): Promise<Exclude<HwpAnswer, { problem: string }>> {
    if (job.op === 'join') return this.join(job.from, job.to, job.restart);
    const doc = this.open(job.from);
    const { kind } = job.from;
    this.password = job.from.password;
    try {
      switch (job.op) {
        case 'look':
          return { look: this.look(doc) };
        case 'convert':
          return this.convert(doc, job.to);
        case 'split':
          return await this.split(doc, kind, job.ranges, job.restart);
        case 'replace':
          return this.replace(doc, kind, job.pairs, job.exact);
        case 'fill':
          return this.fill(job.from, job.rows);
        case 'lock':
          return this.lock(doc, kind, job.password);
        case 'unlock':
          return { files: [this.save(doc, kind, '')], notes: [] };
        case 'images':
          return await this.images(doc);
        case 'clean':
          return this.clean(doc, kind, job.author, job.memos);
      }
    } finally {
      doc.free();
    }
  }

  private open({ data, password }: Given): Doc {
    const bytes = new Uint8Array(data);
    if (isReadOnlyHwp(bytes)) throw new Refused('readonly');
    try {
      return password ? this.engine.openWithPassword(bytes, password) : new this.engine(bytes);
    } catch (error) {
      const locked = /암호|비밀번호|password|encrypt/i.test(String(error));
      if (!locked) console.error(error);
      throw new Refused(!locked ? 'broken' : password ? 'wrong' : 'locked');
    }
  }

  private bytesOf(doc: Doc, kind: HwpKind): Uint8Array<ArrayBuffer> {
    return (kind === 'hwp' ? doc.exportHwp() : doc.exportHwpx()) as Uint8Array<ArrayBuffer>;
  }

  /** 저장하기 전에 다시 열어 글이 그대로인지 본다. 다르면 저장하지 않는다. */
  private save(doc: Doc, kind: HwpKind, password = this.password): Made {
    // 고친 문단의 화면이 옛것으로 남아 있을 수 있어 처음부터 다시 놓게 한다.
    doc.setDpi(doc.getDpi());
    const data = !password ? this.bytesOf(doc, kind) : ((kind === 'hwp' ? doc.exportHwpWithPassword(password) : doc.exportHwpxWithPassword(password)) as Uint8Array<ArrayBuffer>);
    if (password && kind === 'hwp') hidePreview(data);
    const again = this.open({ data: data.buffer, kind, password });
    try {
      if (!this.sameText(doc, again, kind)) throw new Refused('differs');
    } finally {
      again.free();
    }
    return { data, kind };
  }

  /**
   * 고친 문서는 엔진이 칸의 높이를 다시 재지 않아 끝이 가려질 때가 있다. 저장한 파일에만 더 보이는 글이 있으면,
   * 다른 형식으로 저장한 것과 견줘 정말 있는 글인지 본다. 빠지거나 바뀐 글이 있으면 언제나 거짓이다.
   */
  private sameText(doc: Doc, again: Doc, kind: HwpKind): boolean {
    const [before, after] = [textsOf(doc), textsOf(again)];
    // 저장하면 표의 번호가 바뀌는 문서가 있어, 그려진 차례대로 이은 글이 같으면 자리는 따지지 않는다.
    if (before.drawn === after.drawn) return true;
    if ([...before.texts].some(([place, text]) => !after.texts.get(place)?.startsWith(text))) return false;
    if (before.texts.size === after.texts.size && [...before.texts].every(([place, text]) => text === after.texts.get(place))) return true;
    const other = kind === 'hwp' ? 'hwpx' : 'hwp';
    const twin = this.open({ data: this.bytesOf(doc, other).buffer, kind: other, password: '' });
    try {
      return letters(twin) === letters(again);
    } finally {
      twin.free();
    }
  }

  private look(doc: Doc): Look {
    const starts = parsed<number[]>(doc.getSectionStarts());
    const page = (section: number) => pageOf(doc, section, 0) ?? 0;
    const fields = new Map(fieldsOf(doc).reverse().map(({ name, value }) => [name, value]));
    const { author, lastSavedBy } = parsed<{ author: string; lastSavedBy: string }>(doc.getDocumentSummary());
    return {
      pages: doc.pageCount(),
      sections: list(starts.length).map(page),
      fields: [...fields].reverse().map(([name, value]) => ({ name, value })),
      author: author || lastSavedBy || '',
      memos: parsed<unknown[]>(doc.getMemoList()).length,
      images: parsed<unknown[]>(doc.getBinDataList()).length,
    };
  }

  private convert(doc: Doc, to: HwpKind) {
    const report = to === 'hwp' ? doc.exportHwpWithReport() : doc.exportHwpxWithReport();
    const { count } = parsed<{ count: number }>(report.contentLoss());
    report.free();
    const made = this.save(doc, to);
    const pages = this.pagesOf(made);
    return { files: [made], notes: [...(count ? [`옮기지 못한 모양 ${count}개`] : []), ...changed(doc.pageCount(), pages)] };
  }

  private pagesOf({ data, kind }: Made, password = this.password): number {
    const doc = this.open({ data: data.buffer, kind: kind as HwpKind, password });
    try {
      return doc.pageCount();
    } finally {
      doc.free();
    }
  }

  private async join(given: Given[], to: HwpKind, restart: boolean) {
    const packages: Package[] = [];
    let [pages, text, ends] = [0, 0, 0];
    for (const each of given) {
      const doc = this.open(each);
      try {
        pages += doc.pageCount();
        text += letters(doc).length;
        const made = await unpack(this.bytesOf(doc, 'hwpx'));
        if (made.sections.some((xml) => xml.includes('<hp:endNote ')) && made.sections.some((xml) => xml.includes('place="END_OF_DOCUMENT"'))) ends++;
        packages.push(made);
      } finally {
        doc.free();
      }
    }
    const whole = this.open({ data: (await pack(join(packages, { restart }))).buffer, kind: 'hwpx', password: '' });
    try {
      if (letters(whole).length !== text) throw new Refused('differs');
      const notes = changed(pages, whole.pageCount());
      if (given.some(({ password }) => password)) notes.push('합친 파일에는 암호를 걸지 않음');
      if (ends) notes.push('문서 끝에 두는 미주는 합친 파일의 맨 뒤에 모임');
      return { files: [this.save(whole, to)], notes };
    } finally {
      whole.free();
    }
  }

  private async split(doc: Doc, kind: HwpKind, ranges: [number, number][], restart: boolean) {
    const from = await unpack(this.bytesOf(doc, 'hwpx'));
    const places: (Place & { page: number })[] = [];
    for (const section of list(doc.getSectionCount())) {
      for (const paragraph of list(doc.getParagraphCount(section))) places.push({ section, paragraph, page: pageOf(doc, section, paragraph) ?? places.at(-1)?.page ?? 0 });
    }
    const end = { section: doc.getSectionCount(), paragraph: 0 };
    const files: Made[] = [];
    const notes: string[] = [];
    let moved = false;
    let text = 0;
    for (const [first, after] of ranges) {
      const start = places.find(({ page }) => page >= first);
      const stop = places.find(({ page }) => page >= after) ?? end;
      if (!start || start === stop || start.page >= after) {
        notes.push(`${first + 1}페이지는 앞에서 시작한 문단이나 표뿐이라 앞 파일에 들어감`);
        continue;
      }
      const page = restart ? 1 : parsed<{ pageNumber: number }>(doc.getPageInfo(start.page)).pageNumber;
      const part = this.open({ data: (await pack(cut(from, { from: start, to: stop, page }))).buffer, kind: 'hwpx', password: '' });
      try {
        text += letters(part).length;
        moved ||= part.pageCount() !== after - first;
        files.push({ ...this.save(part, kind), pages: [first + 1, after] });
      } finally {
        part.free();
      }
    }
    // 빠짐없이 이어 나눴으면 글도 빠짐없이 들어 있어야 한다.
    const whole = ranges.every(([first], i) => first === (ranges[i - 1]?.[1] ?? 0)) && ranges.at(-1)?.[1] === doc.pageCount();
    if (whole && text !== letters(doc).length) {
      // 나눈 자리에 따라 엔진이 글을 가려 놓을 때가 있다. 파일에 적힌 글이 모두 이어지면 빠진 것은 아니다.
      let written = '';
      for (const { data } of files) {
        const part = this.open({ data: data.buffer, kind, password: this.password });
        try {
          written += writtenIn(await unpack(this.bytesOf(part, 'hwpx')));
        } finally {
          part.free();
        }
      }
      if (written !== writtenIn(from)) throw new Refused('differs');
      notes.push('글은 모두 들어 있지만 N-Vkit 화면에서는 일부가 가려 보일 수 있음. 한글에서 확인해 주세요');
    }
    if (moved) notes.push('페이지를 넘어 이어지는 문단과 표는 시작한 페이지의 파일에 통째로 넣음');
    return { files, notes };
  }

  private replace(doc: Doc, kind: HwpKind, pairs: Pair[], exact: boolean) {
    let count = 0;
    const change = (find: string, replace: string) => {
      const made = [doc.replaceAll(find, replace, exact), doc.replaceAllInNotesHeaders(find, replace, exact)].map((json) => parsed<{ count: number }>(json).count);
      return made[0] + made[1];
    };
    // 앞에서 바꾼 글이 뒤의 찾을 말에 다시 걸리지 않게, 자리만 표시해 두었다가 한꺼번에 채운다. 긴 말부터 찾는다.
    // 찾을 말에 걸리지 않도록, 글자가 정해지지 않은 자리의 글자 하나로 표시한다.
    const mark = (i: number) => String.fromCodePoint(0x10fe00 + i);
    const order = list(pairs.length).sort((a, b) => pairs[b].find.length - pairs[a].find.length);
    if (pairs.length === 1) count = change(pairs[0].find, pairs[0].replace);
    else {
      const found = order.map((i) => change(pairs[i].find, mark(i)));
      count = found.reduce((sum, n) => sum + n, 0);
      // 표시한 자리를 모두 채우지 못했으면 표시가 문서에 남은 것이다.
      for (const [at, i] of order.entries()) if (found[at] && change(mark(i), pairs[i].replace) !== found[at]) throw new Refused('differs');
    }
    if (!count) return { files: [], notes: [], count };
    return { files: [this.save(doc, kind)], notes: [], count };
  }

  private fill(from: Given, rows: Values[]) {
    const notes = new Set<string>();
    const files = rows.map((values) => {
      const doc = this.open(from);
      try {
        for (const [name, value] of Object.entries(values)) {
          const count = fieldsOf(doc).filter((field) => field.name === name).length;
          if (!count) notes.add(`"${name}" 누름틀이 없음`);
          // 글을 넣으면 번호가 바뀔 수 있어 그때마다 다시 찾는다.
          for (let i = 0; i < count; i++) doc.setFieldValue(fieldsOf(doc).filter((field) => field.name === name)[i].fieldId, value.replace(/\r\n?/g, '\n'));
        }
        return this.save(doc, from.kind);
      } finally {
        doc.free();
      }
    });
    return { files, notes: [...notes] };
  }

  private lock(doc: Doc, kind: HwpKind, password: string) {
    const { title, subject, author, keywords, comments, lastSavedBy } = parsed<Record<string, string | null>>(doc.getDocumentSummary());
    const shown = [title, subject, author, keywords, comments, lastSavedBy].some((text) => text?.trim());
    return { files: [this.save(doc, kind, password)], notes: shown ? ['제목과 작성자 같은 문서 정보는 암호 없이도 보임. 감추려면 [정보 지우기]를 먼저 하세요'] : [] };
  }

  private async images(doc: Doc) {
    const { parts } = await unpack(this.bytesOf(doc, 'hwpx'));
    const kinds: Record<string, string> = { jpeg: 'jpg', tiff: 'tif' };
    const files: Made[] = [];
    let other = 0;
    for (const { href, data } of parts) {
      const extension = href.match(/^BinData\/.*\.([^.]+)$/)?.[1].toLowerCase() ?? '';
      const kind = kinds[extension] ?? extension;
      if (['jpg', 'png', 'gif', 'bmp', 'tif', 'wmf', 'emf', 'svg'].includes(kind)) files.push({ data: data as Uint8Array<ArrayBuffer>, kind });
      else if (href.startsWith('BinData/')) other++;
    }
    return { files, notes: other ? [`그림이 아닌 개체 ${other}개는 뺌`] : [] };
  }

  private clean(doc: Doc, kind: HwpKind, author: boolean, memos: boolean) {
    const notes: string[] = [];
    if (author) {
      const trace = parsed<{ comments: string }>(doc.getDocumentSummary()).comments.match(TRACE)?.[0] ?? '';
      doc.setDocumentSummary(JSON.stringify({ title: '', subject: '', author: '', date: '', keywords: '', comments: trace, lastSavedBy: '' }));
      if (trace) notes.push('회사 보안 프로그램이 남긴 추적 표시는 그대로 둠');
    }
    if (memos) {
      const found = parsed<{ id: number }[]>(doc.getMemoList());
      for (const { id } of found.reverse()) doc.removeMemo(id);
      if (found.length) notes.push(`메모 ${found.length}개를 지움`);
    }
    return { files: [this.save(doc, kind)], notes };
  }
}

/** 머리말과 꼬리말에 엔진이 붙이는 문단 번호 */
const REPEATED = 0xffffffff;

/** 파일에 적힌 글. 나눈 파일마다 다시 넣는 머리말과 꼬리말은 뺀다. */
const writtenIn = ({ sections }: Package): string =>
  sections
    .flatMap((xml) => xml.replace(/<hp:(header|footer)\s[\s\S]*?<\/hp:\1>/g, '').match(/<hp:t(?=[\s>])[^>]*>[\s\S]*?<\/hp:t>/g) ?? [])
    .join('')
    .replace(/<[^>]*>|\s/g, '');

interface Run {
  text: string;
  charStart?: number;
  secIdx?: number;
  paraIdx?: number;
  parentParaIdx?: number;
  controlIdx?: number;
  cellPath?: unknown;
}

/**
 * 문서에 적힌 글. 빈칸과 엔진이 매긴 번호, 페이지마다 되풀이하는 머리말은 뺀다.
 * 페이지를 넘는 표는 칸이 놓이는 차례가 달라지고 제목 줄도 되풀이하므로, 그려진 차례가 아니라 문단마다 모아 적는다.
 */
function textsOf(doc: Doc): { drawn: string; texts: Map<string, string> } {
  let drawn = '';
  const paragraphs = new Map<string, Map<string, Run>>();
  for (let page = 0; page < doc.pageCount(); page++) {
    for (const run of parsed<{ runs: Run[] }>(doc.getPageTextLayout(page)).runs) {
      if (run.charStart === undefined || run.paraIdx === REPEATED) continue;
      drawn += run.text;
      const place = JSON.stringify([run.secIdx, run.parentParaIdx, run.controlIdx, run.cellPath, run.paraIdx]);
      const own = paragraphs.get(place) ?? new Map<string, Run>();
      // 되풀이하는 것은 표의 제목 줄뿐이다. 각주는 서로 자리가 같게 나오므로 모두 센다.
      paragraphs.set(place, own.set(run.cellPath ? `${run.charStart} ${run.text}` : String(own.size), run));
    }
  }
  const texts = new Map<string, string>();
  for (const [place, runs] of paragraphs) {
    const text = [...runs.values()].sort((a, b) => a.charStart! - b.charStart!).map((run) => run.text).join('').replace(/\s/g, '');
    if (text) texts.set(place, text);
  }
  return { drawn: drawn.replace(/\s/g, ''), texts };
}

const letters = (doc: Doc): string => [...textsOf(doc).texts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, text]) => text).join('');

/** 문단이 놓인 페이지. 앞 문단에 묻혀 자리가 없는 빈 문단이면 undefined */
function pageOf(doc: Doc, section: number, paragraph: number): number | undefined {
  try {
    return parsed<{ page: number }>(doc.getPageOfPosition(section, paragraph)).page;
  } catch {
    return undefined;
  }
}

const changed = (before: number, after: number): string[] => (before === after ? [] : [`페이지 수가 ${before}에서 ${after}로 바뀜`]);
