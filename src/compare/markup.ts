import { detectFormat, isReadOnlyHwp } from '../detect.ts';
import { DocumentError } from '../errors.ts';

/** 마크업 버전을 만들 수 있는 형식인가. 발표 자료와 엑셀은 글이 흩어져 있어 Word 로 옮길 수 없다. */
export const canMarkUp = (name: string): boolean => /\.(?:hwpx?|docx|pdf)$/i.test(name);

/** 비교할 문서를 Word 로 맞춘다. 복사나 편집을 막아 둔 문서는 새 파일로 풀어 주지 않는다. */
export async function asWord(data: ArrayBuffer, password: string, signal: AbortSignal, step: (text: string) => void): Promise<ArrayBuffer> {
  const bytes = new Uint8Array(data);
  const format = detectFormat(bytes);
  if (format === 'docx') return data;
  const { hwpToWord, pdfToWord } = await import('../word/convert.ts');
  if (format === 'hwp' || format === 'hwpx') {
    if (format === 'hwp' && isReadOnlyHwp(bytes)) throw new DocumentError('인쇄와 복사를 막아 둔 배포용 문서라 다루지 않음', '');
    return (await hwpToWord(data, format === 'hwpx', 'docx', signal, password)).data;
  }
  if (format !== 'pdf') throw new DocumentError('마크업 버전을 만들 수 없는 형식', '');
  const { isRestricted, loadPdf } = await import('../engines/pdf.ts');
  const task = loadPdf(data, true);
  task.onPassword = (answer: (password: string) => void) => (password ? answer(password) : void task.destroy());
  try {
    const doc = await task.promise;
    if (await isRestricted(doc)) throw new DocumentError('편집이 제한된 PDF라 다루지 않음', '');
    const pages = Array.from({ length: doc.numPages }, (_, index) => ({ index, turns: 0 }));
    return (await pdfToWord(doc, pages, false, 'docx', signal, step)).data;
  } finally {
    void task.destroy();
  }
}
