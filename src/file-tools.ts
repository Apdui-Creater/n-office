import type { Format } from './detect.ts';
import type { HwpTool } from './hwp/bench.ts';
import type { Tool } from './images/edit.ts';
import type { PdfTool } from './pdf/organizer.ts';

/** 연 파일에 쓸 도구 한 묶음. 고르면 그 파일을 담은 채 도구가 열린다. */
export type Group = { title: string } & ({ bench: 'pdf'; tools: PdfTool[] } | { bench: 'hwp'; tools: HwpTool[] } | { bench: 'photo'; tools: Tool[] } | { bench: 'compare' });

const COMPARE: Group = { title: '비교', bench: 'compare' };

/** 문서를 PDF 로 바꿔서 하는 도구. 새 파일은 PDF, 그림, Word 가운데 하나가 된다. */
const asPdf = (...more: PdfTool[]): Group => ({ title: '다른 형식으로 바꾸기', bench: 'pdf', tools: ['document', ...more, 'image', 'merge', 'number', 'mark', 'secret'] });

export function toolsFor(kind: Format | 'photo'): Group[] {
  switch (kind) {
    case 'photo':
      return [
        { title: '사진 도구', bench: 'photo', tools: ['resize', 'compress', 'convert', 'crop', 'turn', 'mark', 'tone', 'hide', 'pad', 'cut', 'grow', 'join', 'steps'] },
        { title: '다른 형식으로 바꾸기', bench: 'pdf', tools: ['album'] },
      ];
    case 'pdf':
      return [{ title: 'PDF 도구', bench: 'pdf', tools: ['arrange', 'merge', 'split', 'word', 'image', 'scan', 'compress', 'write', 'form', 'hide', 'number', 'mark', 'trim', 'secret', 'steps'] }, COMPARE];
    case 'hwp':
    case 'hwpx':
      return [{ title: '한글 도구', bench: 'hwp', tools: ['replace', 'fill', 'join', 'split', 'convert', 'lock', 'images', 'clean'] }, asPdf('word'), COMPARE];
    default:
      return [asPdf(), COMPARE];
  }
}
