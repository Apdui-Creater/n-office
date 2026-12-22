import JSZip from 'jszip';
import { escape } from './xml.ts';

export interface Slide {
  /** 쪽을 그린 JPG */
  data: ArrayBuffer;
  /** 쪽의 크기. 단위는 pt */
  width: number;
  height: number;
  /** 화면 읽기 프로그램이 읽을 글 */
  text: string;
}

const EMU = 12700;
const MAIN = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const LINKS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const DECK = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NAMES = `xmlns:a="${MAIN}" xmlns:r="${LINKS}" xmlns:p="${DECK}"`;
const EMPTY = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

/** 쪽마다 그림 한 장을 꽉 채운 PPT 를 만든다. 슬라이드 크기는 첫 쪽을 따르고, 크기가 다른 쪽은 가운데에 맞춘다. */
export async function writeSlides(slides: Slide[], signal?: AbortSignal): Promise<ArrayBuffer> {
  const zip = new JSZip();
  const put = (path: string, xml: string) => zip.file(path, HEAD + xml);
  const [first] = slides;
  // PowerPoint 가 받는 슬라이드 크기는 1인치에서 56인치까지다.
  const fit = Math.max(72 / Math.min(first.width, first.height), Math.min(1, 4032 / Math.max(first.width, first.height)));
  const [width, height] = [first.width, first.height].map((side) => Math.min(51206400, Math.max(914400, Math.round(side * fit * EMU))));

  for (const [i, slide] of slides.entries()) {
    const n = i + 1;
    const scale = Math.min(width / slide.width, height / slide.height);
    const [w, h] = [Math.round(slide.width * scale), Math.round(slide.height * scale)];
    zip.file(`ppt/media/page${n}.jpg`, slide.data, { compression: 'STORE' });
    put(
      `ppt/slides/slide${n}.xml`,
      `<p:sld ${NAMES}><p:cSld><p:spTree>${EMPTY}<p:pic><p:nvPicPr><p:cNvPr id="2" name="${n}쪽" descr="${escape(slide.text.slice(0, 4000))}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${Math.round((width - w) / 2)}" y="${Math.round((height - h) / 2)}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`,
    );
    put(`ppt/slides/_rels/slide${n}.xml.rels`, links([['slideLayout', '../slideLayouts/slideLayout1.xml'], ['image', `../media/page${n}.jpg`]]));
  }

  const plain = '<p:cSld name="빈 화면"><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>' + EMPTY + '</p:spTree></p:cSld>';
  put('ppt/slideLayouts/slideLayout1.xml', `<p:sldLayout ${NAMES} type="blank" preserve="1">${plain}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`);
  put('ppt/slideLayouts/_rels/slideLayout1.xml.rels', links([['slideMaster', '../slideMasters/slideMaster1.xml']]));
  put(
    'ppt/slideMasters/slideMaster1.xml',
    `<p:sldMaster ${NAMES}>${plain.replace(' name="빈 화면"', '')}<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>`,
  );
  put('ppt/slideMasters/_rels/slideMaster1.xml.rels', links([['slideLayout', '../slideLayouts/slideLayout1.xml'], ['theme', '../theme/theme1.xml']]));
  put('ppt/theme/theme1.xml', theme());
  put(
    'ppt/presentation.xml',
    `<p:presentation ${NAMES} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 3}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${width}" cy="${height}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
  );
  put('ppt/_rels/presentation.xml.rels', links([['slideMaster', 'slideMasters/slideMaster1.xml'], ['theme', 'theme/theme1.xml'], ...slides.map((_, i): [string, string] => ['slide', `slides/slide${i + 1}.xml`])]));
  put('_rels/.rels', links([['officeDocument', 'ppt/presentation.xml']]));
  const kind = (path: string, name: string) => `<Override PartName="/ppt/${path}" ContentType="application/vnd.openxmlformats-officedocument.${name}+xml"/>`;
  put(
    '[Content_Types].xml',
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpg" ContentType="image/jpeg"/>${kind('presentation.xml', 'presentationml.presentation.main')}${kind('slideMasters/slideMaster1.xml', 'presentationml.slideMaster')}${kind('slideLayouts/slideLayout1.xml', 'presentationml.slideLayout')}${kind('theme/theme1.xml', 'theme')}${slides.map((_, i) => kind(`slides/slide${i + 1}.xml`, 'presentationml.slide')).join('')}</Types>`,
  );
  const made = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' }, () => signal?.throwIfAborted());
  signal?.throwIfAborted();
  return made;
}

const links = (to: [kind: string, target: string][]) =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${to.map(([kind, target], i) => `<Relationship Id="rId${i + 1}" Type="${LINKS}/${kind}" Target="${target}"/>`).join('')}</Relationships>`;

/** PowerPoint 는 색과 글꼴과 무늬가 갖춰지지 않은 테마를 고장 난 것으로 본다. */
function theme(): string {
  const colors = { dk1: '000000', lt1: 'FFFFFF', dk2: '44546A', lt2: 'E7E6E6', accent1: '00836D', accent2: 'ED7D31', accent3: 'A5A5A5', accent4: 'FFC000', accent5: '5B9BD5', accent6: '70AD47', hlink: '0563C1', folHlink: '954F72' };
  const font = '<a:latin typeface="맑은 고딕"/><a:ea typeface="맑은 고딕"/><a:cs typeface=""/>';
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const three = (each: string) => each.repeat(3);
  return `<a:theme xmlns:a="${MAIN}" name="N-Vkit"><a:themeElements><a:clrScheme name="N-Vkit">${Object.entries(colors)
    .map(([name, color]) => `<a:${name}><a:srgbClr val="${color}"/></a:${name}>`)
    .join('')}</a:clrScheme><a:fontScheme name="N-Vkit"><a:majorFont>${font}</a:majorFont><a:minorFont>${font}</a:minorFont></a:fontScheme><a:fmtScheme name="N-Vkit"><a:fillStyleLst>${three(fill)}</a:fillStyleLst><a:lnStyleLst>${three(`<a:ln w="6350">${fill}</a:ln>`)}</a:lnStyleLst><a:effectStyleLst>${three('<a:effectStyle><a:effectLst/></a:effectStyle>')}</a:effectStyleLst><a:bgFillStyleLst>${three(fill)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
}
