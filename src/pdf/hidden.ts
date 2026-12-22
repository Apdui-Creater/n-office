import {
  beginText, concatTransformationMatrix, endText, popGraphicsState, pushGraphicsState, setCharacterSqueeze, setFontAndSize, setTextMatrix, setTextRenderingMode, showText, TextRenderingMode,
  type PDFPage,
} from '@cantoo/pdf-lib';
import type { Layer } from '../ocr/scan.ts';
import { view } from './finish.ts';
import type { Letters } from './letters.ts';

/** 읽어 낸 글을 그림 위에 보이지 않게 얹는다. 찾고, 끌어서 복사할 수 있게 된다. */
export function drawHidden(page: PDFPage, { readings, tilt, width, height }: Layer, { font, known }: Letters): void {
  const lines = readings.flatMap(({ text, ...line }) => {
    // 글꼴에 없는 글자는 띄어 둔다.
    const shown = [...text].map((letter) => (known.has(letter.codePointAt(0)!) ? letter : ' ')).join('');
    return shown.trim() ? [{ ...line, text: shown }] : [];
  });
  if (!lines.length) return;
  const { matrix, ...room } = view(page);
  const name = page.node.newFontDictionary('Read', font.ref);
  const [cos, sin] = [Math.cos(tilt), Math.sin(tilt)];
  page.pushOperators(
    pushGraphicsState(),
    concatTransformationMatrix(...matrix),
    concatTransformationMatrix(room.width / width, 0, 0, room.height / height, 0, 0),
    beginText(),
    setTextRenderingMode(TextRenderingMode.Invisible),
    ...lines.flatMap(({ text, x, y, w, size }) => {
      const [across, down] = [x - width / 2, y - height / 2];
      return [
        setFontAndSize(name, size),
        setCharacterSqueeze((w / font.widthOfTextAtSize(text, size)) * 100),
        setTextMatrix(cos, -sin, sin, cos, width / 2 + across * cos - down * sin, height / 2 - (across * sin + down * cos)),
        showText(font.encodeText(text)),
      ];
    }),
    endText(),
    popGraphicsState(),
  );
}
