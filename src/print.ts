import { element } from './dom.ts';
import type { Engine } from './engines/types.ts';
import { printPage } from './platform.ts';

/** 화면이 멈춘 것처럼 보이지 않게 쉬어 가는 페이지 수 */
const REST = 10;

const rest = () => new Promise((done) => setTimeout(done));

/** 뒤쪽 페이지까지 모두 정해질 때까지 기다린다. */
export function allPages(engine: Engine, signal: AbortSignal): Promise<void> {
  if (engine.complete) return Promise.resolve();
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    engine.onProgress = (error) => (error ? reject(error as Error) : engine.complete && resolve());
  });
}

/**
 * 모든 페이지를 보이지 않는 자리에 늘어놓고 브라우저의 인쇄 기능으로 PDF 를 만든다.
 * 글과 선이 그대로 들어가, 확대해도 또렷하고 글을 찾을 수 있다.
 */
export async function print(engine: Engine, signal: AbortSignal, step: (page: number) => void): Promise<ArrayBuffer> {
  const sizes = new Map<string, string>();
  const rules = element('style');
  const sheets = element('div', { id: 'print', ariaHidden: 'true', inert: true }, rules);
  const done: (() => void)[] = [];
  document.body.append(sheets);
  try {
    for (const [page, { width, height }] of engine.pages.entries()) {
      if (page % REST === 0) {
        step(page);
        await rest();
      }
      signal.throwIfAborted();
      const size = `${width}px ${height}px`;
      if (!sizes.has(size)) {
        const name = `size-${sizes.size}`;
        sizes.set(size, name);
        rules.append(`@page ${name} { size: ${size}; margin: 0; } #print > .${name} { page: ${name}; width: ${width}px; height: ${height}px; }`);
      }
      const host = element('div', { className: `page ${sizes.get(size)}` });
      sheets.append(host);
      if (engine.paint) await engine.paint(page, host);
      else done.push(await engine.render(page, host, 1));
    }
    await ready(sheets);
    signal.throwIfAborted();
    return await printPage();
  } finally {
    for (const release of done) release();
    sheets.remove();
  }
}

/** 그림과 글꼴을 다 읽기 전에 찍으면 그 자리가 빈다. */
async function ready(root: HTMLElement): Promise<void> {
  await Promise.all([...root.querySelectorAll('img')].map((image) => image.decode().catch(() => undefined)));
  await Promise.all([...root.querySelectorAll<SVGImageElement & Pick<HTMLImageElement, 'decode'>>('image')].map((image) => image.decode().catch(() => undefined)));
  await document.fonts.ready;
  await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
}
