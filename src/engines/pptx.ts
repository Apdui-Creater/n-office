import { PptxViewer, RECOMMENDED_ZIP_LIMITS, buildPresentation, parseZipLazyMedia } from '@aiden0z/pptx-renderer';
import type { Engine } from './types.ts';

export async function openPptx(data: ArrayBuffer): Promise<Engine> {
  const files = await parseZipLazyMedia(data, RECOMMENDED_ZIP_LIMITS);
  // 이 엔진은 붙일 자리가 있어야 만들어진다. 실제 쪽은 render 가 받은 자리에 그린다.
  const viewer = new PptxViewer(document.createElement('div'), { pdfjs: false });
  viewer.load(buildPresentation(files, { lazySlides: true }));
  const size = { width: viewer.slideWidth, height: viewer.slideHeight };

  return {
    pages: Array.from({ length: viewer.slideCount }, () => size),
    complete: true,
    limits: [{ text: '애니메이션과 화면 전환 효과는 표시하지 않습니다' }],
    async render(index, host, scale) {
      host.replaceChildren();
      const handle = viewer.renderSlideToContainer(index, host, scale);
      if (!handle) throw new Error(`슬라이드 ${index + 1}을 그리지 못함`);
      return () => {
        handle.dispose();
        host.replaceChildren();
      };
    },
    close: () => viewer.destroy(),
  };
}
