import { PDFDict, PDFDocument, PDFName, PDFNumber, PDFRef } from '@cantoo/pdf-lib';
import { EDGE } from '../engines/hwp-print.ts';
import { contentOf } from './finish.ts';

const N = PDFName.of;
/** 글자 번호가 모두 폭 없는 글자를 뜻하게 한다. 찾기와 복사에서 빠진다. */
const SILENT = `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CMapName /Silent def
/CMapType 2 def
1 begincodespacerange
<00> <FF>
endcodespacerange
1 beginbfrange
<00> <FF> [${'<200B> '.repeat(256)}]
endbfrange
endcmap
end
end`;

/** 굵은 글자에 덧그린 테두리가 글로 읽히지 않게 한다. 테두리를 그리는 데만 쓴 글꼴을 찾아 뜻을 지운다. */
export function silenceEdges(doc: PDFDocument): void {
  const edges = new Set<PDFRef>();
  const letters = new Set<PDFRef>();
  for (const page of doc.getPages()) {
    const resources = page.node.Resources();
    const states = resources?.lookupMaybe(N('ExtGState'), PDFDict);
    const fonts = resources?.lookupMaybe(N('Font'), PDFDict);
    if (!states || !fonts) continue;
    let edge = false;
    for (const [, name, operator] of contentOf(page).matchAll(/\/(\w+) (?:[\d.]+ )?(gs|Tf)\b/g)) {
      if (operator === 'gs') {
        const opacity = states.lookupMaybe(N(name), PDFDict)?.lookupMaybe(N('ca'), PDFNumber)?.asNumber();
        edge = opacity !== undefined && Math.abs(opacity - EDGE) < 1e-4;
      } else {
        const font = fonts.get(N(name));
        if (font instanceof PDFRef) (edge ? edges : letters).add(font);
      }
    }
  }
  const used = [...edges].filter((font) => !letters.has(font)).map((font) => doc.context.lookup(font, PDFDict)).filter((font) => font.get(N('Subtype')) === N('Type3'));
  if (!used.length) return;
  const silent = doc.context.register(doc.context.flateStream(SILENT));
  for (const font of used) font.set(N('ToUnicode'), silent);
}
