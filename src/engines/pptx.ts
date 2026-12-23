import { PptxViewer, RECOMMENDED_ZIP_LIMITS, buildPresentation, parseZipLazyMedia, type SlideData } from '@aiden0z/pptx-renderer';
import JSZip from 'jszip';
import type { Heading } from '../outline.ts';
import { DomText, createStage, stagedText } from './dom-text.ts';
import type { Engine } from './types.ts';

/** 슬라이드의 제목 칸에 든 글 */
function titleOf(xml: string): string {
  const slide = new DOMParser().parseFromString(xml, 'application/xml');
  const shape = [...slide.getElementsByTagName('p:sp')].find((sp) =>
    ['title', 'ctrTitle'].includes(sp.getElementsByTagName('p:ph')[0]?.getAttribute('type') ?? ''),
  );
  const words = [...(shape?.getElementsByTagName('a:t') ?? [])].map((t) => t.textContent);
  return words.join('').replace(/\s+/g, ' ').trim();
}

/** 노트 페이지에서 사용자가 쓴 글. 페이지 번호나 머리말 칸은 뺀다. */
function noteIn(xml: string): string {
  const notes = new DOMParser().parseFromString(xml, 'application/xml');
  const shape = [...notes.getElementsByTagName('p:sp')].find(
    (sp) => sp.getElementsByTagName('p:ph')[0]?.getAttribute('type') === 'body',
  );
  return [...(shape?.getElementsByTagName('a:p') ?? [])]
    .map((paragraph) =>
      [...paragraph.getElementsByTagName('*')]
        .map((part) => (part.tagName === 'a:t' ? part.textContent : part.tagName === 'a:br' ? '\n' : ''))
        .join(''),
    )
    .join('\n')
    .trim();
}

/** 이 엔진은 노트를 읽지 않으므로 파일에서 직접 찾는다. */
async function notesOf(file: Blob, slides: readonly SlideData[]): Promise<string[]> {
  const zip = await JSZip.loadAsync(file);
  return Promise.all(
    slides.map(async ({ rels }) => {
      const target = [...rels.values()].find(({ type }) => type.endsWith('/notesSlide'))?.target;
      const xml = await zip.file(`ppt/notesSlides/${target?.split('/').pop()}`)?.async('string');
      return xml ? noteIn(xml) : '';
    }),
  );
}

export async function openPptx(data: ArrayBuffer): Promise<Engine> {
  const file = new Blob([data]);
  const files = await parseZipLazyMedia(data, RECOMMENDED_ZIP_LIMITS);
  // 이 엔진은 붙일 자리가 있어야 만들어진다. 실제 페이지는 render 가 받은 자리에 그린다.
  const viewer = new PptxViewer(document.createElement('div'), { pdfjs: false });
  const presentation = buildPresentation(files, { lazySlides: true });
  // 그리고 나면 원본 XML 이 비워질 수 있어 제목은 먼저 읽는다.
  const titles: Heading[] = presentation.slides
    .map(({ sourceXml }, page) => ({ title: titleOf(sourceXml ?? ''), level: 0, page }))
    .filter(({ title }) => title);
  viewer.load(presentation);
  const stage = createStage();
  let staged: { dispose(): void } | null = null;
  const size = { width: viewer.slideWidth, height: viewer.slideHeight };

  return {
    pages: Array.from({ length: viewer.slideCount }, () => size),
    complete: true,
    hidden: new Set(presentation.slides.filter((slide) => slide.hidden).map(({ index }) => index)),
    limits: [{ text: '애니메이션과 화면 전환 효과는 표시하지 않습니다', screenOnly: true }],
    async render(index, host, scale) {
      host.replaceChildren();
      const handle = viewer.renderSlideToContainer(index, host, scale);
      if (!handle) throw new Error(`슬라이드 ${index + 1}을 그리지 못함`);
      return () => {
        handle.dispose();
        host.replaceChildren();
      };
    },
    async text(index) {
      return stagedText(() => {
        staged?.dispose();
        stage.replaceChildren();
        staged = viewer.renderSlideToContainer(index, stage, 1);
        return new DomText(stage);
      });
    },
    outline: async () => titles,
    notes: () => notesOf(file, presentation.slides),
    close() {
      staged?.dispose();
      stage.remove();
      viewer.destroy();
    },
  };
}
