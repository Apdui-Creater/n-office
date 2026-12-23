import JSZip from 'jszip';
import { equation } from './equation.ts';
import type { Block, Borders, Cell, Drawing, Inline, Level, Line, Look, Para, ParaLook, Place, Row, Running, Section, Shape, Sides, Style, Table, Writing } from './model.ts';
import { all, find, nodes, number, parse, textOf, type Node } from './xml.ts';

/** 한글이 쓰는 단위는 100분의 1pt 이다. */
const pt = (node: Node | undefined, name: string, otherwise = 0) => number(node, name, otherwise * 100) / 100;
/** 왼쪽이나 위로 나간 자리는 부호 없는 수로 적혀 있다. */
const offset = (node: Node | undefined, name: string) => (number(node, name) | 0) / 100;

const color = (text: string | undefined): string | undefined => (/^#[\da-f]{6}$/i.test(text ?? '') ? text!.slice(1).toUpperCase() : undefined);

const LINES: Record<string, string> = {
  SOLID: 'single',
  DASH: 'dashed',
  DOT: 'dotted',
  DASH_DOT: 'dotDash',
  DASH_DOT_DOT: 'dotDotDash',
  LONG_DASH: 'dashLongHeavy',
  CIRCLE: 'dotted',
  DOUBLE_SLIM: 'double',
  SLIM_THICK: 'thinThickSmallGap',
  THICK_SLIM: 'thickThinSmallGap',
  SLIM_THICK_SLIM: 'thinThickThinSmallGap',
  WAVE: 'wave',
  DOUBLEWAVE: 'doubleWave',
};
/** 글자 밑줄은 이름이 조금 다르다. */
const UNDERLINES: Record<string, string> = { ...LINES, DASH: 'dash', LONG_DASH: 'dashLong', SLIM_THICK: 'double', THICK_SLIM: 'double', SLIM_THICK_SLIM: 'double', DOUBLEWAVE: 'wavyDouble' };

const NUMBERS: Record<string, string> = {
  DIGIT: 'decimal',
  CIRCLED_DIGIT: 'decimalEnclosedCircle',
  ROMAN_CAPITAL: 'upperRoman',
  ROMAN_SMALL: 'lowerRoman',
  LATIN_CAPITAL: 'upperLetter',
  LATIN_SMALL: 'lowerLetter',
  CIRCLED_LATIN_CAPITAL: 'upperLetter',
  CIRCLED_LATIN_SMALL: 'lowerLetter',
  HANGUL_SYLLABLE: 'ganada',
  CIRCLED_HANGUL_SYLLABLE: 'ganada',
  HANGUL_JAMO: 'chosung',
  CIRCLED_HANGUL_JAMO: 'chosung',
  HANGUL_PHONETIC: 'koreanCounting',
  IDEOGRAPH: 'chineseCounting',
  CIRCLED_IDEOGRAPH: 'chineseCounting',
};

const ALIGNS: Record<string, ParaLook['align']> = { LEFT: 'left', RIGHT: 'right', CENTER: 'center', JUSTIFY: 'both', DISTRIBUTE: 'distribute', DISTRIBUTE_SPACE: 'distribute' };
const VALIGNS: Record<string, Cell['valign']> = { TOP: 'top', CENTER: 'center', BOTTOM: 'bottom' };
const TYPES: Record<string, string> = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', gif: 'gif', bmp: 'bmp', tif: 'tiff', tiff: 'tiff', emf: 'emf', wmf: 'wmf' };
const NONE: Sides = { top: 0, right: 0, bottom: 0, left: 0 };

const sides = (node: Node | undefined): Sides => ({ top: pt(node, 'top'), right: pt(node, 'right'), bottom: pt(node, 'bottom'), left: pt(node, 'left') });
const line = (node: Node | undefined, names = LINES): Line | undefined => {
  const style = names[node?.attrs.type ?? ''];
  return style ? { style, width: ((parseFloat(node!.attrs.width) || 0.1) * 72) / 25.4, color: color(node!.attrs.color) ?? '000000' } : undefined;
};

interface Fill {
  borders: Borders;
  color?: string;
}

/** 지금 읽는 구역에서 아직 끝나지 않은 것 */
interface Flow {
  sections: Section[];
  blocks: Block[];
}

/** 이어지는 구역이 물려받는 머리말과 페이지 번호 */
interface Heads {
  header: Partial<Record<'BOTH' | 'EVEN' | 'ODD', Block[]>>;
  footer: Partial<Record<'BOTH' | 'EVEN' | 'ODD', Block[]>>;
  number?: Node;
}

export async function readHwpx(data: Uint8Array | ArrayBuffer): Promise<Writing> {
  const zip = await JSZip.loadAsync(data);
  const file = async (name: string) => parse(await zip.file(name)!.async('string'));
  const book = await file('Contents/content.hpf');
  const items = new Map(all(find(book, 'manifest'), 'item').map(({ attrs }) => [attrs.id, attrs.href]));
  const path = (href: string) => [href, `Contents/${href}`].find((name) => zip.file(name));
  const sections = all(find(book, 'spine'), 'itemref')
    .map(({ attrs }) => items.get(attrs.idref) ?? '')
    .filter((href) => /section\d+\.xml$/.test(href));
  const pictures = new Map<string, { data: Uint8Array; type: string }>();
  for (const [id, href] of items) {
    const name = path(href);
    const type = TYPES[href.split('.').at(-1)!.toLowerCase()];
    if (name && type && /BinData/i.test(href)) pictures.set(id, { data: await zip.file(name)!.async('uint8array'), type });
  }
  const reader = new Reader(await file(path('header.xml') ?? 'Contents/header.xml'), pictures);
  for (const href of sections) reader.section(await file(path(href)!));
  return reader.finish();
}

class Reader {
  private pictures: Map<string, { data: Uint8Array; type: string }>;
  private fills = new Map<string, Fill>();
  private looks = new Map<string, Look>();
  private paras = new Map<string, ParaLook & { heading?: Node }>();
  private styles: Style[] = [];
  private styleAt = new Map<string, number>();
  private lists: Level[][] = [];
  private listAt = new Map<string, number>();
  private sections: Section[] = [];
  private heads: Heads = { header: {}, footer: {} };
  /** 개요 번호는 구역마다 정한 번호 모양을 쓴다. */
  private outline = '';
  private lost = new Map<string, number>();
  private bookmarks = new Set<string>();
  /** 지운 글이 몇 겹 열려 있는지. 여러 문단에 걸쳐 지우기도 한다. */
  private deleted = 0;
  /** 지운 자리의 처음과 끝이 짝이 맞는 구역인지. 맞지 않으면 문단마다 새로 센다. */
  private paired = false;

  constructor(head: Node, pictures: Map<string, { data: Uint8Array; type: string }>) {
    this.pictures = pictures;
    const refs = find(head, 'refList');
    const fonts = new Map(all(find(refs, 'fontfaces'), 'fontface').map((face) => [face.attrs.lang, new Map(all(face, 'font').map(({ attrs }) => [attrs.id, attrs.face]))]));
    for (const node of all(find(refs, 'borderFills'), 'borderFill')) this.fills.set(node.attrs.id, fillOf(node));
    for (const node of all(find(refs, 'charProperties'), 'charPr')) this.looks.set(node.attrs.id, lookOf(node, fonts));
    for (const node of all(find(refs, 'numberings'), 'numbering')) this.addList(`n${node.attrs.id}`, all(node, 'paraHead').map(levelOf));
    for (const node of all(find(refs, 'bullets'), 'bullet')) {
      this.addList(`b${node.attrs.id}`, Array.from({ length: 9 }, () => ({ format: 'bullet', text: node.attrs.char || '•', start: 1 })));
    }
    const tabs = new Map(all(find(refs, 'tabProperties'), 'tabPr').map((node) => [node.attrs.id, tabsOf(node)]));
    for (const node of all(find(refs, 'paraProperties'), 'paraPr')) this.paras.set(node.attrs.id, this.paraOf(node, tabs));
    for (const { attrs } of all(find(refs, 'styles'), 'style')) {
      if (attrs.type !== 'PARA') continue;
      this.styleAt.set(attrs.id, this.styles.length);
      this.styles.push({ name: attrs.name, para: this.paraLook(attrs.paraPrIDRef), look: this.looks.get(attrs.charPrIDRef) ?? {} });
    }
    if (!this.styles.length) this.styles.push({ name: '', para: {}, look: {} });
  }

  finish(): Writing {
    const notes = [...this.lost].map(([what, count]) => `${what}${count > 1 ? ` ${count}개` : ''}`);
    return { styles: this.styles, lists: this.lists, sections: this.sections, notes: notes.length ? [`옮기지 못한 것: ${notes.join(', ')}`] : [] };
  }

  private lose(what: string): void {
    this.lost.set(what, (this.lost.get(what) ?? 0) + 1);
  }

  private addList(key: string, levels: Level[]): void {
    this.listAt.set(key, this.lists.length);
    this.lists.push(levels);
  }

  private paraOf(node: Node, tabs: Map<string, ParaLook['tabs']>): ParaLook & { heading?: Node } {
    const breaks = find(node, 'breakSetting')?.attrs ?? {};
    // 새 단위를 아는 프로그램이 읽을 값과, 두 배로 적은 옛 값이 함께 들어 있다.
    const own = find(node, 'switch', 'case') ?? find(node, 'switch', 'default') ?? node;
    const half = find(node, 'switch', 'case') ? 1 : 0.5;
    const margin = find(own, 'margin') ?? find(node, 'margin');
    const size = (name: string) => {
      const each = find(margin, name);
      return (each ? number(each, 'value') : number(margin, name)) * 0.01 * half;
    };
    const spacing = find(own, 'lineSpacing') ?? find(node, 'lineSpacing');
    const value = number(spacing, 'value', 160);
    const fixed = (value / 100) * half;
    const first = size('intent');
    const left = size('left');
    const border = find(node, 'border');
    const fill = this.fills.get(border?.attrs.borderFillIDRef ?? '');
    return {
      align: ALIGNS[find(node, 'align')?.attrs.horizontal ?? ''],
      // 내어쓰기는 첫 줄이 아니라 나머지 줄을 안으로 들인다.
      left: left + Math.max(0, -first),
      right: size('right'),
      first,
      before: size('prev'),
      after: size('next'),
      line: spacing?.attrs.type === 'FIXED' ? { exact: fixed } : spacing?.attrs.type === 'AT_LEAST' ? { least: fixed } : spacing?.attrs.type === 'BETWEEN_LINES' ? { times: 1 } : { times: value / 100 },
      keepNext: breaks.keepWithNext === '1',
      keepLines: breaks.keepLines === '1',
      widow: breaks.widowOrphan === '1',
      newPage: breaks.pageBreakBefore === '1',
      // 이름과 뜻이 반대다. KEEP_WORD 라고 적힌 문단이 글자 단위로 나뉜다.
      breakWords: breaks.breakNonLatinWord === 'KEEP_WORD',
      tabs: tabs.get(node.attrs.tabPrIDRef),
      borders: fill && Object.keys(fill.borders).length ? fill.borders : undefined,
      fill: fill?.color,
      heading: find(node, 'heading') ?? find(own, 'heading'),
    };
  }

  private paraLook(id: string): ParaLook {
    const { heading, ...look } = this.paras.get(id) ?? {};
    const type = heading?.attrs.type;
    const level = number(heading, 'level');
    const list = this.listAt.get(type === 'OUTLINE' ? `n${this.outline || '1'}` : type === 'NUMBER' ? `n${heading!.attrs.idRef}` : type === 'BULLET' ? `b${heading!.attrs.idRef}` : '');
    // 한글의 개요는 열 단계, Word 는 아홉 단계다.
    return { ...look, ...(type === 'OUTLINE' && level < 9 ? { outline: level } : {}), ...(list !== undefined && (this.lists[list][level]?.text ?? '') ? { list: { id: list, level } } : {}) };
  }

  section(node: Node): void {
    this.deleted = 0;
    this.paired = count(node, 'deleteBegin') === count(node, 'deleteEnd');
    const paras = all(node, 'p');
    const setup = paras.flatMap((para) => all(para, 'run')).map((run) => find(run, 'secPr')).find(Boolean);
    this.outline = setup?.attrs.outlineShapeIDRef ?? this.outline;
    const page = find(setup, 'pagePr');
    const margin = find(page, 'margin');
    const long = page?.attrs.landscape === 'NARROWLY';
    const [width, height] = [pt(page, 'width', 595), pt(page, 'height', 842)];
    const start = number(find(setup, 'startNum'), 'page');
    const edge = find(setup, 'pageBorderFill');
    const border = this.fills.get(edge?.attrs.borderFillIDRef ?? '')?.borders;
    const base: Section = {
      width: long ? height : width,
      height: long ? width : height,
      margin: {
        top: pt(margin, 'top') + pt(margin, 'header'),
        bottom: pt(margin, 'bottom') + pt(margin, 'footer'),
        left: pt(margin, 'left'),
        right: pt(margin, 'right'),
        header: pt(margin, 'top'),
        footer: pt(margin, 'bottom'),
        gutter: pt(margin, 'gutter'),
      },
      columns: { count: 1, gap: 0, line: false },
      joined: false,
      startPage: start || undefined,
      header: { main: [] },
      footer: { main: [] },
      border: border && Object.keys(border).length ? border : undefined,
      blocks: [],
    };
    const flow: Flow = { sections: [], blocks: [] };
    if (number(setup, 'masterPageCnt')) this.lose('바탕 페이지');
    const seen = all(paras[0], 'run').flatMap((run) => all(run, 'ctrl')).flatMap(nodes);
    let columns = columnsOf(seen.find(({ name }) => name === 'colPr'));
    const close = () => {
      if (!flow.blocks.length) return;
      flow.sections.push({ ...base, columns, joined: flow.sections.length > 0, startPage: flow.sections.length ? undefined : base.startPage, blocks: flow.blocks });
      flow.blocks = [];
    };
    for (const [i, para] of paras.entries()) {
      const next = i ? all(para, 'run').flatMap((run) => all(run, 'ctrl')).map((ctrl) => find(ctrl, 'colPr')).find(Boolean) : undefined;
      if (next) {
        const wanted = columnsOf(next);
        if (wanted.count !== columns.count) (close(), (columns = wanted));
      }
      flow.blocks.push(...this.para(para, i === 0));
    }
    close();
    if (!flow.sections.length) return;
    const fresh = seen.find(({ name, attrs }) => name === 'newNum' && attrs.numType === 'PAGE');
    if (fresh) flow.sections[0].startPage = number(fresh, 'num', 1);
    // 첫 페이지에만 감추기로 한 것
    const hiding = seen.find(({ name }) => name === 'pageHiding')?.attrs ?? {};
    const visible = find(setup, 'visibility')?.attrs ?? {};
    const hide = {
      header: hiding.hideHeader === '1' || visible.hideFirstHeader === '1',
      footer: hiding.hideFooter === '1' || visible.hideFirstFooter === '1',
      number: hiding.hidePageNum === '1' || visible.hideFirstPageNum === '1',
    };
    const running = { header: this.running('header', hide), footer: this.running('footer', hide) };
    for (const [i, section] of flow.sections.entries()) {
      for (const kind of ['header', 'footer'] as const) section[kind] = i ? { ...running[kind], first: undefined } : running[kind];
    }
    if (running.header.first || running.footer.first) {
      flow.sections[0].header.first ??= running.header.main;
      flow.sections[0].footer.first ??= running.footer.main;
    }
    this.sections.push(...flow.sections);
  }

  private running(kind: 'header' | 'footer', hide: { header: boolean; footer: boolean; number: boolean }): Running {
    const { number: count } = this.heads;
    const own = this.heads[kind];
    const where = count?.attrs.pos ?? 'NONE';
    const here = where.startsWith(kind === 'header' ? 'TOP' : 'BOTTOM');
    const make = (blocks: Block[], even: boolean, numbered: boolean): Block[] => {
      if (!here || !numbered) return blocks;
      const side = where.split('_')[1];
      const align = side === 'CENTER' ? 'center' : side === 'LEFT' || (side === 'INSIDE') !== even ? 'left' : 'right';
      const { look } = this.styles[0];
      const mark = count!.attrs.sideChar ?? '';
      const text = (text: string): Inline => ({ kind: 'text', text, look });
      const inside: Inline[] = [...(mark ? [text(`${mark} `)] : []), { kind: 'page', of: 'number', look }, ...(mark ? [text(` ${mark}`)] : [])];
      return [...blocks, { kind: 'para', style: 0, para: { align }, look, inside }];
    };
    const odd = own.ODD ?? own.BOTH ?? [];
    const even = own.EVEN ?? own.BOTH ?? [];
    const split = !!(own.ODD ?? own.EVEN) || (here && /SIDE$/.test(where));
    const hidden = hide[kind] || (hide.number && here);
    return {
      main: make(odd, false, true),
      ...(split ? { even: make(even, true, true) } : {}),
      ...(hidden ? { first: make(hide[kind] ? [] : odd, false, !hide.number) } : {}),
    };
  }

  /** 표는 Word 에서 문단 밖에 놓이므로, 글과 표가 섞인 문단은 나뉜다. */
  private para(node: Node, top = false): Block[] {
    const { attrs } = node;
    const para = this.paraLook(attrs.paraPrIDRef);
    const blocks: Block[] = [];
    let look: Look = this.looks.get(all(node, 'run')[0]?.attrs.charPrIDRef ?? '') ?? {};
    const style = this.styleAt.get(attrs.styleIDRef) ?? 0;
    const start = (): Para => ({ kind: 'para', style, para, look, inside: [] });
    let now = start();
    const table = (made: Block[]) => {
      if (now.inside.length) blocks.push(now);
      blocks.push(...made);
      now = start();
    };
    if (!top && attrs.pageBreak === '1') now.para = { ...para, newPage: true };
    if (!top && attrs.columnBreak === '1') now.inside.push({ kind: 'break', of: 'column' });
    const links: { url: string; inside: Inline[] }[] = [];
    const state = { marked: '' };
    if (!this.paired) this.deleted = 0;
    for (const run of all(node, 'run')) {
      look = this.looks.get(run.attrs.charPrIDRef) ?? {};
      const put = (...inside: Inline[]) => (links.at(-1)?.inside ?? now.inside).push(...inside);
      for (const each of nodes(run)) {
        if (each.name === 't') this.text(each, look, state, put);
        else if (each.name === 'tbl') {
          if (now.para.newPage) {
            // 표 앞에서 페이지를 나눈다.
            blocks.push({ ...start(), para: { newPage: true, line: { exact: 1 } }, look: { size: 1 } });
            now.para = para;
          }
          table(this.table(each, para.align));
        } else if (each.name === 'ctrl') for (const control of nodes(each)) this.control(control, look, put, links);
        else if (each.name !== 'secPr') this.object(each, look, put, (made) => table(made));
      }
    }
    for (const { inside } of links) now.inside.push(...inside); // 닫는 표시가 없는 링크
    if (now.inside.length || !blocks.length) blocks.push(now);
    return blocks;
  }

  private text(node: Node, base: Look, state: { marked: string }, put: (inline: Inline) => void): void {
    let text = '';
    const flush = () => {
      if (text) put({ kind: 'text', text, look: state.marked ? { ...base, fill: state.marked } : base });
      text = '';
    };
    for (const each of node.inside) {
      if (typeof each === 'string') {
        if (!this.deleted) text += each.replace(/[\r\n]/g, '');
        continue;
      }
      switch (each.name) {
        case 'tab':
          text += '\t';
          break;
        case 'lineBreak':
          text += '\n';
          break;
        case 'hyphen':
          text += '-';
          break;
        case 'nbSpace':
          text += '\u00a0';
          break;
        case 'fwSpace':
          text += '\u3000';
          break;
        case 'markpenBegin':
          flush();
          state.marked = color(each.attrs.beginColor ?? each.attrs.color) ?? '';
          break;
        case 'markpenEnd':
          flush();
          state.marked = '';
          break;
        case 'deleteBegin':
          this.deleted++;
          this.lose('고친 자취');
          break;
        case 'deleteEnd':
          this.deleted = Math.max(0, this.deleted - 1);
          break;
        case 'insertBegin':
        case 'insertEnd':
        case 'titleMark':
          break;
        default:
          this.lose('알 수 없는 글자');
      }
    }
    flush();
  }

  private control(node: Node, look: Look, put: (...inside: Inline[]) => void, links: { url: string; inside: Inline[] }[]): void {
    const { name, attrs } = node;
    switch (name) {
      case 'header':
      case 'footer': {
        const own = this.heads[name];
        const pages = attrs.applyPageType as keyof typeof own;
        // 모든 페이지에 넣으면 홀짝 페이지에 따로 넣은 것은 물러난다.
        this.heads[name] = pages === 'BOTH' ? { BOTH: this.list(node) } : { ...own, [pages]: this.list(node) };
        break;
      }
      case 'pageNum':
        this.heads.number = node;
        break;
      case 'footNote':
      case 'endNote':
        put({ kind: 'note', end: name === 'endNote', blocks: this.list(node), look });
        break;
      case 'autoNum':
        if (attrs.numType === 'FOOTNOTE' || attrs.numType === 'ENDNOTE') put({ kind: 'noteNumber', end: attrs.numType === 'ENDNOTE', look });
        else if (attrs.numType === 'PAGE' || attrs.numType === 'TOTAL_PAGE') put({ kind: 'page', of: attrs.numType === 'PAGE' ? 'number' : 'total', look });
        else {
          const { prefixChar = '', suffixChar = '' } = find(node, 'autoNumFormat')?.attrs ?? {};
          put({ kind: 'text', text: `${prefixChar}${attrs.num}${suffixChar}`, look });
        }
        break;
      case 'bookmark': {
        const own = `_${(attrs.name ?? '').replace(/[^\p{L}\p{N}]+/gu, '_')}`.slice(0, 40);
        if (!this.bookmarks.has(own)) put({ kind: 'bookmark', name: own });
        this.bookmarks.add(own);
        break;
      }
      case 'fieldBegin':
        if (attrs.type === 'MEMO') this.lose('메모');
        links.push({ url: attrs.type === 'HYPERLINK' ? urlOf(node) : '', inside: [] });
        if (attrs.type === 'HYPERLINK' && !links.at(-1)!.url) this.lose('파일이나 문서 안으로 가는 링크');
        break;
      case 'fieldEnd': {
        const link = links.pop();
        if (link?.url) put({ kind: 'link', url: link.url, inside: link.inside });
        else if (link) put(...link.inside);
        break;
      }
      case 'colPr':
      case 'newNum':
      case 'pageHiding':
      case 'pageNumCtrl':
        break;
      default:
        this.lose(({ hiddenComment: '숨은 설명', indexmark: '찾아보기 표시' } as Record<string, string>)[name] ?? '알 수 없는 표시');
    }
  }

  private list(node: Node): Block[] {
    return all(find(node, 'subList'), 'p').flatMap((para) => this.para(para));
  }

  private object(node: Node, look: Look, put: (...inside: Inline[]) => void, table: (blocks: Block[]) => void): void {
    const { name, attrs } = node;
    const caption = find(node, 'caption');
    const over = caption?.attrs.side === 'TOP';
    if (caption && over) table(this.list(caption));
    if (name === 'equation') put({ kind: 'math', xml: equation(textOf(find(node, 'script'))) });
    else if (name === 'compose') put({ kind: 'text', text: attrs.composeText ?? '', look });
    else if (name === 'dutmal') {
      const sub = textOf(find(node, 'subText'));
      put({ kind: 'text', text: textOf(find(node, 'mainText')) + (sub && `(${sub})`), look });
    } else if (/Btn$|^edit$|^comboBox$|^listBox$/.test(name)) {
      const mark = name === 'checkBtn' || name === 'radioBtn' ? (attrs.value === 'CHECKED' ? '☑ ' : '☐ ') : '';
      put({ kind: 'text', text: mark + (attrs.caption ?? textOf(find(node, 'text'))), look });
      this.lose('누르거나 고르는 칸');
    } else {
      const drawing = this.drawing(node);
      if (drawing) put({ kind: 'drawing', drawing, place: placeOf(node) });
    }
    if (caption && !over) table(this.list(caption));
  }

  private drawing(node: Node): Drawing | undefined {
    const { name } = node;
    const size = find(node, 'sz');
    const now = find(node, 'curSz');
    const whole = find(node, 'orgSz');
    // 묶음 안의 도형에는 sz 가 없다.
    const width = pt(size, 'width') || pt(now, 'width') || pt(whole, 'width');
    const height = pt(size, 'height') || pt(now, 'height') || pt(whole, 'height');
    const flip = find(node, 'flip')?.attrs;
    const frame = { width, height, turn: number(find(node, 'rotationInfo'), 'angle') || undefined, flipX: flip?.horizontal === '1', flipY: flip?.vertical === '1' };
    if (name === 'container') {
      const items = nodes(node).flatMap((each) => {
        const drawing = find(each, 'curSz') || find(each, 'orgSz') ? this.drawing(each) : undefined;
        const at = find(each, 'offset');
        return drawing ? [{ x: offset(at, 'x'), y: offset(at, 'y'), drawing }] : [];
      });
      return items.length ? { ...frame, kind: 'group', items } : undefined;
    }
    if (name === 'pic') {
      const image = this.pictures.get(find(node, 'img')?.attrs.binaryItemIDRef ?? '');
      if (!image) return this.lose('그림'), undefined;
      const cut = find(node, 'imgClip');
      const full = find(node, 'imgDim');
      const [w, h] = [number(full, 'dimwidth'), number(full, 'dimheight')];
      const crop = cut && w && h ? { left: number(cut, 'left') / w, right: 1 - number(cut, 'right') / w, top: number(cut, 'top') / h, bottom: 1 - number(cut, 'bottom') / h } : NONE;
      const some = Object.values(crop).some((part) => part > 0.001) && Object.values(crop).every((part) => part > -0.01 && part < 1);
      return { ...frame, ...image, kind: 'picture', crop: some ? crop : undefined };
    }
    const [scaleX, scaleY] = [width / (pt(whole, 'width') || width || 1), height / (pt(whole, 'height') || height || 1)];
    const point = (each: Node): [number, number] => [pt(each, 'x') * scaleX, pt(each, 'y') * scaleY];
    let form: Shape['form'];
    if (name === 'rect') form = number(node, 'ratio') > 0 ? 'roundRect' : 'rect';
    else if (name === 'ellipse') form = 'ellipse';
    else if (name === 'line' || name === 'connectLine') {
      const [from, to] = [find(node, 'startPt'), find(node, 'endPt')];
      form = 'line';
      if (from && to && pt(from, 'x') > pt(to, 'x')) frame.flipX = !frame.flipX;
      if (from && to && pt(from, 'y') > pt(to, 'y')) frame.flipY = !frame.flipY;
    } else if (name === 'polygon' || name === 'curve') {
      const points = name === 'polygon' ? all(node, 'pt').map(point) : all(node, 'seg').flatMap(({ attrs }, i): [number, number][] => [...(i ? [] : [[pt({ name: '', attrs, inside: [] }, 'x1') * scaleX, pt({ name: '', attrs, inside: [] }, 'y1') * scaleY] as [number, number]]), [(Number(attrs.x2) / 100) * scaleX, (Number(attrs.y2) / 100) * scaleY]]);
      if (points.length < 2) return this.lose('도형'), undefined;
      const [first, last] = [points[0], points.at(-1)!];
      form = { points, closed: Math.hypot(first[0] - last[0], first[1] - last[1]) < 1 };
      if (name === 'curve') this.lose('굽은 선');
    } else {
      this.lose(({ chart: '차트', ole: '다른 프로그램에서 넣은 개체', video: '동영상', textart: '글맵시', arc: '호' } as Record<string, string>)[name] ?? '알 수 없는 개체');
      return undefined;
    }
    const text = find(node, 'drawText');
    const pen = find(node, 'lineShape');
    const style = LINES[pen?.attrs.style ?? ''];
    return {
      ...frame,
      kind: 'shape',
      form,
      line: style ? { style, width: Math.max(0.25, pt(pen, 'width')), color: color(pen!.attrs.color) ?? '000000' } : undefined,
      fill: brush(node),
      blocks: text && this.list(text),
      inset: text && sides(find(text, 'textMargin')),
      valign: VALIGNS[find(text, 'subList')?.attrs.vertAlign ?? ''],
    };
  }

  private table(node: Node, beside: ParaLook['align']): Block[] {
    const place = find(node, 'pos');
    const align = place?.attrs.treatAsChar === '1' ? beside : ALIGNS[place?.attrs.horzAlign ?? ''];
    const margin = sides(find(node, 'inMargin'));
    const zones = all(find(node, 'cellzoneList'), 'cellzone').map(({ attrs }) => attrs);
    const count = Math.max(1, number(node, 'rowCnt'), all(node, 'tr').length);
    const cells = all(node, 'tr').flatMap((row) => all(row, 'tc')).map((cell) => {
      const at = find(cell, 'cellAddr');
      const span = find(cell, 'cellSpan');
      const size = find(cell, 'cellSz');
      return { node: cell, row: number(at, 'rowAddr'), column: number(at, 'colAddr'), down: Math.max(1, number(span, 'rowSpan', 1)), across: Math.max(1, number(span, 'colSpan', 1)), width: pt(size, 'width'), height: pt(size, 'height') };
    });
    const wide = Math.max(1, ...cells.map(({ column, across }) => column + across));
    const columns = widths(cells, wide, pt(find(node, 'sz'), 'width'));
    // 어느 칸이 그 자리를 차지하는지
    const taken = Array.from({ length: count }, () => new Array<(typeof cells)[number] | undefined>(wide));
    for (const cell of cells) for (let row = cell.row; row < Math.min(count, cell.row + cell.down); row++) taken[row].fill(cell, cell.column, cell.column + cell.across);
    const rows = taken.map((places, row): Row => {
      const made: Cell[] = [];
      for (let column = 0; column < wide; ) {
        const cell = places[column];
        if (!cell) {
          made.push({ span: 1, borders: {}, blocks: [] });
          column++;
          continue;
        }
        const first = cell.row === row;
        let span = 1;
        while (column + span < wide && places[column + span] === cell) span++;
        made.push({ ...this.cell(cell.node, zones, cell.row, cell.column, first, cell.width, margin), span, merge: cell.down > 1 ? (first ? 'start' : 'more') : undefined });
        column += span;
      }
      const own = cells.filter((cell) => cell.row === row);
      return {
        height: Math.max(0, ...own.filter(({ down }) => down === 1).map(({ height }) => height)),
        header: node.attrs.repeatHeader === '1' && own.length > 0 && own.every(({ node }) => node.attrs.header === '1'),
        cells: made,
      };
    });
    // 페이지마다 되풀이하는 줄은 맨 위에서부터 이어져야 한다.
    for (const [i, row] of rows.entries()) row.header &&= i === 0 || rows[i - 1].header;
    const table: Table = { kind: 'table', align: align === 'center' || align === 'right' ? align : undefined, columns, rows, margin, whole: node.attrs.pageBreak !== 'CELL' };
    const caption = find(node, 'caption');
    const words = caption ? this.list(caption) : [];
    return caption?.attrs.side === 'TOP' ? [...words, table] : [table, ...words];
  }

  private cell(node: Node, zones: Record<string, string>[], row: number, column: number, first: boolean, width: number, inner: Sides): Omit<Cell, 'span'> {
    const own = this.fills.get(node.attrs.borderFillIDRef);
    let fill = own?.color;
    for (const zone of zones) {
      // 여러 칸에 한꺼번에 칠한 바탕
      if (row >= Number(zone.startRowAddr) && row <= Number(zone.endRowAddr) && column >= Number(zone.startColAddr) && column <= Number(zone.endColAddr)) fill ??= this.fills.get(zone.borderFillIDRef)?.color;
    }
    const margin = node.attrs.hasMargin === '1' ? sides(find(node, 'cellMargin')) : undefined;
    const blocks = first ? this.list(node) : [];
    // 한글은 칸의 마지막 줄 아래에 줄 간격을 두지 않는다. 그대로 옮기면 한 줄짜리 칸이 모두 높아진다.
    const last = blocks.at(-1);
    const { left, right } = margin ?? inner;
    if (last?.kind === 'para' && last.para.line && 'times' in last.para.line && last.para.line.times > 1 && lengthOf(last) < width - left - right) last.para = { ...last.para, line: undefined };
    return { borders: own?.borders ?? {}, fill, margin, valign: VALIGNS[find(node, 'subList')?.attrs.vertAlign ?? ''], blocks };
  }
}

/** 한 줄로 적었을 때의 길이를 어림한다. */
function lengthOf({ para, inside, look }: Para): number {
  let length = (para.left ?? 0) + (para.right ?? 0) + (para.first ?? 0);
  for (const each of inside) {
    if (each.kind !== 'text' || each.text.includes('\n')) return Infinity;
    const { size = 10, stretch = 100, spacing = 0 } = each.look ?? look;
    for (const c of each.text) length += (size * (c > '\u00ff' ? 1 : 0.55) * stretch) / 100 + spacing;
  }
  return length;
}

/** 칸 너비는 칸마다 적혀 있다. 합쳐진 칸만 있는 열은 남은 너비를 나눠 갖는다. */
function widths(cells: { column: number; across: number; width: number }[], count: number, total: number): number[] {
  const known = new Array<number | undefined>(count);
  for (const { column, across, width } of [...cells].sort((a, b) => a.across - b.across)) {
    const own = Array.from({ length: across }, (_, i) => column + i);
    const open = own.filter((at) => known[at] === undefined);
    if (!open.length) continue;
    const rest = width - own.reduce((sum, at) => sum + (known[at] ?? 0), 0);
    for (const at of open) known[at] = Math.max(1, rest / open.length);
  }
  const missing = known.filter((width) => width === undefined).length;
  const rest = Math.max(missing, total - known.reduce<number>((sum, width) => sum + (width ?? 0), 0));
  return Array.from(known, (width) => width ?? rest / missing);
}

function columnsOf(node: Node | undefined): Section['columns'] {
  const count = Math.max(1, number(node, 'colCount', 1));
  return { count, gap: pt(node, 'sameGap') || (count > 1 ? pt(all(node, 'colSz')[0], 'gap') : 0), line: !!LINES[find(node, 'colLine')?.attrs.type ?? ''] };
}

function placeOf(node: Node): Place | undefined {
  const at = find(node, 'pos')?.attrs;
  if (!at || at.treatAsChar === '1') return undefined;
  const from = (name: string) => (name === 'PAPER' ? 'page' : name === 'PAGE' ? 'margin' : undefined);
  const spot = (axis: 'horz' | 'vert') => {
    const align = at[`${axis}Align`];
    const away = offset(find(node, 'pos'), `${axis}Offset`);
    const start = align === 'LEFT' || align === 'TOP';
    return start || away ? { at: away } : { align: align.toLowerCase() };
  };
  const wraps: Record<string, Place['wrap']> = { SQUARE: 'square', TIGHT: 'square', THROUGH: 'square', TOP_AND_BOTTOM: 'topAndBottom', BEHIND_TEXT: 'behind', IN_FRONT_OF_TEXT: 'front' };
  return { x: { from: from(at.horzRelTo) ?? 'column', ...spot('horz') }, y: { from: from(at.vertRelTo) ?? 'paragraph', ...spot('vert') }, wrap: wraps[node.attrs.textWrap] ?? 'square' };
}

const brush = (node: Node): string | undefined => color(find(node, 'fillBrush', 'winBrush')?.attrs.faceColor) ?? color(find(node, 'fillBrush', 'gradation', 'color')?.attrs.value);

function fillOf(node: Node): Fill {
  const borders: Borders = {};
  for (const side of ['top', 'right', 'bottom', 'left'] as const) {
    const made = line(find(node, `${side}Border`));
    if (made) borders[side] = made;
  }
  const cross = line(find(node, 'diagonal')) ?? { style: 'single', width: 0.3, color: '000000' };
  if ((find(node, 'backSlash')?.attrs.type ?? 'NONE') !== 'NONE') borders.down = cross;
  if ((find(node, 'slash')?.attrs.type ?? 'NONE') !== 'NONE') borders.up = cross;
  return { borders, color: brush(node) };
}

function lookOf(node: Node, fonts: Map<string, Map<string, string>>): Look {
  const { attrs } = node;
  const korean = (name: string, otherwise: number) => number(find(node, name), 'hangul', otherwise);
  const face = (lang: string) => fonts.get(lang)?.get(find(node, 'fontRef')?.attrs[lang.toLowerCase()] ?? '');
  const size = ((number(node, 'height', 1000) / 100) * korean('relSz', 100)) / 100;
  const under = find(node, 'underline')?.attrs ?? {};
  const strike = find(node, 'strikeout')?.attrs.shape ?? 'NONE';
  return {
    hangul: face('HANGUL'),
    latin: face('LATIN'),
    size,
    bold: !!find(node, 'bold'),
    italic: !!find(node, 'italic'),
    underline: under.type === 'BOTTOM' ? (UNDERLINES[under.shape] ?? 'single') : undefined,
    // '3D' 는 취소선이 없다는 뜻으로도 적힌다.
    strike: under.type === 'CENTER' || !!LINES[strike],
    color: color(attrs.textColor),
    fill: color(attrs.shadeColor),
    raise: find(node, 'supscript') ? 'superscript' : find(node, 'subscript') ? 'subscript' : undefined,
    lift: (-korean('offset', 0) * size) / 100,
    stretch: korean('ratio', 100),
    spacing: (korean('spacing', 0) * size) / 100,
  };
}

function levelOf(node: Node): Level {
  const { numFormat = '', level = '1', start = '1' } = node.attrs;
  const own = Number(level);
  const text = textOf(node)
    .replace(/\^n/g, `%${own}`)
    .replace(/\^N/g, Array.from({ length: own }, (_, i) => `%${i + 1}`).join('.'))
    .replace(/\^(\d+)/g, '%$1');
  return { format: NUMBERS[numFormat] ?? 'decimal', text, start: Number(start) || 1 };
}

function tabsOf(node: Node): ParaLook['tabs'] {
  const fresh = find(node, 'switch', 'case');
  const items = all(fresh ?? find(node, 'switch', 'default') ?? node, 'tabItem');
  const aligns: Record<string, 'left' | 'right' | 'center' | 'decimal'> = { LEFT: 'left', RIGHT: 'right', CENTER: 'center', DECIMAL: 'decimal' };
  return items.map((item) => ({ at: pt(item, 'pos') * (fresh ? 1 : 0.5), align: aligns[item.attrs.type] ?? 'left', leader: (item.attrs.leader ?? 'NONE') !== 'NONE' }));
}

/** 링크의 주소. 문서 안이나 PC 안의 파일을 가리키는 것은 옮기지 않는다. */
const count = (node: Node, name: string): number => nodes(node).reduce((sum, each) => sum + (each.name === name ? 1 : 0) + count(each, name), 0);

function urlOf(node: Node): string {
  const words = nodes(find(node, 'parameters')).map(textOf);
  return words.map((text) => text.replace(/\\(.)/g, '$1').match(/(?:https?:\/\/|mailto:)[^\s;"]+/i)?.[0]).find(Boolean) ?? '';
}
