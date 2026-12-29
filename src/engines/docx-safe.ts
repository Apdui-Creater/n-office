import JSZip from 'jszip';
import { DocumentError } from '../errors.ts';
import type { OpenOptions } from './types.ts';

/** docx-preview 가 만드는 선택자. 문서의 글자에서 시작해, 그 안쪽만 가리킨다. */
const OWN = /^[a-z]*\.docx[^\s,~+:]*(?:::?(?:before|after))?(?:[\s>][^~+:&]*)?$/i;

/** 이 선택자가 문서 안의 것만 꾸미는가 */
export const isOwn = (selector: string): boolean => selector.split(',').every((each) => OWN.test(each.trim()));

/**
 * docx-preview 는 문서에 적힌 색과 글꼴 이름을 확인하지 않고 모양 글에 이어 붙인다. 거기에 다른 모양을 끼워 넣으면
 * N-Vkit 의 단추를 감추거나 옮길 수 있으므로, 문서 안을 꾸미는 것만 남긴다.
 */
export function keepOwnStyles(place: HTMLElement): void {
  for (const { sheet } of place.querySelectorAll('style')) {
    for (let i = (sheet?.cssRules.length ?? 0) - 1; i >= 0; i--) {
      const rule = sheet!.cssRules[i];
      if (rule instanceof CSSFontFaceRule) continue;
      const root = rule instanceof CSSStyleRule && rule.selectorText === ':root';
      if (!(rule instanceof CSSStyleRule) || !(root || isOwn(rule.selectorText))) {
        sheet!.deleteRule(i);
        continue;
      }
      while (rule.cssRules?.length) rule.deleteRule(0);
      // 뿌리에는 테마의 색과 글꼴 이름, 번호를 처음으로 돌리는 것만 적는다.
      if (root) for (const name of [...rule.style]) if (!name.startsWith('--docx-') && name !== 'counter-reset') rule.style.removeProperty(name);
      if (/fixed|sticky/.test(rule.style.position)) rule.style.removeProperty('position');
    }
  }
}

/** 눌러도 창이 다른 곳으로 가지 않게 한다. 주소는 마우스를 올리면 보인다. */
export function disarmLinks(place: HTMLElement): void {
  for (const link of place.querySelectorAll('a[href]')) {
    const to = link.getAttribute('href')!;
    if (/^(?:https?|mailto):/i.test(to)) link.setAttribute('title', to);
    link.removeAttribute('href');
  }
  for (const each of place.querySelectorAll<HTMLElement>('[style]')) if (/fixed|sticky/.test(each.style.position)) each.style.removeProperty('position');
}

/** 본문과 머리말, 각주를 더해 이보다 작으면 세어 보지 않는다. */
const SMALL = 5e6;
/** 풀어 보지 않고도 지나치게 큰 본문 */
const HUGE = 1e8;
/** 본문의 표시(`<w:p>` 등)가 이보다 많으면 여는 데 1분 넘게 걸릴 수 있다. 553페이지 문서가 20만 개다. */
const TAGS = 3e6;

/** 압축된 채로는 작아도 풀면 지나치게 큰 문서는 화면이 멈추므로 먼저 묻는다. 물을 수 없는 곳에서는 열지 않는다. */
export async function checkSize(data: ArrayBuffer, askLarge: OpenOptions['askLarge']): Promise<void> {
  // 머리말과 각주처럼 본문 밖에 적은 것도 함께 그린다. 자리와 이름은 문서가 정할 수 있어 xml 을 모두 본다.
  const parts = (await JSZip.loadAsync(data)).filter((path) => /\.(?:xml|rels)$/i.test(path));
  // 꾸러미의 차례에 적힌 크기. 다르게 적혀 있으면 푸는 쪽이 오류로 끝낸다.
  const size = parts.reduce((sum, part) => sum + ((part as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0), 0);
  if (size < SMALL) return;
  if (size < HUGE) {
    let tags = 0;
    for (const part of parts) for (const byte of await part.async('uint8array')) if (byte === 60) tags++;
    if (tags < TAGS) return;
  }
  if (!(await askLarge?.())) throw new DocumentError('본문이 지나치게 큰 문서입니다', '여는 동안 화면이 멈출 수 있어 열지 않았습니다.');
}
