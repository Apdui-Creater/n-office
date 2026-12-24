import { Content, pageList } from '../content.ts';
import { openDocument } from '../engines/index.ts';
import { DocumentError } from '../errors.ts';
import type { OpenOptions } from '../engines/types.ts';
import type { Heading } from '../outline.ts';
import { allPages, print } from '../print.ts';
import { detectFormat, isReadOnlyHwp } from '../detect.ts';

export interface Converted {
  data: ArrayBuffer;
  pages: number;
  /** 책갈피로 넣을 목차 */
  headings: Heading[];
  /** 원본과 다를 수 있는 데 */
  notes: string[];
}

const refuse = () => Promise.reject(new DocumentError('암호가 걸린 문서라 열 수 없음', ''));

/** 한글, Word, PowerPoint 문서를 화면에 보이는 모양대로 PDF 로 바꾼다. changes 면 Word 의 변경 내용 추적도 표시한 채로 찍는다. */
export async function convert(data: ArrayBuffer, signal: AbortSignal, step: (text: string) => void, { changes = false, askPassword = refuse }: { changes?: boolean; askPassword?: OpenOptions['askPassword'] } = {}): Promise<Converted> {
  if (detectFormat(new Uint8Array(data)) === 'hwp' && isReadOnlyHwp(new Uint8Array(data))) {
    throw new DocumentError('인쇄와 복사를 막아 둔 배포용 문서라 다루지 않음', '');
  }
  const engine = await openDocument(data, { signal, changes, askPassword });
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
