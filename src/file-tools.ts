import type { Format } from './detect.ts';
import type { DeckTool } from './deck/bench.ts';
import type { HwpTool } from './hwp/bench.ts';
import type { Tool } from './images/edit.ts';
import type { PdfTool } from './pdf/organizer.ts';

/** 연 파일에 쓸 도구 한 묶음. 고르면 그 파일을 담은 채 도구가 열린다. */
export type Group = { title: string } & ({ bench: 'pdf'; tools: PdfTool[]; names?: Partial<Record<PdfTool, { name: string; what: string }>> } | { bench: 'hwp'; tools: HwpTool[] } | { bench: 'deck'; tools: DeckTool[] } | { bench: 'photo'; tools: Tool[] } | { bench: 'compare' });

const COMPARE: Group = { title: '비교', bench: 'compare' };

/** 문서를 PDF 로 바꿔서 하는 도구. 새 파일은 PDF, 그림, Word 가운데 하나가 된다. */
const asPdf = (tools: PdfTool[]): Group => ({
  title: '다른 형식으로 바꾸기',
  bench: 'pdf',
  tools,
  // 원본 형식을 지키는 도구와 헷갈리지 않게 적는다.
  names: {
    merge: { name: 'PDF로 합치기', what: '다른 문서와 함께 PDF 하나로 만듭니다' },
    number: { name: '번호 매긴 PDF', what: 'PDF로 바꾸고 페이지마다 번호를 적습니다' },
    mark: { name: '워터마크 PDF', what: 'PDF로 바꾸고 모든 페이지에 글이나 그림을 넣습니다' },
    secret: { name: '암호 건 PDF', what: 'PDF로 바꾸고 여는 암호를 겁니다' },
  },
});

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
      // PDF 와 Word 로 바꾸기는 한글 도구 묶음에 함께 나온다.
      return [{ title: '한글 도구', bench: 'hwp', tools: ['replace', 'fill', 'join', 'split', 'convert', 'lock', 'images', 'clean'] }, asPdf(['image', 'merge', 'number', 'mark', 'secret']), COMPARE];
    case 'pptx':
      // PDF 와 그림으로 바꾸기는 한쇼·PPT 도구 묶음에 함께 나온다.
      return [{ title: '한쇼·PPT 도구', bench: 'deck', tools: ['arrange', 'merge', 'split'] }, asPdf(['merge', 'number', 'mark', 'secret']), COMPARE];
    default:
      return [asPdf(['document', 'image', 'merge', 'number', 'mark', 'secret']), COMPARE];
  }
}
