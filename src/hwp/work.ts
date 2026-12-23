import type { HwpDocument } from '@rhwp/core';
import { isReadOnlyHwp } from '../detect.ts';
import { join } from './join.ts';
import { pack, unpack, type Package } from './package.ts';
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

/** 열지 못한 까닭. readonly 는 만든 사람이 복사와 인쇄를 막아 둔 배포용 문서다. */
export type Problem = 'locked' | 'wrong' | 'readonly' | 'broken';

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
    const again = this.open({ data: data.buffer, kind, password });
    try {
      if (letters(again) !== letters(doc)) throw new Error('저장한 파일의 글이 원본과 다름');
    } finally {
      again.free();
    }
    return { data, kind };
  }

  private look(doc: Doc): Look {
    const starts = parsed<number[]>(doc.getSectionStarts());
    const page = (section: number) => parsed<{ page: number }>(doc.getPageOfPosition(section, 0)).page;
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
      if (letters(whole).length !== text) throw new Error('합친 파일의 글이 원본과 다름');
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
    const places: (Place & { page: number })[] = list(doc.getSectionCount()).flatMap((section) =>
      list(doc.getParagraphCount(section)).map((paragraph) => ({ section, paragraph, page: parsed<{ page: number }>(doc.getPageOfPosition(section, paragraph)).page })),
    );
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
    if (whole && text !== letters(doc).length) throw new Error('나눈 파일의 글이 원본과 다름');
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
    const mark = (i: number) => `\u27e6N-Vkit ${i}\u27e7`;
    const order = list(pairs.length).sort((a, b) => pairs[b].find.length - pairs[a].find.length);
    if (pairs.length === 1) count = change(pairs[0].find, pairs[0].replace);
    else {
      for (const i of order) count += change(pairs[i].find, mark(i));
      for (const i of order) change(mark(i), pairs[i].replace);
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
          for (let i = 0; i < count; i++) doc.setFieldValue(fieldsOf(doc).filter((field) => field.name === name)[i].fieldId, value);
        }
        return this.save(doc, from.kind);
      } finally {
        doc.free();
      }
    });
    return { files, notes: [...notes] };
  }

  private lock(doc: Doc, kind: HwpKind, password: string) {
    return { files: [this.save(doc, kind, password)], notes: [] };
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

/** 문서에 적힌 글. 빈칸과 엔진이 매긴 번호, 페이지마다 되풀이하는 머리말은 뺀다. */
function letters(doc: Doc): string {
  let text = '';
  for (let page = 0; page < doc.pageCount(); page++) {
    const { runs } = parsed<{ runs: { text: string; charStart?: number; paraIdx?: number }[] }>(doc.getPageTextLayout(page));
    for (const run of runs) if (run.charStart !== undefined && run.paraIdx !== REPEATED) text += run.text;
  }
  return text.replace(/\s/g, '');
}

const changed = (before: number, after: number): string[] => (before === after ? [] : [`페이지 수가 ${before}에서 ${after}로 바뀜`]);
