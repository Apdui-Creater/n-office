import JSZip from 'jszip';
import { DocumentError } from '../errors.ts';
import { attribute, TAG } from '../hwp/package.ts';
import { escape, plain } from '../word/xml.ts';

/** 새 발표 파일에 넣을 슬라이드 하나 */
export interface Pick {
  /** 몇 번째 원본인가 */
  source: number;
  /** 원본에서 몇 번째 슬라이드인가. 0부터 */
  index: number;
}

/** 새 파일에서 달라질 수 있는 것 */
export type Change = 'size' | 'sections' | 'shows' | 'comments' | 'links' | 'missing';

interface Link {
  id: string;
  type: string;
  /** 꾸러미 안의 자리. 밖을 가리키면 적힌 그대로 */
  target: string;
  outside: boolean;
}

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
/** 두 슬라이드가 함께 쓸 수 없어, 같은 슬라이드를 또 넣으면 따로 만드는 것 */
const OWNED = /\/(charts|diagrams|embeddings|drawings|activeX|ctrlProps|tags)\//i;
/** 첫 슬라이드의 그림과, 만들 때의 화면 상태, 서명은 새 파일과 맞지 않는다. 수정 이력에는 고친 사람과 뺀 슬라이드가 적혀 있다. 매크로는 PPTX 에 담을 수 없다. */
const LEFT_OUT = ['thumbnail', 'viewProps', 'origin', 'vbaProject', 'slide', 'changesInfo', 'revisionInfo'];

const kind = (type: string): string => type.slice(type.lastIndexOf('/') + 1);
const folderOf = (path: string): string => path.slice(0, path.lastIndexOf('/') + 1);
const extensionOf = (path: string): string => path.slice(path.lastIndexOf('.') + 1).toLowerCase();
const linksPath = (path: string): string => `${folderOf(path)}_rels/${path.slice(folderOf(path).length)}.rels`;
const tags = (xml: string, name: string): string[] => [...xml.matchAll(TAG)].map(([tag]) => tag).filter((tag) => new RegExp(`^<(?:[\\w.-]+:)?${name}[\\s/>]`).test(tag));
/** 이름공간이 붙은 r:id. 그냥 id 와 다르다. */
const linkOf = (tag: string): string | undefined => tag.match(/\s[\w.-]+:id="([^"]*)"/)?.[1];
const wholes = (xml: string, name: string): RegExpMatchArray[] => [...xml.matchAll(new RegExp(`<((?:[\\w.-]+:)?${name})(?=[\\s/>])(?:[^>"']|"[^"]*"|'[^']*')*?(?:/>|>[\\s\\S]*?</\\1>)`, 'g'))];
const without = (xml: string, name: string): string => wholes(xml, name).reduce((text, [whole]) => text.replace(whole, () => ''), xml);

/** `from` 에서 보는 자리. 절대 자리를 읽지 못하는 프로그램이 있을 수 있어 원본들처럼 적는다. */
function relative(from: string, target: string): string {
  const here = folderOf(from).split('/').filter(Boolean);
  const there = target.split('/');
  let same = 0;
  while (same < here.length && same < there.length - 1 && here[same] === there[same]) same++;
  return [...here.slice(same).map(() => '..'), ...there.slice(same)].join('/');
}

function resolve(from: string, target: string): string {
  const parts = target.startsWith('/') ? [] : folderOf(from).split('/').filter(Boolean);
  for (const part of target.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

/** 풀어 놓은 발표 파일 하나 */
export class Deck {
  readonly slides: { id: number; path: string }[] = [];
  main = '';
  xml = '';
  private zip: JSZip;
  private paths: Map<string, string>;
  private defaults = new Map<string, string>();
  private overrides = new Map<string, string>();
  private known = new Map<string, Link[]>();
  /** 없는 파일을 가리키는 부품 */
  readonly broken = new Set<string>();

  private constructor(zip: JSZip) {
    this.zip = zip;
    // 이름의 대소문자가 다르게 적힌 파일이 있다.
    this.paths = new Map(Object.keys(zip.files).map((path) => [path.toLowerCase(), path]));
  }

  static async open(data: ArrayBuffer | Uint8Array): Promise<Deck> {
    const deck = new Deck(await JSZip.loadAsync(data));
    const types = await deck.text('[Content_Types].xml');
    for (const tag of tags(types, 'Default')) deck.defaults.set(attribute(tag, 'Extension')!.toLowerCase(), attribute(tag, 'ContentType')!);
    for (const tag of tags(types, 'Override')) deck.overrides.set(plain(attribute(tag, 'PartName')!).slice(1).toLowerCase(), attribute(tag, 'ContentType')!);
    deck.main = (await deck.links('')).find(({ type }) => kind(type) === 'officeDocument')?.target ?? 'ppt/presentation.xml';
    deck.xml = await deck.text(deck.main);
    if (tags(deck.xml, 'modifyVerifier').length) throw new DocumentError('수정하지 못하게 암호를 건 발표 파일이라 다루지 않음', '');
    const links = new Map((await deck.links(deck.main)).map((link) => [link.id, link.target]));
    for (const tag of tags(deck.xml, 'sldId')) {
      const link = linkOf(tag);
      if (!link) continue; // 구역에 적힌 차례
      const path = links.get(link);
      if (!path) throw new DocumentError('빠진 슬라이드가 있는 파일이라 다루지 않음', '');
      deck.slides.push({ id: Number(attribute(tag, 'id')), path });
    }
    return deck;
  }

  has(path: string): boolean {
    return this.paths.has(path.toLowerCase());
  }

  /** 압축 안에는 한글로, 가리키는 데에는 %로 적은 파일이 있다. */
  private spelled(path: string): string {
    if (this.has(path) || !path.includes('%')) return path;
    try {
      const plain = decodeURIComponent(path);
      return this.has(plain) ? plain : path;
    } catch {
      return path;
    }
  }

  bytes(path: string): Promise<Uint8Array> {
    const file = this.zip.file(this.paths.get(path.toLowerCase()) ?? path);
    if (!file) throw new Error(`${path} 가 없는 발표 파일`);
    return file.async('uint8array');
  }

  async text(path: string): Promise<string> {
    const data = await this.bytes(path);
    return new TextDecoder(data[0] === 0xff && data[1] === 0xfe ? 'utf-16le' : data[0] === 0xfe && data[1] === 0xff ? 'utf-16be' : 'utf-8').decode(data);
  }

  typeOf(path: string): string {
    return this.overrides.get(path.toLowerCase()) ?? this.defaults.get(extensionOf(path)) ?? 'application/octet-stream';
  }

  /** 꾸러미에 든 부품 가운데 그 종류의 수 */
  count(type: string): number {
    return [...this.paths.values()].filter((path) => this.typeOf(path).endsWith(`.${type}+xml`)).length;
  }

  /** 그 부품이 가리키는 것. 없는 파일을 가리키는 것은 뺀다. */
  async links(path: string): Promise<Link[]> {
    let found = this.known.get(path);
    if (!found) {
      const at = linksPath(path);
      const xml = this.has(at) ? await this.text(at) : '';
      found = tags(xml, 'Relationship')
        .map((tag) => {
          const outside = attribute(tag, 'TargetMode') === 'External';
          const target = plain(attribute(tag, 'Target') ?? '');
          return { id: attribute(tag, 'Id')!, type: attribute(tag, 'Type')!, target: outside ? target : this.spelled(resolve(path, target)), outside };
        })
        .filter(({ target, outside }) => {
          const there = outside || this.has(target);
          if (!there) this.broken.add(path);
          return there;
        });
      this.known.set(path, found);
    }
    return found;
  }

  async linkTo(path: string, wanted: string): Promise<string | undefined> {
    return (await this.links(path)).find(({ type, outside }) => !outside && kind(type) === wanted)?.target;
  }
}

/** 새 파일에 부품을 모은다. 첫 슬라이드가 든 원본을 틀로 쓰고, 다른 원본의 것은 이름을 바꿔 옮긴다. */
class Builder {
  readonly changes = new Set<Change>();
  private parts = new Map<string, { data: Uint8Array | string; type: string; links: Link[] }>();
  private moved = new Map<Deck, Map<string, string>>();
  private slides = new Map<Deck, Map<string, string>>();
  /** 새로 들어온 슬라이드 마스터 */
  private masters: string[] = [];
  private lastId = 0x80000000;
  private taken = new Set<string>();
  private base: Deck;

  constructor(base: Deck) {
    this.base = base;
  }

  private name(path: string): string {
    const [, stem, , extension] = path.match(/^(.*?)(\d*)(\.[^./]*)?$/)!;
    for (let n = 1; ; n++) {
      const made = `${stem}${n}${extension ?? ''}`;
      if (this.taken.has(made.toLowerCase()) || this.base.has(made)) continue;
      this.taken.add(made.toLowerCase());
      return made;
    }
  }

  private put(path: string, data: Uint8Array | string, type: string, links: Link[] = []): void {
    this.taken.add(path.toLowerCase());
    this.parts.set(path, { data, type, links });
  }

  /** 부품과, 그것이 가리키는 부품을 모두 옮긴다. */
  private async move(deck: Deck, path: string, copied?: Map<string, string>): Promise<string> {
    let moved = this.moved.get(deck);
    if (!moved) this.moved.set(deck, (moved = new Map()));
    const before = copied?.get(path) ?? (copied && OWNED.test(path) ? undefined : moved.get(path));
    if (before) return before;
    const to = deck === this.base && !moved.has(path) ? path : this.name(path);
    if (moved.has(path)) moved = copied!;
    moved.set(path, to);
    this.taken.add(to.toLowerCase());
    const xml = /[+/]xml$/.test(deck.typeOf(path));
    let data: Uint8Array | string = xml ? await deck.text(path) : await deck.bytes(path);
    const links: Link[] = [];
    for (const link of await deck.links(path)) {
      const what = kind(link.type);
      if (link.outside) links.push(link);
      else if (what === 'slide') {
        // 마스터나 레이아웃, SmartArt 에 든 "목차로" 같은 단추. 따라가면 뺀 슬라이드가 새 파일에 남는다.
        const target = this.slides.get(deck)?.get(link.target);
        if (target) links.push({ ...link, target });
        else if (typeof data === 'string') data = this.unlink(data, link.id);
      } else if (what !== 'notesSlide') links.push({ ...link, target: await this.move(deck, link.target, copied) });
    }
    if (typeof data === 'string' && tags(data, 'sldMaster').length && deck !== this.base) {
      this.masters.push(to);
      // 마스터와 레이아웃의 번호는 파일 전체에서 겹치지 않아야 한다.
      for (const tag of tags(data, 'sldLayoutId')) data = data.replace(tag, () => tag.replace(/(\sid=")\d+"/, (_, head) => `${head}${this.id()}"`));
    }
    if (deck.broken.has(path)) this.changes.add('missing');
    this.put(to, data, deck.typeOf(path), links);
    return to;
  }

  /** 갈 슬라이드가 빠진 단추는 모양만 남긴다. */
  private unlink(xml: string, id: string): string {
    this.changes.add('links');
    return wholes(xml, 'hlink(?:Click|Hover|MouseOver)').reduce((text, [whole]) => (linkOf(whole.match(TAG)![0]) === id ? text.replace(whole, () => '') : text), xml);
  }

  private id(): number {
    return ++this.lastId;
  }

  async build(decks: Deck[], picks: Pick[]): Promise<Uint8Array<ArrayBuffer>> {
    const { base } = this;
    this.lastId = Math.max(0x80000000, ...(await this.numbers()));
    const placed = picks.map(({ source, index }) => {
      const deck = decks[source];
      const from = deck.slides[index].path;
      let own = this.slides.get(deck);
      if (!own) this.slides.set(deck, (own = new Map()));
      const again = own.has(from);
      const to = deck === base && !again ? from : this.name(from);
      if (!again) own.set(from, to);
      return { deck, index, from, to, again };
    });
    const links: Link[] = [];
    for (const link of await base.links(base.main)) {
      if (LEFT_OUT.includes(kind(link.type))) continue;
      links.push({ ...link, target: link.outside ? link.target : await this.move(base, link.target) });
    }
    let notes = await base.linkTo(base.main, 'notesMaster');
    const link = (type: string, target: string): string => {
      const used = new Set(links.map(({ id }) => id));
      let n = 1;
      while (used.has(`rId${n}`)) n++;
      links.push({ id: `rId${n}`, type: `${OFFICE}/${type}`, target, outside: false });
      return `rId${n}`;
    };

    const ids = new Set<number>();
    const list: string[] = [];
    let newNotes = '';
    for (const slide of placed) {
      if (!notes) {
        const page = await slide.deck.linkTo(slide.from, 'notesSlide');
        const master = page && (await slide.deck.linkTo(page, 'notesMaster'));
        if (master) newNotes = notes = await this.move(slide.deck, master);
      }
      await this.slide(slide, notes);
      let { id } = slide.deck.slides[slide.index];
      if (slide.deck !== base || slide.again || ids.has(id)) for (id = 256; ids.has(id) || base.slides.some((each) => each.id === id); ) id++;
      ids.add(id);
      list.push(`<p:sldId id="${id}" r:id="${link('slide', slide.to)}"/>`);
    }

    let xml = this.outline(base.xml);
    const [tag] = tags(xml, 'presentation');
    // 새로 적는 마디에 쓸 이름공간이 다른 이름으로 적혀 있을 수 있다.
    const p = tag.match(/^<(?:([\w.-]+):)?/)![1];
    const r = tag.match(new RegExp(`xmlns:([\\w.-]+)="${OFFICE.replaceAll('.', '\\.')}"`))?.[1] ?? 'r';
    const written = (text: string) => text.replaceAll('<p:', p ? `<${p}:` : '<').replaceAll('</p:', p ? `</${p}:` : '</').replaceAll(' r:id=', ` ${r}:id=`);
    const [slides] = wholes(xml, 'sldIdLst');
    xml = xml.replace(slides[0], () => written(`<p:sldIdLst>${list.join('')}</p:sldIdLst>`));
    if (this.masters.length || newNotes) {
      const added = this.masters.map((path) => `<p:sldMasterId id="${this.id()}" r:id="${link('slideMaster', path)}"/>`).join('');
      const [masters] = wholes(xml, 'sldMasterIdLst');
      const extra = newNotes ? `<p:notesMasterIdLst><p:notesMasterId r:id="${link('notesMaster', newNotes)}"/></p:notesMasterIdLst>` : '';
      xml = xml.replace(masters[0], () => masters[0].replace(/<\/[^>]*>$/, (end) => written(added) + end) + written(extra));
    }
    await this.tables(placed.map(({ deck }) => deck), links);
    // 매크로 파일, 쇼 전용 파일, 서식 파일도 보통 발표 파일로 저장한다.
    const type = base.typeOf(base.main).replace(/^application\/vnd\.(?:ms-powerpoint|openxmlformats).*main\+xml$/, 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml');
    this.put(base.main, xml, type, links);

    const roots: Link[] = [];
    for (const root of await base.links('')) {
      if (LEFT_OUT.includes(kind(root.type))) continue;
      const target = kind(root.type) === 'officeDocument' ? base.main : root.outside ? root.target : await this.move(base, root.target);
      roots.push({ ...root, target });
    }
    this.settle(picks.length);
    return this.zip(roots);
  }

  /** 틀이 되는 파일에서 이미 쓴 마스터와 레이아웃의 번호 */
  private async numbers(): Promise<number[]> {
    const { base } = this;
    const found = tags(base.xml, 'sldMasterId').map((tag) => Number(attribute(tag, 'id')));
    for (const { type, target } of await base.links(base.main)) {
      if (kind(type) === 'slideMaster') found.push(...tags(await base.text(target), 'sldLayoutId').map((tag) => Number(attribute(tag, 'id'))));
    }
    return found.filter((id) => Number.isFinite(id));
  }

  private async slide({ deck, from, to, again }: { deck: Deck; from: string; to: string; again: boolean }, notes: string | undefined): Promise<void> {
    let xml = await deck.text(from);
    const links: Link[] = [];
    const copied = again ? new Map<string, string>() : undefined;
    for (const link of await deck.links(from)) {
      const what = kind(link.type);
      if (link.outside) links.push(link);
      else if (what === 'slide') {
        // 다른 슬라이드로 가는 단추. 그 슬라이드가 빠졌으면 단추의 연결만 푼다.
        const target = this.slides.get(deck)!.get(link.target);
        if (target) links.push({ ...link, target });
        else xml = this.unlink(xml, link.id);
      } else if (what === 'notesSlide') links.push({ ...link, target: await this.note(deck, link.target, to, notes, again) });
      else if (/comments?$/i.test(what)) {
        // 메모를 쓴 사람의 목록은 틀이 되는 파일의 것뿐이다.
        if (deck === this.base && !again) links.push({ ...link, target: await this.move(deck, link.target) });
        else this.changes.add('comments');
      } else links.push({ ...link, target: await this.move(deck, link.target, copied) });
    }
    if (deck.broken.has(from)) this.changes.add('missing');
    this.put(to, xml, deck.typeOf(from), links);
  }

  /** 노트는 제 슬라이드를 되가리키고, 노트 마스터는 파일에 하나뿐이다. */
  private async note(deck: Deck, from: string, slide: string, master: string | undefined, again: boolean): Promise<string> {
    const to = deck === this.base && !again ? from : this.name(from);
    const links: Link[] = [];
    for (const link of await deck.links(from)) {
      const what = kind(link.type);
      if (what === 'slide') links.push({ ...link, target: slide });
      else if (what === 'notesMaster' && master) links.push({ ...link, target: master });
      else links.push({ ...link, target: link.outside ? link.target : await this.move(deck, link.target) });
    }
    this.put(to, await deck.text(from), deck.typeOf(from), links);
    return to;
  }

  /** 슬라이드의 차례를 적은 다른 목록. 빠진 슬라이드를 가리키면 파일이 열리지 않는다. */
  private outline(xml: string): string {
    if (tags(xml, 'custShow').length) this.changes.add('shows');
    xml = without(xml, 'custShowLst');
    if (tags(xml, 'sectionLst').length) this.changes.add('sections');
    xml = without(xml, 'sectionLst');
    for (const name of ['ext', 'extLst']) xml = xml.replace(new RegExp(`<((?:[\\w.-]+:)?${name})(?:\\s[^>]*)?>\\s*</\\1>`, 'g'), '');
    return xml;
  }

  /** 다른 원본의 표가 쓰는 모양을 틀의 목록에 보탠다. */
  private async tables(decks: Deck[], links: Link[]): Promise<void> {
    for (const deck of new Set(decks)) {
      if (deck === this.base) continue;
      const from = await deck.linkTo(deck.main, 'tableStyles');
      if (!from) continue;
      const own = links.find(({ type }) => kind(type) === 'tableStyles');
      if (!own) {
        links.push({ id: 'tableStyles', type: `${OFFICE}/tableStyles`, target: await this.move(deck, from), outside: false });
        continue;
      }
      const part = this.parts.get(own.target)!;
      const known = part.data as string;
      const added = wholes(await deck.text(from), 'tblStyle').filter(([whole]) => !known.includes(attribute(whole.match(TAG)![0], 'styleId')!)).map(([whole]) => whole);
      if (!added.length) continue;
      const [list] = tags(known, 'tblStyleLst');
      part.data = list.endsWith('/>') ? known.replace(list, () => `${list.slice(0, -2)}>${added.join('')}</${list.match(/^<([^\s/>]+)/)![1]}>`) : known.replace(/<\/(?:[\w.-]+:)?tblStyleLst\s*>/, (end) => added.join('') + end);
    }
  }

  /** 문서 정보에 적힌 슬라이드 제목은 뺀 슬라이드의 것도 있고, 발표할 범위는 바뀐 차례와 맞지 않는다. */
  private settle(count: number): void {
    for (const part of this.parts.values()) {
      if (typeof part.data !== 'string') continue;
      if (part.type.endsWith('extended-properties+xml')) {
        for (const name of ['TitlesOfParts', 'HeadingPairs', 'Words', 'Paragraphs', 'Notes', 'HiddenSlides']) part.data = without(part.data, name);
        part.data = part.data.replace(/(<(?:[\w.-]+:)?Slides>)\d+/, (_, head) => `${head}${count}`);
      } else if (part.type.endsWith('presProps+xml')) {
        for (const name of ['sldRg', 'custShow']) {
          const found: RegExpMatchArray[] = wholes(part.data, name);
          for (const [whole, tag] of found) part.data = part.data.replace(whole, () => `<${tag.replace(name, 'sldAll')}/>`);
        }
      }
    }
  }

  private async zip(roots: Link[]): Promise<Uint8Array<ArrayBuffer>> {
    const zip = new JSZip();
    const defaults = new Map([['rels', `application/vnd.openxmlformats-package.relationships+xml`], ['xml', 'application/xml']]);
    const overrides: string[] = [];
    const write = (path: string, links: Link[]) => {
      if (!links.length) return;
      const lines = links.map(({ id, type, target, outside }) => `<Relationship Id="${id}" Type="${type}" Target="${escape(outside ? target : relative(path, target))}"${outside ? ' TargetMode="External"' : ''}/>`);
      zip.file(linksPath(path), `${HEAD}<Relationships xmlns="${PACKAGE}/relationships">${lines.join('')}</Relationships>`);
    };
    for (const [path, { type }] of this.parts) {
      const extension = extensionOf(path);
      if (!defaults.has(extension) && !type.endsWith('xml')) defaults.set(extension, type);
      if (defaults.get(extension) !== type) overrides.push(`<Override PartName="/${escape(path)}" ContentType="${type}"/>`);
    }
    const list = [...defaults].map(([extension, type]) => `<Default Extension="${extension}" ContentType="${type}"/>`);
    zip.file('[Content_Types].xml', `${HEAD}<Types xmlns="${PACKAGE}/content-types">${list.join('')}${overrides.join('')}</Types>`);
    write('', roots);
    for (const [path, { data, links }] of this.parts) {
      // 글은 UTF-8 로 다시 적는다.
      zip.file(path, typeof data === 'string' ? data.replace(/^(<\?xml[^>]*encoding=)(["'])(?!utf-8)[^"']*\2/i, '$1"UTF-8"') : data, { compression: /^(jpe?g|png|gif|mp4|m4a|mp3|wmv)$/.test(extensionOf(path)) ? 'STORE' : 'DEFLATE' });
      write(path, links);
    }
    return new Uint8Array(await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' }));
  }
}

const wordsIn = (xml: string): string => wholes(xml, 't').map(([whole]) => whole.replace(/<[^>]*>/g, '')).join('\n');
const sizeOf = (deck: Deck): string => ['cx', 'cy'].map((name) => attribute(tags(deck.xml, 'sldSz')[0] ?? '', name)).join('x');

/** 고른 슬라이드만 그 차례대로 담은 발표 파일을 만든다. 슬라이드의 내용은 다시 쓰지 않고 그대로 옮긴다. */
export async function buildDeck(decks: Deck[], picks: Pick[]): Promise<{ data: Uint8Array<ArrayBuffer>; changes: Change[] }> {
  const base = decks[picks[0].source];
  const builder = new Builder(base);
  const data = await builder.build(decks, picks);
  if (picks.some(({ source }) => sizeOf(decks[source]) !== sizeOf(base))) builder.changes.add('size');
  await verify(data, decks, picks);
  return { data, changes: [...builder.changes] };
}

/** 저장하기 전에 다시 열어, 글이 원본과 같고 가리키는 것이 모두 있는지 본다. */
async function verify(data: Uint8Array, decks: Deck[], picks: Pick[]): Promise<void> {
  const wrong = () => new DocumentError('만든 파일이 원본과 달라 저장하지 않음', '');
  const made = await Deck.open(data);
  // 고르지 않은 슬라이드나 그 노트가 어디로든 딸려 왔으면 저장하지 않는다.
  if (made.slides.length !== picks.length || made.count('slide') !== picks.length || made.count('notesSlide') > picks.length) throw wrong();
  for (const [i, { source, index }] of picks.entries()) {
    const [now, before] = [made.slides[i].path, decks[source].slides[index].path];
    if (!now || wordsIn(await made.text(now)) !== wordsIn(await decks[source].text(before))) throw wrong();
    const layout = await made.linkTo(now, 'slideLayout');
    if (!layout || !(await made.linkTo(layout, 'slideMaster'))) throw wrong();
  }
}
