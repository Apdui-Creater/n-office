import type JSZip from 'jszip';
import Zip from 'jszip';
import { MAX_COLUMNS, MAX_ROWS, relations } from './book.ts';
import type { Value } from './value.ts';
import type { Box, Grid } from './pages.ts';

const EMU = 9525;
const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

/** 시트 위에 얹은 그림, 도형, 차트 하나 */
export interface Drawing {
  /** 시트 안에서의 자리(px) */
  box: Box;
  /** 슬라이드에 그대로 넣을 수 있게 바꾼 마디 */
  node: Element;
  /** 시트의 그림 파일. 그림과 차트의 관계는 이 파일에 적혀 있다. */
  from: string;
}

const childOf = (node: Element | undefined, name: string): Element | undefined => [...(node?.children ?? [])].find((each) => each.localName === name);
const numberIn = (node: Element | undefined, name: string): number => Number(childOf(node, name)?.textContent ?? 0);

/** 시트에 얹은 것과 슬라이드에 놓은 것은 바깥 이름만 다르다. */
function renamed(node: Element, page: XMLDocument): Element {
  const own = node.namespaceURI?.includes('spreadsheetDrawing');
  const made = own ? page.createElementNS(P, `p:${node.localName}`) : (page.importNode(node, false) as Element);
  if (own) for (const { namespaceURI, name, value } of node.attributes) if (!name.startsWith('xmlns')) made.setAttributeNS(namespaceURI, name, value);
  for (const child of node.childNodes) made.append(child instanceof Element ? renamed(child, page) : page.importNode(child, true));
  return made;
}

/** 크기는 시트의 줄과 칸을 따르므로, 도형 안에 적힌 예전 자리를 지금 자리로 바꾼다. */
export function moveTo(node: Element, { x, y, w, h }: Box): void {
  const holder = node.localName === 'graphicFrame' ? node : (childOf(node, 'spPr') ?? childOf(node, 'grpSpPr'));
  if (!holder) return;
  const page = node.ownerDocument;
  let frame = childOf(holder, 'xfrm');
  if (!frame) {
    frame = node.localName === 'graphicFrame' ? page.createElementNS(P, 'p:xfrm') : page.createElementNS(A, 'a:xfrm');
    if (node.localName === 'graphicFrame') holder.insertBefore(frame, holder.children[1] ?? null);
    else holder.prepend(frame);
  }
  // 옆으로 돌린 도형의 자리는 돌리기 전의 네모로 적는다.
  const turned = Math.abs((Number(frame.getAttribute('rot') ?? 0) / 60_000) % 180);
  const [wide, tall] = turned >= 45 && turned < 135 ? [h, w] : [w, h];
  const set = (name: string, values: Record<string, number>) => {
    let part = childOf(frame, name);
    if (!part) frame.insertBefore((part = page.createElementNS(A, `a:${name}`)), name === 'off' ? frame.firstChild : (childOf(frame, 'off')?.nextSibling ?? null));
    for (const [key, value] of Object.entries(values)) part.setAttribute(key, String(Math.round(value * EMU)));
  };
  set('off', { x: x + (w - wide) / 2, y: y + (h - tall) / 2 });
  set('ext', { cx: wide, cy: tall });
}

function boxOf(anchor: Element, { x, y }: Grid): Box {
  const at = (node: Element | undefined): [number, number] => {
    const line = (list: number[], index: number, offset: number) => {
      const start = list[Math.min(index, list.length - 1)];
      const next = list[Math.min(index + 1, list.length - 1)];
      return start + Math.min(offset / EMU, next - start); // 줄어든 칸을 넘지 않는다
    };
    return [line(x, numberIn(node, 'col'), numberIn(node, 'colOff')), line(y, numberIn(node, 'row'), numberIn(node, 'rowOff'))];
  };
  const size = childOf(anchor, 'ext');
  const [w, h] = [Number(size?.getAttribute('cx') ?? 0) / EMU, Number(size?.getAttribute('cy') ?? 0) / EMU];
  const point = childOf(anchor, 'pos');
  if (point) return { x: Number(point.getAttribute('x')) / EMU, y: Number(point.getAttribute('y')) / EMU, w, h };
  const [left, top] = at(childOf(anchor, 'from'));
  if (!childOf(anchor, 'to')) return { x: left, y: top, w, h };
  const [right, bottom] = at(childOf(anchor, 'to'));
  return { x: left, y: top, w: Math.max(0, right - left), h: Math.max(0, bottom - top) };
}

/** 그림 파일이 닿는 마지막 줄과 칸. 격자를 그만큼 마련해야 한다. */
export async function drawingOf(zip: JSZip, path: string): Promise<{ root: XMLDocument; rows: number; columns: number }> {
  const root = new DOMParser().parseFromString(await zip.file(path)!.async('string'), 'application/xml');
  const most = (name: string) => Math.max(0, ...[...root.getElementsByTagNameNS('*', name)].map((node) => Number(node.textContent) + 1));
  // 크기만 적은 것은 어느 칸에서 끝나는지 모르므로, 좁은 칸을 어림해 넉넉히 마련한다.
  const reach = (name: string) => Math.max(0, ...[...root.documentElement.children].map((anchor) => Number(childOf(anchor, 'ext')?.getAttribute(name) ?? 0) / EMU));
  return { root, rows: Math.min(MAX_ROWS, most('row') + Math.ceil(reach('cy') / 8)), columns: Math.min(MAX_COLUMNS, most('col') + Math.ceil(reach('cx') / 20)) };
}

const SHAPES = ['sp', 'pic', 'graphicFrame', 'grpSp', 'cxnSp'];

/** 보이는 것만 준다. 이 프로그램이 그리지 못하는 새 종류의 차트가 있으면 skipped 를 부른다. */
export function drawingsIn(root: XMLDocument, from: string, grid: Grid, skipped: () => void): Drawing[] {
  const page = document.implementation.createDocument(P, 'p:sld');
  const found: Drawing[] = [];
  for (const anchor of root.documentElement.children) {
    let shape = [...anchor.children].find(({ localName }) => SHAPES.includes(localName));
    const choice = childOf(childOf(anchor, 'AlternateContent'), 'Choice') ?? childOf(anchor, 'AlternateContent');
    if (!shape && choice) {
      // 폭포, 트리맵 같은 새 차트. 옛 프로그램에 보이라고 넣은 영어 안내문은 그리지 않는다.
      if (choice.getAttribute('Requires')?.startsWith('cx')) {
        skipped();
        continue;
      }
      shape = [...choice.children].find(({ localName }) => SHAPES.includes(localName));
    }
    if (!shape || shape.querySelector('*|cNvPr')?.getAttribute('hidden') === '1') continue;
    const box = boxOf(anchor, grid);
    const line = shape.localName === 'cxnSp' || shape.localName === 'sp';
    if (line ? box.w || box.h : box.w && box.h) found.push({ box, node: renamed(shape, page), from });
  }
  return found;
}

/** 차트가 가리키는 범위의 값 */
export type ValuesOf = (address: string) => { value: Value | undefined; format: string }[] | undefined;

const C = 'http://schemas.openxmlformats.org/drawingml/2006/chart';

/** 엑셀은 차트에 값을 함께 적어 두지만, 다른 프로그램이 만든 파일에는 범위만 있기도 하다. 그런 것은 시트에서 찾아 채운다. */
function chartFor(text: string, valuesOf: ValuesOf): string {
  const page = new DOMParser().parseFromString(text, 'application/xml');
  const root = page.documentElement;
  const make = (name: string, attributes: Record<string, string> = {}, ...inside: (Node | string)[]) => {
    const node = page.createElementNS(C, `c:${name}`);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    node.append(...inside);
    return node;
  };
  for (const kind of ['num', 'str']) {
    for (const reference of root.getElementsByTagNameNS(C, `${kind}Ref`)) {
      const cache = childOf(reference, `${kind}Cache`);
      if (childOf(cache, 'pt')) continue;
      const values = valuesOf(childOf(reference, 'f')?.textContent ?? '');
      if (!values) continue;
      cache?.remove();
      const points = values.flatMap(({ value }, i) => (value === undefined ? [] : [make('pt', { idx: String(i) }, make('v', {}, String(value)))]));
      reference.append(make(`${kind}Cache`, {}, ...(kind === 'num' ? [make('formatCode', {}, values[0]?.format ?? 'General')] : []), make('ptCount', { val: String(values.length) }), ...points));
    }
  }
  // 적지 않으면 엑셀은 한 계열을 한 색으로 그린다. PPTX 엔진은 막대마다 색을 달리한다.
  for (const plot of root.querySelectorAll('*|barChart, *|bar3DChart, *|lineChart, *|areaChart, *|scatterChart, *|radarChart, *|bubbleChart')) {
    if (!childOf(plot, 'varyColors')) plot.insertBefore(make('varyColors', { val: '0' }), childOf(plot, 'ser') ?? null);
  }
  // 바탕을 정하지 않은 차트는 엑셀에서 테두리가 옅은 흰 네모로 보인다.
  if (!childOf(root, 'spPr')) {
    const filled = (value: string) => {
      const fill = page.createElementNS(A, 'a:solidFill');
      const color = page.createElementNS(A, 'a:srgbClr');
      color.setAttribute('val', value);
      fill.append(color);
      return fill;
    };
    const line = page.createElementNS(A, 'a:ln');
    line.setAttribute('w', String(EMU));
    line.append(filled('D9D9D9'));
    root.insertBefore(make('spPr', {}, filled('FFFFFF'), line), childOf(root, 'chart')?.nextSibling ?? null);
  }
  return new XMLSerializer().serializeToString(page);
}

const slidePath = (index: number) => `ppt/slides/slide${index + 1}.xml`;
const xml = (text: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${text}`;
const links = (...list: [id: string, type: string, target: string][]) =>
  xml(`<Relationships xmlns="${REL}">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${R}/${type}" Target="${target}"/>`).join('')}</Relationships>`);
const TREE = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>';
const SPACES = `xmlns:p="${P}" xmlns:a="${A}" xmlns:r="${R}"`;

/**
 * 얹은 것만 담은 발표 문서를 만든다. 차트와 도형을 그리는 일은 PPTX 엔진이 이미 잘하므로 그대로 맡긴다.
 * 한 장에 담긴 것은 모두 같은 시트에서 와야 한다.
 */
export async function toSlides(zip: JSZip, pages: { from: string; nodes: Element[] }[], size: { width: number; height: number }, valuesOf: ValuesOf): Promise<ArrayBuffer> {
  const made = new Zip();
  const slides = pages.map((_, i) => slidePath(i));
  const copies: Promise<unknown>[] = [];
  for (const [path, file] of Object.entries(zip.files)) {
    if (!/^xl\/(?:media|charts|diagrams|theme)\//.test(path) || file.dir) continue;
    const chart = /^xl\/charts\/chart[^/]*\.xml$/.test(path);
    copies.push((chart ? file.async('string').then((text) => chartFor(text, valuesOf)) : file.async('uint8array')).then((data) => made.file(path.replace(/^xl/, 'ppt'), data)));
  }
  await Promise.all(copies);
  const types = await zip.file('[Content_Types].xml')!.async('string');
  const kinds = [
    ['/ppt/presentation.xml', 'presentation.main'],
    ['/ppt/slideMasters/slideMaster1.xml', 'slideMaster'],
    ['/ppt/slideLayouts/slideLayout1.xml', 'slideLayout'],
    ...slides.map((path) => [`/${path}`, 'slide']),
  ];
  const added = kinds.map(([path, kind]) => `<Override PartName="${path}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.${kind}+xml"/>`).join('');
  made.file('[Content_Types].xml', types.replaceAll('"/xl/', '"/ppt/').replace(/<\/((?:\w+:)?)Types>/, `${added}</$1Types>`));
  made.file('_rels/.rels', links(['rId1', 'officeDocument', 'ppt/presentation.xml']));
  made.file(
    'ppt/presentation.xml',
    xml(
      `<p:presentation ${SPACES}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="m"/></p:sldMasterIdLst><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="s${i}"/>`).join('')}</p:sldIdLst>` +
        `<p:sldSz cx="${Math.round(size.width * EMU)}" cy="${Math.round(size.height * EMU)}"/><p:defaultTextStyle><a:lvl1pPr><a:defRPr sz="1100"/></a:lvl1pPr></p:defaultTextStyle></p:presentation>`,
    ),
  );
  made.file('ppt/_rels/presentation.xml.rels', links(['m', 'slideMaster', 'slideMasters/slideMaster1.xml'], ...slides.map((_, i): [string, string, string] => [`s${i}`, 'slide', `slides/slide${i + 1}.xml`])));
  const theme = Object.keys(made.files).find((path) => /^ppt\/theme\/theme\d+\.xml$/.test(path))?.replace('ppt/', '../');
  made.file(
    'ppt/slideMasters/slideMaster1.xml',
    xml(
      `<p:sldMaster ${SPACES}><p:cSld><p:spTree>${TREE}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>` +
        `<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="l"/></p:sldLayoutIdLst></p:sldMaster>`,
    ),
  );
  made.file('ppt/slideMasters/_rels/slideMaster1.xml.rels', links(['l', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ...(theme ? [['t', 'theme', theme] as [string, string, string]] : [])));
  made.file('ppt/slideLayouts/slideLayout1.xml', xml(`<p:sldLayout ${SPACES}><p:cSld><p:spTree>${TREE}</p:spTree></p:cSld></p:sldLayout>`));
  made.file('ppt/slideLayouts/_rels/slideLayout1.xml.rels', links(['m', 'slideMaster', '../slideMasters/slideMaster1.xml']));

  const writer = new XMLSerializer();
  const linked = new Map<string, [string, string, string][]>();
  for (const [i, { from, nodes }] of pages.entries()) {
    made.file(slides[i], xml(`<p:sld ${SPACES}><p:cSld><p:spTree>${TREE}${nodes.map((node) => writer.serializeToString(node)).join('')}</p:spTree></p:cSld></p:sld>`));
    if (!linked.has(from)) {
      const found = await relations(zip, from);
      linked.set(from, [...found].map(([id, { type, path }]) => [id, type, path.replace(/^xl\//, '../')]));
    }
    made.file(slides[i].replace('slides/', 'slides/_rels/') + '.rels', links(['layout-of-page', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ...linked.get(from)!));
  }
  return made.generateAsync({ type: 'arraybuffer', compression: 'STORE' });
}
