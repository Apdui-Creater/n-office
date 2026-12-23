/** 화면에 그릴 때 쓴 수식 글자 하나. 자리는 페이지 왼쪽 위에서 잰다(px). */
export interface Letter {
  text: string;
  font: string;
  x: number;
  y: number;
}

const HANCOM = 'HancomEQN';
/** 문서 안에서 다른 요소를 가리키는 속성. SVG 엔진은 이 가운데 몇 개만 쓴다. */
const LINKS = ['clip-path', 'mask', 'filter', 'fill', 'stroke', 'marker-start', 'marker-end', 'href', 'xlink:href'];

/** 굵은 글자의 테두리에만 쓰는 불투명도. PDF 에서 이 값으로 테두리를 알아본다. */
export const EDGE = 0.998;

export const hasEquation = (svg: string): boolean => svg.includes(`"${HANCOM}"`);

/** 한 페이지의 SVG 를 붙인다. 화면에 그린 것과 다르게 나오는 데를 맞춘다. */
export function placeSvg(host: HTMLElement, svg: string, page: number, letters: readonly Letter[]): void {
  const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
  if (root.localName !== 'svg') throw new Error(`${page + 1}페이지를 그리지 못함`);
  // 페이지마다 같은 이름을 쓰므로, 그대로 모으면 앞 페이지의 오려 낼 자리를 가져다 쓴다.
  const named = root.querySelectorAll('[id]');
  if (named.length) {
    for (const element of named) element.id = `${page}-${element.id}`;
    for (const element of root.querySelectorAll('*')) {
      for (const link of LINKS) {
        const value = element.getAttribute(link);
        // fill="#fff" 같은 색은 두고, 다른 요소를 가리킬 때만 바꾼다.
        const target = link.endsWith('href') ? /^#/ : /(?<=^url\(["']?)#/;
        if (value && target.test(value)) element.setAttribute(link, value.replace(target, `#${page}-`));
      }
    }
  }
  // 각도를 적은 기울임은 속성으로 쓰면 무시된다.
  for (const text of root.querySelectorAll('[font-style^="oblique"]')) text.setAttribute('font-style', 'italic');
  splitBold(root);
  host.replaceChildren(document.importNode(root, true));
  if (letters.length) spell(host.querySelector('svg')!, letters);
}

/**
 * 굵은 글자는 글자 위에 테두리를 덧그린 것이라 PDF 에 같은 글자가 두 번씩 들어가고, "업종"이 "업업종종"이 되어 찾을 수 없다.
 * 글자를 먼저 이어서 놓고 테두리는 그 뒤에 따로 놓는다.
 */
function splitBold(root: Element): void {
  const bold = (element: Element | null) => element?.matches('text[stroke]:not([stroke="none"], [fill="none"], [stroke-opacity])') ?? false;
  for (const first of [...root.querySelectorAll('text[stroke]')].filter((text) => bold(text) && !bold(text.previousElementSibling))) {
    for (let text: Element | null = first; text && bold(text); text = text.nextElementSibling) {
      const letter = text.cloneNode(true) as Element;
      letter.removeAttribute('stroke');
      first.before(letter);
      text.setAttribute('fill', 'none');
      text.setAttribute('stroke-opacity', String(EDGE));
    }
  }
}

/** 수식은 한글에만 든 글꼴의 글자 번호로 적혀 있다. 화면에 그릴 때 쓴 글자로 바꾼다. */
function spell(root: SVGSVGElement, letters: readonly Letter[]): void {
  for (const text of root.querySelectorAll<SVGTextElement>(`text[font-family="${HANCOM}"]`)) {
    const matrix = text.getCTM()!;
    const { x, y } = new DOMPoint(Number(text.getAttribute('x')), Number(text.getAttribute('y'))).matrixTransform(matrix);
    const letter = letters.find((each) => Math.hypot(each.x - x, each.y - y) < 0.5);
    if (!letter) continue;
    text.textContent = letter.text;
    // 글꼴 이름과 기울임만 가져온다. 크기는 문서의 것이 더 정확하다.
    text.setAttribute('font-family', letter.font.replace(/^.*?px\s+/, ''));
    if (/\bitalic\b/.test(letter.font)) text.setAttribute('font-style', 'italic');
  }
}
