import { DocumentError } from '../errors.ts';
import type { PDFDocument, PDFFont } from '@cantoo/pdf-lib';

/** 새 PDF 에 글을 적을 때 쓰는 글꼴. 쓴 글자만 파일에 들어간다. */
export interface Letters {
  font: PDFFont;
  /** 이 글꼴에 있는 글자 */
  known: Set<number>;
  /** 이 글꼴에 없는 글자가 있으면 던진다. 빈 네모로 찍힌 문서를 만들지 않는다. */
  check(text: string): void;
}

/** 여러 번 불러도 글꼴은 하나만 넣는다. */
export function lettersFor(doc: PDFDocument, load: () => Promise<Uint8Array>): () => Promise<Letters> {
  let made: Promise<Letters> | undefined;
  const make = async (): Promise<Letters> => {
    // 글을 적지 않는 도구까지 무거워지지 않게 그때 읽는다.
    const fontkit = await import('@cantoo/fontkit');
    doc.registerFontkit(fontkit as unknown as Parameters<PDFDocument['registerFontkit']>[0]);
    const font = await doc.embedFont(await load(), { subset: true });
    const known = new Set(font.getCharacterSet());
    return {
      font,
      known,
      check(text) {
        const missing = [...new Set(text)].filter((letter) => !/\s/.test(letter) && !known.has(letter.codePointAt(0)!));
        if (missing.length) throw new DocumentError(`PDF에 적을 수 없는 글자가 있음: ${missing.slice(0, 5).join(' ')}`, '');
      },
    };
  };
  return () => (made ??= make());
}
