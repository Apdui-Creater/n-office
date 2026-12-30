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

/** 조금씩 푸는 길. JSZip 설명서에는 있고 형 정의에는 빠져 있다. */
interface Streamed {
  internalStream(type: 'uint8array'): Stream;
}
interface Stream {
  on(event: 'data', act: (bytes: Uint8Array) => void): Stream;
  on(event: 'error', act: (error: Error) => void): Stream;
  on(event: 'end', act: () => void): Stream;
  resume(): Stream;
  pause(): Stream;
}

/** 빈칸이나 `<`. XML 은 이것으로 시작한다. */
const OPENS = [9, 10, 13, 32, 60];

/** 첫 두 바이트가 UTF-8 이나 UTF-16 으로 적은 XML 의 것인가. JPEG(FF D8)나 글꼴(00 01)과 가리려면 둘을 보아야 한다. */
export function isXml([one, two]: ArrayLike<number> & Iterable<number>): boolean {
  return OPENS.includes(one) || (one === 0xef && two === 0xbb) || (one === 0xff && two === 0xfe) || (one === 0xfe && two === 0xff) || (one === 0 && OPENS.includes(two));
}

/** 다 풀면 지나치게 큰 글 */
const HUGE = 1e8;
/** 표시(`<w:p>` 등)가 이보다 많으면 여는 데 1분 넘게 걸릴 수 있다. 553페이지 문서가 20만 개다. */
const TAGS = 3e6;

/**
 * 지나치게 큰 문서인가. 꾸러미에 적힌 크기는 없거나 거짓일 수 있어, 조금씩 풀며 직접 세고 한도를 넘으면 바로 멈춘다.
 * 머리말과 각주처럼 본문 밖에 적은 것도 함께 그린다. 이름과 확장자는 문서가 정할 수 있어, 그림이 아니라 글로 시작하는 것을 모두 센다.
 */
export async function isHuge(data: ArrayBuffer | Uint8Array): Promise<boolean> {
  let size = 0;
  let tags = 0;
  for (const part of (await JSZip.loadAsync(data)).filter((_, file) => !file.dir)) {
    await new Promise<void>((done) => {
      const head: number[] = [];
      let over = false;
      const stream = (part as unknown as Streamed).internalStream('uint8array');
      const stop = () => {
        over = true;
        stream.pause();
        done();
      };
      stream
        .on('data', (bytes) => {
          if (over || !bytes.length) return;
          if (head.length < 2) {
            head.push(...bytes.subarray(0, 2 - head.length));
            if (head.length === 2 && !isXml(head)) return stop();
          }
          size += bytes.length;
          for (const byte of bytes) if (byte === 60) tags++;
          if (size >= HUGE || tags >= TAGS) stop();
        })
        // 쓰이지 않는 부품만 깨졌을 수 있다. 꼭 필요한 것이면 뒤에 그리면서 알린다.
        .on('error', () => done())
        .on('end', () => done())
        .resume();
    });
    if (size >= HUGE || tags >= TAGS) return true;
  }
  return false;
}

/** 압축된 채로는 작아도 풀면 지나치게 큰 문서는 화면이 멈추므로 먼저 묻는다. 물을 수 없는 곳에서는 열지 않는다. */
export async function checkSize(data: ArrayBuffer, askLarge: OpenOptions['askLarge']): Promise<void> {
  if (!(await isHuge(data)) || (await askLarge?.())) return;
  throw new DocumentError('본문이 지나치게 큰 문서입니다', '여는 동안 화면이 멈출 수 있어 열지 않았습니다.');
}
