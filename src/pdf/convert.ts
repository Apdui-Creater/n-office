import { Content, pageList } from '../content.ts';
import { openDocument } from '../engines/index.ts';
import { DocumentError } from '../errors.ts';
import type { Heading } from '../outline.ts';
import { allPages, print } from '../print.ts';
import { detectFormat } from '../detect.ts';

export interface Converted {
  data: ArrayBuffer;
  pages: number;
  /** 책갈피로 넣을 목차 */
  headings: Heading[];
  /** 원본과 다를 수 있는 데 */
  notes: string[];
}

const READ_ONLY = 4;

/** 배포용으로 저장한 한글 문서는 만든 사람이 복사와 인쇄를 막아 둔 것이다. */
export function isReadOnlyHwp(data: Uint8Array): boolean {
  const mark = [...'HWP Document File\0'].map((c) => c.charCodeAt(0));
  for (let at = data.indexOf(mark[0]); at >= 0; at = data.indexOf(mark[0], at + 1)) {
    if (mark.every((c, i) => data[at + i] === c)) return (data[at + 36] & READ_ONLY) !== 0;
  }
  return false;
}

/** 한글, Word, PowerPoint 문서를 화면에 보이는 모양대로 PDF 로 바꾼다. */
export async function convert(data: ArrayBuffer, signal: AbortSignal, step: (text: string) => void): Promise<Converted> {
  if (detectFormat(new Uint8Array(data)) === 'hwp' && isReadOnlyHwp(new Uint8Array(data))) {
    throw new DocumentError('인쇄와 복사를 막아 둔 배포용 문서라 다루지 않음', '');
  }
  const engine = await openDocument(data, { signal, askPassword: () => Promise.reject(new DocumentError('암호가 걸린 문서라 열 수 없음', '')) });
  try {
    await allPages(engine, signal);
    if (!engine.pages.length) throw new DocumentError('페이지가 없는 문서', '');
    await engine.checked;
    signal.throwIfAborted();
    const content = new Content(engine);
    await content.read();
    const { headings } = await content.outline();
    const total = engine.pages.length;
    const made = await print(engine, signal, (page) => step(`PDF로 바꾸는 중… ${page + 1} / ${total}페이지`)).catch((error) => {
      if (signal.aborted) throw error;
      console.error(error);
      throw new DocumentError('PDF로 바꾸지 못함', '');
    });
    const notes = engine.limits.filter(({ screenOnly }) => !screenOnly).map(({ text, pages }) => (pages ? `${text}: ${pageList(pages)}` : text));
    return { data: made, pages: total, headings, notes };
  } finally {
    engine.close();
  }
}
