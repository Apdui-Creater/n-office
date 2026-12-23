import JSZip from 'jszip';
import type { Block, Borders, Cell, Drawing, Inline, Look, Para, ParaLook, Place, Running, Section, Shape, Sides, Table, Writing } from './model.ts';
import { escape } from './xml.ts';

type Pieces = [string, string][];

const twips = (pt: number) => Math.round(pt * 20);
const emu = (pt: number) => Math.round(pt * 12700);
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = [
  ['w', 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'],
  ['r', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'],
  ['m', 'http://schemas.openxmlformats.org/officeDocument/2006/math'],
  ['wp', 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'],
  ['a', 'http://schemas.openxmlformats.org/drawingml/2006/main'],
  ['pic', 'http://schemas.openxmlformats.org/drawingml/2006/picture'],
  ['mc', 'http://schemas.openxmlformats.org/markup-compatibility/2006'],
  ['wps', 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape'],
  ['wpg', 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup'],
]
  .map(([key, url]) => ` xmlns:${key}="${url}"`)
  .join('');
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const WORD = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const MIME: Record<string, string> = { png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', tiff: 'image/tiff', emf: 'image/x-emf', wmf: 'image/x-wmf' };
/** Word 의 페이지는 이보다 크거나 작을 수 없다. */
const LONGEST = 1584;

/** 따로 적히는 파일 하나와 그 안에서 쓰는 다른 파일의 이름표 */
class Part {
  readonly rels: string[] = [];
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }
  link(type: string, target: string, outside = false): string {
    const id = `rId${this.rels.length + 1}`;
    this.rels.push(`<Relationship Id="${id}" Type="${REL}/${type}" Target="${escape(target)}"${outside ? ' TargetMode="External"' : ''}/>`);
    return id;
  }
}

export async function writeDocx(writing: Writing, step: (done: number) => void = () => undefined): Promise<Uint8Array> {
  return new Writer(writing).write(step);
}

class Writer {
  private writing: Writing;
  private zip = new JSZip();
  private types: string[] = [];
  private part = new Part('document');
  private body = this.part;
  private notes = { footnote: [] as string[], endnote: [] as string[] };
  private noteParts = { footnote: new Part('footnotes'), endnote: new Part('endnotes') };
  private running = new Map<Block[], string>();
  private media = new Map<Uint8Array, string>();
  private ids = 0;
  private styles: { para: Map<string, string>; look: Map<string, string> }[];

  constructor(writing: Writing) {
    this.writing = writing;
    this.styles = writing.styles.map(({ para, look }) => ({ para: new Map(paraPieces(para, look.size ?? 10)), look: new Map(lookPieces(look)) }));
  }

  async write(step: (done: number) => void): Promise<Uint8Array> {
    const { sections } = this.writing;
    const parts: string[] = [];
    for (const [i, section] of sections.entries()) {
      const last = i === sections.length - 1;
      const { blocks } = section;
      const end = this.sectionXml(section);
      if (last) parts.push(this.blocks(blocks), end);
      else {
        // 구역의 끝은 마지막 문단에 적는다. 표로 끝나면 문단을 하나 둔다.
        const tail = blocks.at(-1);
        const para: Para = tail?.kind === 'para' ? tail : emptyPara();
        parts.push(this.blocks(tail === para ? blocks.slice(0, -1) : blocks, false), this.para(para, end));
      }
      step((i + 1) / sections.length);
    }
    const even = sections.some(({ header, footer }) => header.even || footer.even);
    const { part } = this;
    this.zip.file('word/document.xml', `${HEAD}<w:document${NS}><w:body>${parts.join('')}</w:body></w:document>`);
    this.xml('styles', 'styles', this.stylesXml());
    this.xml('settings', 'settings', settingsXml(even, this.notes.footnote.length > 0, this.notes.endnote.length > 0));
    if (this.writing.lists.length) this.xml('numbering', 'numbering', this.listsXml());
    for (const kind of ['footnote', 'endnote'] as const) {
      if (!this.notes[kind].length) continue;
      const rule = (id: number, type: string, mark: string) => `<w:${kind} w:type="${type}" w:id="${id}"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:${mark}/></w:r></w:p></w:${kind}>`;
      this.xml(`${kind}s`, `${kind}s`, `<w:${kind}s${NS}>${rule(-1, 'separator', 'separator')}${rule(0, 'continuationSeparator', 'continuationSeparator')}${this.notes[kind].join('')}</w:${kind}s>`);
      this.saveRels(this.noteParts[kind]);
    }
    this.saveRels(part);
    this.zip.file('_rels/.rels', `${HEAD}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`);
    const images = [...new Set([...this.media.values()].map((name) => name.split('.')[1]))];
    this.zip.file(
      '[Content_Types].xml',
      `${HEAD}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${images.map((type) => `<Default Extension="${type}" ContentType="${MIME[type]}"/>`).join('')}<Override PartName="/word/document.xml" ContentType="${WORD}.document.main+xml"/>${this.types.join('')}</Types>`,
    );
    return this.zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  }

  /** 본문에서 가리키는 파일을 하나 적는다. */
  private xml(name: string, type: string, xml: string): string {
    this.zip.file(`word/${name}.xml`, HEAD + xml);
    this.types.push(`<Override PartName="/word/${name}.xml" ContentType="${WORD}.${type}+xml"/>`);
    return this.body.link(type, `${name}.xml`);
  }

  private saveRels({ name, rels }: Part): void {
    if (rels.length) this.zip.file(`word/_rels/${name}.xml.rels`, `${HEAD}<Relationships xmlns="${PACKAGE}/relationships">${rels.join('')}</Relationships>`);
  }

  private inPart<T>(part: Part, run: () => T): T {
    const { part: before } = this;
    this.part = part;
    try {
      return run();
    } finally {
      this.part = before;
    }
  }

  private sectionXml({ width, height, margin, columns, joined, startPage, header, footer, border }: Section): string {
    const refs = (['header', 'footer'] as const).flatMap((kind) => {
      const { main, even, first }: Running = kind === 'header' ? header : footer;
      const use = (type: string, blocks: Block[]) => `<w:${kind}Reference w:type="${type}" r:id="${this.runningPart(kind, blocks)}"/>`;
      return [...(even ? [use('even', even)] : []), use('default', main), ...(first ? [use('first', first)] : [])];
    });
    const side = (pt: number) => twips(Math.min(LONGEST, pt));
    const { count, gap, line } = columns;
    return [
      '<w:sectPr>',
      ...refs,
      `<w:type w:val="${joined ? 'continuous' : 'nextPage'}"/>`,
      `<w:pgSz w:w="${side(width)}" w:h="${side(height)}"${width > height ? ' w:orient="landscape"' : ''}/>`,
      `<w:pgMar w:top="${twips(margin.top)}" w:right="${twips(margin.right)}" w:bottom="${twips(margin.bottom)}" w:left="${twips(margin.left)}" w:header="${twips(margin.header)}" w:footer="${twips(margin.footer)}" w:gutter="${twips(margin.gutter)}"/>`,
      border ? `<w:pgBorders w:offsetFrom="page">${bordersXml(border, ['top', 'left', 'bottom', 'right'], 24)}</w:pgBorders>` : '',
      startPage === undefined ? '' : `<w:pgNumType w:start="${startPage}"/>`,
      `<w:cols${count > 1 ? ` w:num="${count}"` : ''} w:space="${twips(gap)}"${line ? ' w:sep="1"' : ''}/>`,
      header.first || footer.first ? '<w:titlePg/>' : '',
      '</w:sectPr>',
    ].join('');
  }

  private runningPart(kind: 'header' | 'footer', blocks: Block[]): string {
    const known = this.running.get(blocks);
    if (known) return known;
    const name = `${kind}${this.running.size + 1}`;
    const part = new Part(name);
    const inside = this.inPart(part, () => this.blocks(blocks));
    this.saveRels(part);
    const id = this.xml(name, kind, `<w:${kind === 'header' ? 'hdr' : 'ftr'}${NS}>${inside}</w:${kind === 'header' ? 'hdr' : 'ftr'}>`);
    this.running.set(blocks, id);
    return id;
  }

  /** 표끼리 붙어 있으면 Word 가 한 표로 잇는다. 칸은 문단으로 끝나야 열린다. */
  private blocks(blocks: Block[], closed = true): string {
    const parts: string[] = [];
    for (const [i, block] of blocks.entries()) {
      if (block.kind === 'para') parts.push(this.para(block));
      else {
        if (blocks[i - 1]?.kind === 'table') parts.push(TINY);
        parts.push(this.table(block));
      }
    }
    if (closed && blocks.at(-1)?.kind !== 'para') parts.push(blocks.length ? TINY : '<w:p/>');
    return parts.join('');
  }

  private para({ style, para, look, inside }: Para, end = ''): string {
    const own = this.styles[style];
    const size = Math.max(0, ...inside.map((each) => (each.kind === 'text' && each.text.trim() ? (each.look.size ?? 0) : 0))) || look.size || 10;
    const tall = inside.some((each) => each.kind === 'math' || (each.kind === 'drawing' && !each.place));
    const pieces = differing(paraPieces(para, size, tall), own.para);
    const mark = differing(lookPieces(look), own.look);
    const props = `${style ? `<w:pStyle w:val="s${style}"/>` : ''}${pieces}${mark ? `<w:rPr>${mark}</w:rPr>` : ''}${end}`;
    return `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${this.inlines(inside, own.look)}</w:p>`;
  }

  private inlines(inside: Inline[], base: Map<string, string>): string {
    const run = (look: Look | undefined, content: string) => {
      const props = look ? differing(lookPieces(look), base) : '';
      return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}${content}</w:r>`;
    };
    return inside
      .map((each): string => {
        switch (each.kind) {
          case 'text':
            return each.look.link ? `<w:hyperlink r:id="${this.part.link('hyperlink', each.look.link, true)}">${run(each.look, textXml(each.text))}</w:hyperlink>` : run(each.look, textXml(each.text));
          case 'break':
            return `<w:r><w:br w:type="${each.of}"/></w:r>`;
          case 'page':
            return `<w:fldSimple w:instr="${each.of === 'number' ? 'PAGE' : 'NUMPAGES'}">${run(each.look, '<w:t>1</w:t>')}</w:fldSimple>`;
          case 'note': {
            const kind = each.end ? 'endnote' : 'footnote';
            const list = this.notes[kind];
            const at = list.push('');
            list[at - 1] = `<w:${kind} w:id="${at}">${this.inPart(this.noteParts[kind], () => this.blocks(each.blocks))}</w:${kind}>`;
            return run({ ...each.look, raise: 'superscript' }, `<w:${kind}Reference w:id="${at}"/>`);
          }
          case 'noteNumber':
            return run({ ...each.look, raise: 'superscript' }, `<w:${each.end ? 'endnoteRef' : 'footnoteRef'}/>`) + run(each.look, textXml(' '));
          case 'math':
            return `<m:oMath>${each.xml}</m:oMath>`;
          case 'bookmark': {
            const id = ++this.ids;
            return `<w:bookmarkStart w:id="${id}" w:name="${escape(each.name)}"/><w:bookmarkEnd w:id="${id}"/>`;
          }
          case 'link':
            return `<w:hyperlink r:id="${this.part.link('hyperlink', each.url, true)}">${this.inlines(each.inside, base)}</w:hyperlink>`;
          case 'drawing':
            return this.drawing(each.drawing, each.place);
        }
      })
      .join('');
  }

  private drawing(drawing: Drawing, place?: Place): string {
    const id = ++this.ids;
    const { width, height } = drawing;
    const extent = `<wp:extent cx="${emu(width)}" cy="${emu(height)}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>`;
    const kind = { picture: 'http://schemas.openxmlformats.org/drawingml/2006/picture', shape: 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape', group: 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup' }[drawing.kind];
    const inside = `<wp:docPr id="${id}" name="그림 ${id}"/><wp:cNvGraphicFramePr/><a:graphic><a:graphicData uri="${kind}">${this.graphic(drawing)}</a:graphicData></a:graphic>`;
    let made: string;
    if (place) {
      const at = (axis: 'H' | 'V', offset: Place['x'] | Place['y']) =>
        `<wp:position${axis} relativeFrom="${offset.from}">${'at' in offset ? `<wp:posOffset>${emu(offset.at)}</wp:posOffset>` : `<wp:align>${offset.align}</wp:align>`}</wp:position${axis}>`;
      const wrap = { square: '<wp:wrapSquare wrapText="bothSides"/>', topAndBottom: '<wp:wrapTopAndBottom/>', behind: '<wp:wrapNone/>', front: '<wp:wrapNone/>' }[place.wrap];
      made = `<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="${id}" behindDoc="${place.wrap === 'behind' ? 1 : 0}" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/>${at('H', place.x)}${at('V', place.y)}${extent}${wrap}${inside}</wp:anchor>`;
    } else made = `<wp:inline distT="0" distB="0" distL="0" distR="0">${extent}${inside}</wp:inline>`;
    const xml = `<w:drawing>${made}</w:drawing>`;
    if (drawing.kind === 'picture') return `<w:r>${xml}</w:r>`;
    return `<w:r><mc:AlternateContent><mc:Choice Requires="${drawing.kind === 'group' ? 'wpg' : 'wps'}">${xml}</mc:Choice></mc:AlternateContent></w:r>`;
  }

  private graphic(drawing: Drawing, x = 0, y = 0, within = false): string {
    const { width, height, turn, flipX, flipY } = drawing;
    const id = ++this.ids;
    const attrs = `${turn ? ` rot="${Math.round(turn * 60000)}"` : ''}${flipX ? ' flipH="1"' : ''}${flipY ? ' flipV="1"' : ''}`;
    const box = `<a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(width)}" cy="${emu(height)}"/>`;
    const frame = `<a:xfrm${attrs}>${box}</a:xfrm>`;
    if (drawing.kind === 'picture') {
      const { crop } = drawing;
      const cut = crop ? `<a:srcRect l="${share(crop.left)}" t="${share(crop.top)}" r="${share(crop.right)}" b="${share(crop.bottom)}"/>` : '';
      return `<pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="그림 ${id}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${this.picture(drawing.data, drawing.type)}"/>${cut}<a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr>${frame}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>`;
    }
    if (drawing.kind === 'group') {
      const inside = drawing.items.map((item) => this.graphic(item.drawing, item.x, item.y, true)).join('');
      const name = within ? 'grpSp' : 'wgp';
      return `<wpg:${name}><wpg:cNvGrpSpPr/><wpg:grpSpPr><a:xfrm${attrs}>${box}<a:chOff x="0" y="0"/><a:chExt cx="${emu(width)}" cy="${emu(height)}"/></a:xfrm></wpg:grpSpPr>${inside}</wpg:${name}>`;
    }
    return this.shape(drawing, frame, id);
  }

  private shape({ form, line, fill, blocks, inset, valign, width, height }: Shape & { width: number; height: number }, frame: string, id: number): string {
    const outline = typeof form === 'string' ? `<a:prstGeom prst="${form}"><a:avLst/></a:prstGeom>` : pathXml(form.points, form.closed, width, height);
    const paint = fill ? `<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>` : '<a:noFill/>';
    const pen = line ? `<a:ln w="${emu(line.width)}"><a:solidFill><a:srgbClr val="${line.color}"/></a:solidFill>${/dash|dot/i.test(line.style) ? `<a:prstDash val="${/dot/i.test(line.style) ? 'sysDot' : 'dash'}"/>` : ''}</a:ln>` : '<a:ln><a:noFill/></a:ln>';
    const text = blocks?.length ? `<wps:txbx><w:txbxContent>${this.blocks(blocks)}</w:txbxContent></wps:txbx>` : '';
    const { left, top, right, bottom } = inset ?? { left: 0, top: 0, right: 0, bottom: 0 };
    return `<wps:wsp><wps:cNvPr id="${id}" name="도형 ${id}"/><wps:cNv${text ? 'SpPr txBox="1"' : 'SpPr'}/><wps:spPr>${frame}${outline}${paint}${pen}</wps:spPr>${text}<wps:bodyPr lIns="${emu(left)}" tIns="${emu(top)}" rIns="${emu(right)}" bIns="${emu(bottom)}" anchor="${{ top: 't', center: 'ctr', bottom: 'b' }[valign ?? 'top']}"/></wps:wsp>`;
  }

  private picture(data: Uint8Array, type: string): string {
    let name = this.media.get(data);
    if (!name) {
      name = `image${this.media.size + 1}.${type}`;
      this.media.set(data, name);
      this.zip.file(`word/media/${name}`, data, { compression: 'STORE' });
    }
    return this.part.link('image', `media/${name}`);
  }

  private table({ columns, rows, align, margin, whole }: Table): string {
    const cell = ({ span, merge, borders, fill, margin, valign, blocks }: Cell, width: number) =>
      [
        `<w:tc><w:tcPr><w:tcW w:w="${twips(width)}" w:type="dxa"/>`,
        span > 1 ? `<w:gridSpan w:val="${span}"/>` : '',
        merge ? `<w:vMerge${merge === 'start' ? ' w:val="restart"' : ''}/>` : '',
        `<w:tcBorders>${bordersXml(borders, ['top', 'left', 'bottom', 'right', 'down', 'up'])}</w:tcBorders>`,
        fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : '',
        margin ? `<w:tcMar>${sidesXml(margin)}</w:tcMar>` : '',
        valign && valign !== 'top' ? `<w:vAlign w:val="${valign}"/>` : '',
        `</w:tcPr>${this.blocks(blocks)}</w:tc>`,
      ].join('');
    const body = rows.map(({ height, header, cells }) => {
      let at = 0;
      const inside = cells.map((each) => cell(each, sum(columns.slice(at, (at += each.span)))));
      const props = `${whole ? '<w:cantSplit/>' : ''}${height ? `<w:trHeight w:val="${twips(height)}" w:hRule="atLeast"/>` : ''}${header ? '<w:tblHeader/>' : ''}`;
      return `<w:tr>${props ? `<w:trPr>${props}</w:trPr>` : ''}${inside.join('')}</w:tr>`;
    });
    return [
      `<w:tbl><w:tblPr><w:tblW w:w="${twips(sum(columns))}" w:type="dxa"/>${align ? `<w:jc w:val="${align}"/>` : ''}<w:tblInd w:w="0" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblCellMar>${sidesXml(margin)}</w:tblCellMar></w:tblPr>`,
      `<w:tblGrid>${columns.map((width) => `<w:gridCol w:w="${twips(width)}"/>`).join('')}</w:tblGrid>`,
      ...body,
      '</w:tbl>',
    ].join('');
  }

  private stylesXml(): string {
    const names = new Set<string>();
    const styles = this.writing.styles.map(({ name }, i) => {
      const { para, look } = this.styles[i];
      let own = i ? name || `모양 ${i}` : 'Normal';
      while (names.has(own.toLowerCase())) own += ' 2';
      names.add(own.toLowerCase());
      return `<w:style w:type="paragraph"${i ? '' : ' w:default="1"'} w:styleId="s${i}"><w:name w:val="${escape(own)}"/><w:qFormat/><w:pPr>${[...para.values()].join('')}</w:pPr><w:rPr>${[...look.values()].join('')}</w:rPr></w:style>`;
    });
    return `<w:styles${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:lang w:val="en-US" w:eastAsia="ko-KR"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults>${styles.join('')}</w:styles>`;
  }

  private listsXml(): string {
    const { lists } = this.writing;
    const kinds = lists.map((levels, i) => {
      const inside = levels.slice(0, 9).map(({ format, text, start }, level) => {
        const bullet = format === 'bullet';
        return `<w:lvl w:ilvl="${level}"><w:start w:val="${start}"/><w:numFmt w:val="${format}"/><w:suff w:val="space"/><w:lvlText w:val="${escape(text)}"/><w:lvlJc w:val="left"/>${bullet ? '<w:rPr><w:rFonts w:hint="eastAsia"/></w:rPr>' : ''}</w:lvl>`;
      });
      return `<w:abstractNum w:abstractNumId="${i}"><w:multiLevelType w:val="multilevel"/>${inside.join('')}</w:abstractNum>`;
    });
    return `<w:numbering${NS}>${kinds.join('')}${lists.map((_, i) => `<w:num w:numId="${i + 1}"><w:abstractNumId w:val="${i}"/></w:num>`).join('')}</w:numbering>`;
  }
}

/** 표 사이에 두는, 눈에 띄지 않는 낮은 문단 */
const TINY = '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/><w:rPr><w:sz w:val="2"/></w:rPr></w:pPr></w:p>';
const emptyPara = (): Para => ({ kind: 'para', style: 0, para: { line: { exact: 1 } }, look: { size: 1 }, inside: [] });
const sum = (numbers: number[]) => numbers.reduce((a, b) => a + b, 0);
/** 그림에서 잘라 낼 몫. 1000분의 1% 단위 */
const share = (part: number) => Math.round(part * 100000);

/** 모양에 이미 적힌 것은 문단에 다시 적지 않는다. 그래야 Word 에서 모양을 고치면 문단도 따라 바뀐다. */
const differing = (pieces: Pieces, base: Map<string, string>): string => pieces.flatMap(([key, xml]) => (base.get(key) === xml ? [] : [xml])).join('');

const flag = (name: string, on: boolean | undefined): [string, string] => [name, `<w:${name}${on ? '' : ' w:val="0"'}/>`];

/** 순서는 Word 가 정한 대로다. 바꾸면 열리지 않는다. */
function paraPieces({ align, left = 0, right = 0, first = 0, before = 0, after = 0, line, keepNext, keepLines, widow, breakWords, outline, list, tabs, borders, fill, newPage }: ParaLook, size: number, tall = false): Pieces {
  const pieces: Pieces = [
    flag('keepNext', keepNext),
    flag('keepLines', keepLines),
    flag('pageBreakBefore', newPage),
    flag('widowControl', widow),
    ['numPr', `<w:numPr><w:ilvl w:val="${Math.min(8, list?.level ?? 0)}"/><w:numId w:val="${list ? list.id + 1 : 0}"/></w:numPr>`],
  ];
  if (borders) pieces.push(['pBdr', `<w:pBdr>${bordersXml(borders, ['top', 'left', 'bottom', 'right'], 1)}</w:pBdr>`]);
  pieces.push(['shd', `<w:shd w:val="clear" w:color="auto" w:fill="${fill ?? 'auto'}"/>`]);
  if (tabs?.length) pieces.push(['tabs', `<w:tabs>${tabs.map(({ at, align, leader }) => `<w:tab w:val="${align}"${leader ? ' w:leader="dot"' : ''} w:pos="${twips(at)}"/>`).join('')}</w:tabs>`]);
  let height = 'w:line="240" w:lineRule="auto"';
  if (line && 'exact' in line) height = `w:line="${twips(line.exact)}" w:lineRule="${tall ? 'atLeast' : 'exact'}"`;
  else if (line && 'least' in line) height = `w:line="${twips(line.least)}" w:lineRule="atLeast"`;
  else if (line) {
    // 글자가 커지면 줄도 따라 커지게 '적어도'로 적는다. 글꼴이 스스로 차지하는 높이보다 좁은 간격은 그렇게 만들 수 없다.
    height = `w:line="${twips(line.times * size)}" w:lineRule="${line.times < 1.35 && !tall ? 'exact' : 'atLeast'}"`;
  }
  const hanging = first < 0;
  pieces.push(
    ['wordWrap', `<w:wordWrap${breakWords ? ' w:val="0"' : ''}/>`],
    // 한글은 한글과 숫자 사이를 저절로 띄우지 않는다.
    ['autoSpaceDE', '<w:autoSpaceDE w:val="0"/>'],
    ['autoSpaceDN', '<w:autoSpaceDN w:val="0"/>'],
    ['snapToGrid', '<w:snapToGrid w:val="0"/>'],
    ['spacing', `<w:spacing w:before="${twips(before)}" w:after="${twips(after)}" ${height}/>`],
    ['ind', `<w:ind w:left="${twips(left)}" w:right="${twips(right)}" w:${hanging ? 'hanging' : 'firstLine'}="${twips(Math.abs(first))}"/>`],
    ['jc', `<w:jc w:val="${align ?? 'left'}"/>`],
    ['outlineLvl', `<w:outlineLvl w:val="${outline ?? 9}"/>`],
  );
  return pieces;
}

function lookPieces({ hangul, latin, size = 10, bold, italic, underline, strike, color = '000000', fill, raise, lift = 0, stretch = 100, spacing = 0 }: Look): Pieces {
  const pieces: Pieces = [];
  const own = escape(hangul ?? latin ?? '맑은 고딕');
  const western = escape(latin ?? hangul ?? '맑은 고딕');
  // 따옴표나 동그라미처럼 두 글꼴에 다 있는 글자는 한글 글꼴로 적는다.
  pieces.push(['rFonts', `<w:rFonts w:ascii="${western}" w:hAnsi="${western}" w:eastAsia="${own}" w:cs="${western}" w:hint="eastAsia"/>`]);
  pieces.push(flag('b', bold), flag('i', italic), flag('strike', strike));
  pieces.push(
    ['color', `<w:color w:val="${color}"/>`],
    ['spacing', `<w:spacing w:val="${twips(spacing)}"/>`],
    ['w', `<w:w w:val="${Math.max(1, Math.min(600, Math.round(stretch)))}"/>`],
    ['position', `<w:position w:val="${Math.round(lift * 2)}"/>`],
    ['sz', `<w:sz w:val="${Math.max(2, Math.round(size * 2))}"/>`],
    ['szCs', `<w:szCs w:val="${Math.max(2, Math.round(size * 2))}"/>`],
    ['u', `<w:u w:val="${underline ?? 'none'}"/>`],
    ['shd', `<w:shd w:val="clear" w:color="auto" w:fill="${fill ?? 'auto'}"/>`],
    ['vertAlign', `<w:vertAlign w:val="${raise ?? 'baseline'}"/>`],
  );
  return pieces;
}

const textXml = (text: string) =>
  text
    .split(/([\t\n])/)
    .map((part) => (part === '\t' ? '<w:tab/>' : part === '\n' ? '<w:br/>' : part && `<w:t xml:space="preserve">${escape(part)}</w:t>`))
    .join('');

const NAMES = { down: 'tl2br', up: 'tr2bl' } as Record<string, string>;
const bordersXml = (borders: Borders, sides: (keyof Borders)[], space = 0) =>
  sides
    .map((side) => {
      const line = borders[side];
      const name = NAMES[side] ?? side;
      if (!line) return side in NAMES || space ? '' : `<w:${name} w:val="nil"/>`;
      return `<w:${name} w:val="${line.style}" w:sz="${Math.max(2, Math.min(96, Math.round(line.width * 8)))}" w:space="${space}" w:color="${line.color}"/>`;
    })
    .join('');

const sidesXml = (sides: Sides) => (['top', 'left', 'bottom', 'right'] as const).map((side) => `<w:${side} w:w="${twips(sides[side])}" w:type="dxa"/>`).join('');

function pathXml(points: [number, number][], closed: boolean, width: number, height: number): string {
  const steps = points.map(([x, y], i) => `<a:${i ? 'lnTo' : 'moveTo'}><a:pt x="${emu(x)}" y="${emu(y)}"/></a:${i ? 'lnTo' : 'moveTo'}>`).join('');
  return `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="${emu(width)}" h="${emu(height)}"${closed ? '' : ' fill="none"'}>${steps}${closed ? '<a:close/>' : ''}</a:path></a:pathLst></a:custGeom>`;
}

function settingsXml(even: boolean, footnotes: boolean, endnotes: boolean): string {
  const marks = (kind: string, on: boolean) => (on ? `<w:${kind}Pr><w:numFmt w:val="decimal"/><w:${kind} w:id="-1"/><w:${kind} w:id="0"/></w:${kind}Pr>` : '');
  return `<w:settings${NS}>${even ? '<w:evenAndOddHeaders/>' : ''}<w:defaultTabStop w:val="800"/><w:characterSpacingControl w:val="doNotCompress"/>${marks('footnote', footnotes)}${marks('endnote', endnotes)}<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`;
}
