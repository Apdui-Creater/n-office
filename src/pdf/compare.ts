import type { PDFDocumentProxy } from 'pdfjs-dist';
import { button, element } from '../dom.ts';
import { drawSheet } from './thumbs.ts';

const WIDTH = 860;

/** 한 페이지를 처리 전과 처리 후로 번갈아 크게 보여 준다. `make` 는 그 페이지만 담은 새 PDF 를 만든다. */
export async function compare(title: string, doc: PDFDocumentProxy, index: number, turns: number, make: (signal: AbortSignal) => Promise<ArrayBuffer>): Promise<void> {
  const job = new AbortController();
  const stage = element('div', { className: 'compare-stage', tabIndex: 0 }, element('p', {}, '만드는 중…'));
  const pictures: (HTMLCanvasElement | undefined)[] = [];
  const show = (which: number) => {
    const picture = pictures[which];
    if (!picture) return;
    // 같은 자리를 견줄 수 있게 보던 곳을 지킨다.
    const { scrollTop, scrollLeft } = stage;
    stage.replaceChildren(picture);
    stage.scrollTo(scrollLeft, scrollTop);
    for (const [i, each] of choices.entries()) each.ariaPressed = String(i === which);
  };
  const choices = ['처리 전', '처리 후'].map((name, i) => button(name, () => show(i), { ariaPressed: 'false', disabled: true }));
  const close = () => {
    job.abort();
    dialog.remove();
  };
  const dialog = element(
    'dialog',
    { className: 'compare' },
    element('header', {}, element('h2', {}, title), element('div', { className: 'tool-pills', role: 'group', ariaLabel: '처리 전후' }, ...choices), button('닫기', close)),
    stage,
  );
  dialog.oncancel = close;
  document.body.append(dialog);
  dialog.showModal();
  try {
    pictures[0] = await drawSheet(doc, index, turns, WIDTH);
    const data = await make(job.signal);
    const { loadPdf } = await import('../engines/pdf.ts');
    const task = loadPdf(data);
    try {
      pictures[1] = await drawSheet(await task.promise, 0, 0, WIDTH);
    } finally {
      void task.destroy();
    }
    if (job.signal.aborted) return;
    for (const choice of choices) choice.disabled = false;
    show(1);
    choices[1].focus();
  } catch (error) {
    if (job.signal.aborted) return;
    console.error(error);
    stage.replaceChildren(element('p', { className: 'failed' }, `${(error as Error).message}.`));
  }
}
