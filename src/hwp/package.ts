import JSZip from 'jszip';

/** 풀어 놓은 HWPX. 글이 든 파일은 글로, 그림은 그대로 둔다. */
export interface Package {
  header: string;
  /** 구역. 적힌 차례대로 */
  sections: string[];
  /** 그림과 바탕 페이지처럼, 구역과 머리에서 이름으로 가리키는 파일 */
  parts: Part[];
  zip: JSZip;
}

interface Part {
  id: string;
  href: string;
  type: string;
  embedded: boolean;
  data: Uint8Array;
}

const HPF = 'Contents/content.hpf';
const RDF = 'META-INF/container.rdf';
/** 여는 표시 하나. 값 안에 든 > 에 속지 않는다. */
export const TAG = /<[^\s/>?!]+(?:[^>"']|"[^"]*"|'[^']*')*>/g;
export const attribute = (tag: string, name: string): string | undefined => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
export const bare = (tag: string) => tag.match(/^<(?:[^\s:>]+:)?([^\s/>]+)/)![1];

export async function unpack(data: ArrayBuffer | Uint8Array): Promise<Package> {
  const zip = await JSZip.loadAsync(data);
  const text = async (path: string) => {
    const file = zip.file(path);
    if (!file) throw new Error(`${path} 가 없는 HWPX`);
    return file.async('text');
  };
  const list = await text(HPF);
  const items = [...list.matchAll(/<opf:item\s[^>]*>/g)].map(([tag]) => ({ id: attribute(tag, 'id')!, href: attribute(tag, 'href')!, type: attribute(tag, 'media-type')!, embedded: attribute(tag, 'isEmbeded') === '1' }));
  const isSection = ({ href }: { href: string }) => /section\d+\.xml$/.test(href);
  const spine = [...list.matchAll(/<opf:itemref\s[^>]*>/g)].map(([tag]) => attribute(tag, 'idref'));
  const sections = items.filter(isSection).sort((a, b) => spine.indexOf(a.id) - spine.indexOf(b.id));
  const parts: Part[] = [];
  for (const item of items) {
    const file = zip.file(item.href);
    if (file && !isSection(item) && item.id !== 'header' && item.id !== 'settings' && /^(BinData|Contents)\//.test(item.href)) parts.push({ ...item, data: await file.async('uint8array') });
  }
  return { header: await text('Contents/header.xml'), sections: await Promise.all(sections.map(({ href }) => text(href))), parts, zip };
}

/** 첫 문서의 틀에 구역과 그림을 넣어 하나로 묶는다. */
export async function pack({ header, sections, parts, zip }: Package): Promise<Uint8Array<ArrayBuffer>> {
  const list = await zip.file(HPF)!.async('text');
  for (const path of Object.keys(zip.files)) if (/^(BinData|Preview)\/|^Contents\/(section|masterpage)/i.test(path)) zip.remove(path);
  const item = (id: string, href: string, type: string, extra = '') => `<opf:item id="${id}" href="${href}" media-type="${type}"${extra}/>`;
  const kept = [...list.matchAll(/<opf:item\s[^>]*>/g)].map(([tag]) => tag).filter((tag) => ['header', 'settings'].includes(attribute(tag, 'id')!));
  const manifest = [
    ...kept,
    ...sections.map((_, i) => item(`section${i}`, `Contents/section${i}.xml`, 'application/xml')),
    ...parts.map(({ id, href, type, embedded }) => item(id, href, type, embedded ? ' isEmbeded="1"' : '')),
  ];
  const spine = ['header', ...sections.map((_, i) => `section${i}`)].map((id) => `<opf:itemref idref="${id}" linear="yes"/>`);
  const filled = (text: string, name: string, body: string[]) => text.replace(new RegExp(`(<opf:${name}[^>]*>)[\\s\\S]*?(</opf:${name}>)`), (_, open, close) => open + body.join('') + close);
  zip.file(HPF, filled(filled(list, 'manifest', manifest), 'spine', spine));
  zip.file(RDF, rdf(sections.length));
  zip.file('Contents/header.xml', header.replace(/\ssecCnt="\d+"/, ` secCnt="${sections.length}"`));
  sections.forEach((xml, i) => zip.file(`Contents/section${i}.xml`, xml));
  for (const { href, data } of parts) zip.file(href, data);
  return new Uint8Array(await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE', mimeType: 'application/hwp+zip' }));
}

/** 어느 파일이 머리이고 구역인지 적은 목록 */
function rdf(sections: number): string {
  const kind = 'http://www.hancom.co.kr/hwpml/2016/meta/pkg#';
  const part = (href: string, type: string) =>
    `<rdf:Description rdf:about=""><ns0:hasPart xmlns:ns0="${kind}" rdf:resource="${href}"/></rdf:Description><rdf:Description rdf:about="${href}"><rdf:type rdf:resource="${kind}${type}"/></rdf:Description>`;
  const parts = [part('Contents/header.xml', 'HeaderFile'), ...Array.from({ length: sections }, (_, i) => part(`Contents/section${i}.xml`, 'SectionFile'))];
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">${parts.join('')}<rdf:Description rdf:about=""><rdf:type rdf:resource="${kind}Document"/></rdf:Description></rdf:RDF>`;
}

export const setAttribute = (tag: string, name: string, value: string): string => tag.replace(new RegExp(`(\\s${name}=")[^"]*"`), (_, head) => `${head}${value}"`);
