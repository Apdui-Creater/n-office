import JSZip from 'jszip';
import { DocumentError, damaged } from '../errors.ts';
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

interface Measured {
  /** 지나치게 큰가. 그렇다면 세다가 멈춘 것이라 `broken` 은 다 모은 것이 아니다. */
  huge: boolean;
  /** 압축을 풀지 못한 부품 */
  broken: string[];
}

/**
 * 지나치게 큰 문서인지, 풀리지 않는 부품이 있는지 잰다. 꾸러미에 적힌 크기는 없거나 거짓일 수 있어, 조금씩 풀며 직접 세고 한도를 넘으면 바로 멈춘다.
 * 머리말과 각주처럼 본문 밖에 적은 것도 함께 그린다. 이름과 확장자는 문서가 정할 수 있어, 그림이 아니라 글로 시작하는 것을 모두 센다.
 */
export async function measure(zip: JSZip): Promise<Measured> {
  const broken: string[] = [];
  let size = 0;
  let tags = 0;
  for (const part of zip.filter((_, file) => !file.dir)) {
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
        // 여기서 끝내지 않고 나머지도 센다. 문서를 열 수 있는지는 어떤 부품인지에 달렸다.
        .on('error', () => {
          broken.push(part.name);
          done();
        })
        .on('end', () => done())
        .resume();
    });
    if (size >= HUGE || tags >= TAGS) return { huge: true, broken };
  }
  return { huge: false, broken };
}

/** 문서를 그리려면 읽어야 하는 것의 관계 종류(주소의 마지막 마디). docx-preview 가 읽는 것과 같다. 그림은 없어도 글은 볼 수 있어 뺀다. */
const READ = new Set([
  ...['officeDocument', 'styles', 'numbering', 'theme', 'fontTable', 'settings', 'header', 'footer'],
  ...['footnotes', 'endnotes', 'comments', 'commentsExtended', 'core-properties', 'extended-properties', 'custom-properties'],
]);

/**
 * 문서를 그리려면 꼭 읽어야 하는 부품들. 부품의 이름은 문서가 마음대로 정하므로 이름으로 가리지 않고, 첫 관계에서 시작해 관계를 따라간다.
 * 관계를 적은 것이 깨졌으면 그것까지만 돌려준다.
 */
export async function neededParts(zip: JSZip): Promise<Set<string>> {
  const needed = new Set(['[Content_Types].xml']);
  const follow = async (part: string): Promise<void> => {
    const cut = part.lastIndexOf('/') + 1;
    const rels = `${part.slice(0, cut)}_rels/${part.slice(cut)}.rels`;
    needed.add(rels);
    const xml = await zip.file(rels)?.async('string').catch(() => '');
    // `<` 도 빼야 닫히지 않은 표시가 되풀이될 때 느려지지 않는다.
    for (const [tag] of (xml ?? '').matchAll(/<(?:\w+:)?Relationship\s[^<>]*>/g)) {
      const valueOf = (name: string) => new RegExp(`\\s${name}\\s*=\\s*(["'])(.*?)\\1`).exec(tag)?.[2] ?? '';
      if (valueOf('TargetMode') === 'External' || !READ.has(valueOf('Type').split('/').pop()!)) continue;
      const target = valueOf('Target');
      const path = target.startsWith('/') ? target.slice(1) : posix(part.slice(0, cut) + target);
      if (needed.has(path)) continue;
      needed.add(path);
      await follow(path);
    }
  };
  await follow('');
  return needed;
}

/** `word/../a.xml` 을 `a.xml` 로 */
const posix = (path: string): string => path.split('/').reduce<string[]>((made, each) => (each === '..' ? made.slice(0, -1) : each === '.' ? made : [...made, each]), []).join('/');

/**
 * 그리기 전에 문서를 살핀다. 꼭 필요한 부품이 풀리지 않으면 손상된 문서이고, 쓰이지 않는 부품만 그렇다면 보여 준다(그것이 XML 이면 [수정]은 guard.ts 가 막는다).
 * 압축된 채로는 작아도 풀면 지나치게 큰 문서는 화면이 멈추므로 먼저 묻는다. 물을 수 없는 곳에서는 열지 않는다.
 */
export async function checkDocx(data: ArrayBuffer | Uint8Array, askLarge?: OpenOptions['askLarge']): Promise<void> {
  const zip = await JSZip.loadAsync(data);
  const { huge, broken } = await measure(zip);
  // 지나치게 큰 것은 관계를 읽는 것부터 멈출 수 있어 먼저 묻는다.
  if (huge && !(await askLarge?.())) throw new DocumentError('본문이 지나치게 큰 문서입니다', '여는 동안 화면이 멈출 수 있어 열지 않았습니다.');
  if (!broken.length) return;
  const needed = await neededParts(zip);
  const lost = broken.filter((name) => needed.has(name));
  console.warn('압축을 풀지 못한 부품', broken, '그 가운데 꼭 필요한 것', lost);
  if (lost.length) throw damaged();
}
