import {
  decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFInvalidObject, PDFName, PDFNull, PDFNumber, PDFPageLeaf, PDFRawStream, PDFRef, PDFStream, PDFString,
  type PDFContext, type PDFObject,
} from '@cantoo/pdf-lib';
import { silenceEdges } from './edges.ts';
import type { Heading } from '../outline.ts';

/** 새 PDF 에 넣을 페이지 하나 */
export interface PageRef {
  /** 몇 번째 원본인가 */
  source: number;
  /** 원본에서 몇 번째 페이지인가. 0부터 */
  index: number;
  /** 원래 방향에서 오른쪽으로 돌린 횟수. 0~3 */
  turns: number;
}

export interface Source {
  doc: PDFDocument;
  name: string;
  /** 가린 페이지를 대신할 그림이다. 책갈피에 이름을 남기지 않는다. */
  cover?: boolean;
}

/** 새 파일로 옮기지 못한 것 */
export type Loss = 'signature' | 'attachment';

const N = (name: string) => PDFName.of(name);

/** 페이지가 이름으로 불러 쓰는 것. 여러 페이지가 목록 하나를 함께 쓰는 문서가 많다. */
const NAMED = ['XObject', 'Font', 'ExtGState', 'ColorSpace', 'Pattern', 'Shading', 'Properties'].map(N);
/** 이름을 적지 않아도 쓰이는 색 */
const DEFAULTS = ['DefaultGray', 'DefaultRGB', 'DefaultCMYK'].map(N);

/** headings 는 다른 형식에서 바꾼 PDF 에 책갈피로 넣을 목차이다. */
export async function openSource(data: ArrayBuffer, name: string, password: string, headings?: readonly Heading[]): Promise<Source> {
  const doc = await PDFDocument.load(data, { password, updateMetadata: false, throwOnInvalidObject: false, parseSpeed: Infinity });
  if (headings) {
    writeBookmarks(doc, nested(doc, headings));
    silenceEdges(doc);
  }
  return { doc, name };
}

/**
 * 고른 페이지만 그 순서대로 담은 새 PDF 를 만든다. 페이지의 내용은 다시 그리지 않고 그대로 옮긴다.
 * `last` 는 다 모은 문서를 저장하기 바로 앞에 부른다.
 * 빼기로 한 페이지는 링크나 양식을 거쳐서도 새 파일에 들어가지 않는다.
 */
export async function assemble(sources: Source[], pages: PageRef[], last?: (target: PDFDocument) => Promise<void>): Promise<{ data: Uint8Array<ArrayBuffer>; losses: Loss[] }> {
  const target = await PDFDocument.create();
  target.setProducer('N-Vkit');
  target.setCreator('N-Vkit');
  const losses = new Set<Loss>();
  // 원본은 처음 나온 순서로 다룬다. 책갈피도 그 순서가 된다.
  const used = [...new Set(pages.map(({ source }) => source))];
  const parts = new Map(used.map((i) => [i, new Part(sources[i], target.context, pages.filter(({ source }) => source === i).map(({ index }) => index))]));
  for (const { source, index, turns } of pages) {
    const ref = parts.get(source)!.page(index, turns);
    const leaf = target.context.lookup(ref) as PDFPageLeaf;
    leaf.setParent(target.catalog.insertLeafNode(ref, target.catalog.Pages().Count().asNumber()));
  }
  const bookmarks: Bookmark[] = [];
  const whole = [...parts.values()].filter(({ source }) => !source.cover);
  const covering = whole.length < parts.size;
  for (const part of parts.values()) part.finish();
  for (const part of whole) {
    part.moveForm(target, losses);
    part.moveLayers(target);
    if (part.hasAttachments()) losses.add('attachment');
    const own = part.bookmarks(covering);
    if (whole.length === 1) bookmarks.push(...own);
    else bookmarks.push({ title: PDFHexString.fromText(part.source.name), dest: target.context.obj([part.firstPage, 'Fit']), open: false, children: own });
  }
  writeBookmarks(target, bookmarks);
  // 가린 이름이 제목에 남아 있을 수 있어, 가린 파일에는 제목을 옮기지 않는다.
  if (parts.size === 1 && !covering) keepTitle(sources[used[0]].doc, target);
  await last?.(target);
  const saved = await target.save({ addDefaultPage: false, updateFieldAppearances: false });
  return { data: saved as Uint8Array<ArrayBuffer>, losses: [...losses] };
}

function keepTitle(from: PDFDocument, to: PDFDocument): void {
  const title = from.getTitle();
  const author = from.getAuthor();
  if (title) to.setTitle(title);
  if (author) to.setAuthor(author);
  const lang = from.catalog.lookup(N('Lang'));
  if (lang instanceof PDFString || lang instanceof PDFHexString) to.catalog.set(N('Lang'), lang.clone());
}

interface Bookmark {
  title: PDFObject;
  dest?: PDFObject;
  color?: PDFObject;
  flags?: PDFObject;
  open: boolean;
  children: Bookmark[];
}

/** 원본 하나에서 새 파일로 옮기는 일 */
class Part {
  readonly source: Source;
  private from: PDFContext;
  private to: PDFContext;
  private kept: PDFRef[];
  private all: PDFRef[];
  /** 옮긴 것은 한 번만 옮긴다. 글꼴과 그림을 여러 페이지가 함께 쓴다. */
  private moved = new Map<PDFRef, PDFRef>();
  /** 새 파일에 넣지 않을 것: 뺀 페이지와, 뺀 페이지에만 있던 양식 칸 */
  private skipped = new Set<PDFRef>();
  private waiting: PDFRef[] = [];
  private names: Map<string, PDFObject> | undefined;
  private widgets = new Set<PDFRef>();
  private found = new Map<PDFRawStream, Set<PDFName> | null>();

  constructor(source: Source, to: PDFContext, indices: number[]) {
    this.source = source;
    this.from = source.doc.context;
    this.to = to;
    this.all = source.doc.getPages().map(({ ref }) => ref);
    this.kept = indices.map((index) => this.all[index]);
    const kept = new Set(this.kept);
    for (const ref of this.all) if (!kept.has(ref)) this.skipped.add(ref);
    for (const ref of kept) {
      const annots = this.leaf(ref).lookup(N('Annots'));
      if (annots instanceof PDFArray) for (const annot of annots.asArray()) if (annot instanceof PDFRef) this.widgets.add(annot);
    }
    for (const field of this.fields()) this.prune(field, 0);
    for (const ref of kept) this.moved.set(ref, to.nextRef());
  }

  get firstPage(): PDFRef {
    return this.moved.get(this.kept[0])!;
  }

  private leaf(ref: PDFRef): PDFPageLeaf {
    return this.from.lookup(ref) as PDFPageLeaf;
  }

  page(index: number, turns: number): PDFRef {
    const ref = this.all[index];
    const leaf = this.leaf(ref);
    const made = PDFPageLeaf.fromMapWithContext(new Map(), this.to);
    // 위쪽 마디에서 물려받던 값은 페이지에 직접 적는다.
    for (const name of PDFPageLeaf.InheritableEntries) {
      const value = leaf.getInheritableAttribute(N(name));
      if (value && name !== 'Resources') made.set(N(name), this.copy(value));
    }
    for (const [key, value] of leaf.entries()) {
      // StructParents 와 B 는 옮기지 않는 문서 전체 구조를, PieceInfo 는 만든 프로그램만 아는 내용을 가리킨다.
      if (['Parent', 'Annots', 'StructParents', 'B', 'PieceInfo', 'Resources'].some((name) => key === N(name))) continue;
      made.set(key, this.copy(value));
    }
    const resources = this.from.lookup(leaf.getInheritableAttribute(N('Resources')));
    if (resources instanceof PDFDict) made.set(N('Resources'), this.used(resources, [leaf.get(N('Contents'))]));
    const rotate = leaf.getInheritableAttribute(N('Rotate'));
    const before = rotate && this.from.lookup(rotate);
    made.set(N('Rotate'), PDFNumber.of(((((before instanceof PDFNumber ? before.asNumber() : 0) + turns * 90) % 360) + 360) % 360));
    const annots = leaf.lookup(N('Annots'));
    if (annots instanceof PDFArray) made.set(N('Annots'), this.annots(annots));
    const to = this.moved.get(ref)!;
    this.to.assign(to, made);
    return to;
  }

  /** 내용에서 부르는 것만 남긴 목록. 그러지 않으면 뺀 페이지의 그림이 함께 옮겨진다. */
  private used(resources: PDFDict, contents: (PDFObject | undefined)[]): PDFDict {
    const names = new Set<PDFName>();
    // 읽지 못하는 내용이 있으면 무엇을 쓰는지 알 수 없으므로 모두 남긴다.
    const known = this.collect(resources, contents, names, new Set());
    const made = PDFDict.withContext(this.to);
    for (const [kind, value] of resources.entries()) {
      const items = this.from.lookup(value);
      if (!known || !NAMED.includes(kind) || !(items instanceof PDFDict)) {
        made.set(kind, this.copy(value));
        continue;
      }
      const list = PDFDict.withContext(this.to);
      for (const [name, item] of items.entries()) if (names.has(name) || DEFAULTS.includes(name)) list.set(name, this.copy(item));
      made.set(kind, list);
    }
    return made;
  }

  /**
   * 내용에 적힌 이름을 모은다. 글이나 그림 자료 안의 우연한 이름까지 세므로 넉넉하게 남을 뿐, 쓰는 것을 빠뜨리지 않는다.
   * 제 목록이 없는 그림은 부른 페이지의 목록을 쓰므로 그 안까지 본다.
   */
  private collect(resources: PDFDict, contents: (PDFObject | undefined)[], names: Set<PDFName>, seen: Set<PDFObject>): boolean {
    for (const entry of contents) {
      const content = entry && this.from.lookup(entry);
      if (!content || seen.has(content)) continue;
      seen.add(content);
      if (content instanceof PDFArray) {
        if (!this.collect(resources, content.asArray(), names, seen)) return false;
        continue;
      }
      if (!(content instanceof PDFRawStream)) return false;
      const found = this.namesIn(content);
      if (!found) return false;
      for (const name of found) names.add(name);
      for (const kind of ['XObject', 'Pattern', 'Font', 'ExtGState']) {
        const items = resources.lookup(N(kind));
        if (!(items instanceof PDFDict)) continue;
        for (const name of found) {
          const item = kind === 'ExtGState' ? maskOf(items.lookup(name)) : items.lookup(name);
          const own = item instanceof PDFStream ? item.dict : item;
          if (own instanceof PDFDict && !own.has(N('Resources')) && !this.collect(resources, drawing(item), names, seen)) return false;
        }
      }
    }
    return true;
  }

  /** 여러 페이지가 함께 쓰는 글꼴의 글자 모양을 페이지마다 다시 풀지 않도록 적어 둔다. 읽지 못하면 null */
  private namesIn(content: PDFRawStream): Set<PDFName> | null {
    let found = this.found.get(content);
    if (found === undefined) {
      try {
        const text = new TextDecoder('latin1').decode(decodePDFRawStream(content).decode());
        found = new Set([...text.matchAll(/\/([^\0\s()<>[\]{}/%]+)/g)].map(([, name]) => N(name)));
      } catch {
        found = null;
      }
      this.found.set(content, found);
    }
    return found;
  }

  /** 문서 안의 링크는 새 파일에서도 같은 페이지를 가리키게 한다. 그 페이지를 뺐으면 링크도 뺀다. */
  private annots(annots: PDFArray): PDFArray {
    const made = PDFArray.withContext(this.to);
    for (const entry of annots.asArray()) {
      const annot = this.from.lookup(entry);
      if (!(annot instanceof PDFDict)) continue;
      const action = annot.lookup(N('A'));
      const goes = action instanceof PDFDict && action.lookup(N('S')) === N('GoTo') ? action.get(N('D')) : undefined;
      const dest = annot.get(N('Dest')) ?? goes;
      if (annot.lookup(N('Subtype')) !== N('Link') || !dest) {
        made.push(this.copy(entry));
        continue;
      }
      const place = this.dest(dest);
      if (!place) continue;
      const link = PDFDict.withContext(this.to);
      for (const [key, value] of annot.entries()) if (key !== N('A') && key !== N('Dest')) link.set(key, this.copy(value));
      link.set(N('Dest'), place);
      made.push(this.to.register(link));
    }
    return made;
  }

  /** 이름이나 배열로 적힌 자리를 새 파일의 자리로 바꾼다. 없는 자리면 undefined */
  private dest(dest: PDFObject): PDFArray | undefined {
    let place = this.from.lookup(dest);
    if (place instanceof PDFName) place = this.lookupName(place.decodeText());
    else if (place instanceof PDFString || place instanceof PDFHexString) place = this.lookupName(place.decodeText());
    if (place instanceof PDFDict) place = place.lookup(N('D'));
    if (!(place instanceof PDFArray) || !place.size()) return undefined;
    let page: PDFObject | undefined = place.get(0);
    if (page instanceof PDFNumber) page = this.all[page.asNumber()];
    if (!(page instanceof PDFRef) || !this.kept.includes(page)) return undefined;
    const made = PDFArray.withContext(this.to);
    made.push(this.moved.get(page)!);
    for (const value of place.asArray().slice(1)) made.push(this.copy(value));
    return made;
  }

  private lookupName(name: string): PDFObject | undefined {
    if (!this.names) {
      this.names = new Map();
      const { catalog } = this.source.doc;
      const old = catalog.lookup(N('Dests'));
      if (old instanceof PDFDict) for (const [key, value] of old.entries()) this.names.set(key.decodeText(), value);
      const names = catalog.lookup(N('Names'));
      if (names instanceof PDFDict) this.readNames(names.lookup(N('Dests')), 0);
    }
    const found = this.names.get(name);
    return found && this.from.lookup(found);
  }

  private readNames(node: PDFObject | undefined, depth: number): void {
    if (!(node instanceof PDFDict) || depth > 50) return;
    const names = node.lookup(N('Names'));
    if (names instanceof PDFArray) {
      for (let i = 0; i + 1 < names.size(); i += 2) {
        const key = names.lookup(i);
        if (key instanceof PDFString || key instanceof PDFHexString) this.names!.set(key.decodeText(), names.get(i + 1));
      }
    }
    const kids = node.lookup(N('Kids'));
    if (kids instanceof PDFArray) for (let i = 0; i < kids.size(); i++) this.readNames(kids.lookup(i), depth + 1);
  }

  private fields(): PDFRef[] {
    const form = this.source.doc.catalog.lookup(N('AcroForm'));
    const fields = form instanceof PDFDict ? form.lookup(N('Fields')) : undefined;
    return fields instanceof PDFArray ? fields.asArray().filter((field) => field instanceof PDFRef) : [];
  }

  /** 남길 페이지에 자리가 있는 칸만 남긴다. */
  private prune(ref: PDFRef, depth: number): boolean {
    if (this.widgets.has(ref)) return true;
    const field = this.from.lookup(ref);
    const kids = field instanceof PDFDict ? field.lookup(N('Kids')) : undefined;
    let keep = false;
    if (kids instanceof PDFArray && depth < 50) for (const kid of kids.asArray()) if (kid instanceof PDFRef && this.prune(kid, depth + 1)) keep = true;
    if (!keep) this.skipped.add(ref);
    return keep;
  }

  moveForm(target: PDFDocument, losses: Set<Loss>): void {
    const fields = this.fields().filter((ref) => !this.skipped.has(ref));
    if (!fields.length) return;
    const own = this.source.doc.catalog.lookup(N('AcroForm'), PDFDict);
    let form = target.catalog.lookup(N('AcroForm')) as PDFDict | undefined;
    if (!form) {
      form = this.to.obj({ Fields: [] });
      target.catalog.set(N('AcroForm'), this.to.register(form));
      for (const key of ['DA', 'Q', 'NeedAppearances']) {
        const value = own.get(N(key));
        if (value) form.set(N(key), this.copy(value));
      }
    }
    this.moveResources(own, form);
    const list = form.lookup(N('Fields'), PDFArray);
    const taken = new Set(list.asArray().map((ref) => nameOf(this.to.lookup(ref))));
    const renamed = new Map<string, string>();
    const used = new Set([...taken, ...fields.map((ref) => nameOf(this.from.lookup(ref)))]);
    for (const ref of fields) {
      const made = this.copy(ref);
      this.finish();
      list.push(made);
      const field = this.to.lookup(made);
      if (!(field instanceof PDFDict)) continue;
      // 이름이 같은 칸은 값을 나눠 갖는다. 다른 문서에서 온 칸끼리 섞이지 않게 하되, 한 문서 안에서 나눠 갖던 것은 그대로 둔다.
      const name = nameOf(field);
      if (taken.has(name)) {
        let again = renamed.get(name);
        for (let number = 2; !again; number++) if (!used.has(`${name} ${number}`)) again = `${name} ${number}`;
        renamed.set(name, again);
        used.add(again);
        field.set(N('T'), PDFHexString.fromText(again));
      }
      this.dropSignature(field, losses, 0);
    }
  }

  private moveResources(own: PDFDict, form: PDFDict): void {
    const from = own.lookup(N('DR'));
    if (!(from instanceof PDFDict)) return;
    let to = form.lookup(N('DR')) as PDFDict | undefined;
    if (!to) form.set(N('DR'), (to = PDFDict.withContext(this.to)));
    for (const [kind, value] of from.entries()) {
      const items = this.from.lookup(value);
      // 칸은 글꼴만 쓴다. 문서 전체의 그림 목록까지 옮기면 뺀 페이지의 그림이 남는다.
      if (!(items instanceof PDFDict) || kind === N('XObject')) continue;
      let list = to.lookup(kind) as PDFDict | undefined;
      if (!list) to.set(kind, (list = PDFDict.withContext(this.to)));
      for (const [key, item] of items.entries()) if (!list.has(key)) list.set(key, this.copy(item));
    }
    this.finish();
  }

  /** 서명은 원본 파일 전체에 대한 것이라 새 파일에서는 뜻이 없다. 눈에 보이는 도장 그림은 남는다. */
  private dropSignature(field: PDFDict, losses: Set<Loss>, depth: number): void {
    if (field.lookup(N('FT')) === N('Sig') && field.has(N('V'))) {
      field.delete(N('V'));
      losses.add('signature');
    }
    const kids = field.lookup(N('Kids'));
    if (!(kids instanceof PDFArray) || depth > 50) return;
    for (let i = 0; i < kids.size(); i++) {
      const kid = kids.lookup(i);
      if (kid instanceof PDFDict) this.dropSignature(kid, losses, depth + 1);
    }
  }

  /** 켜고 끄는 층의 상태. 옮기지 않으면 숨겨 둔 층이 보이게 된다. */
  moveLayers(target: PDFDocument): void {
    const own = this.source.doc.catalog.lookup(N('OCProperties'));
    if (!(own instanceof PDFDict)) return;
    const made = this.copy(own);
    this.finish();
    const before = target.catalog.lookup(N('OCProperties'));
    if (!(before instanceof PDFDict)) {
      target.catalog.set(N('OCProperties'), this.to.register(made));
      return;
    }
    append(before, made, 'OCGs');
    const [to, from] = [before.lookup(N('D')), made.lookup(N('D'))];
    if (!(to instanceof PDFDict) || !(from instanceof PDFDict)) return;
    for (const key of ['ON', 'OFF', 'Order', 'AS', 'RBGroups', 'Locked']) append(to, from, key);
  }

  hasAttachments(): boolean {
    const names = this.source.doc.catalog.lookup(N('Names'));
    return names instanceof PDFDict && names.has(N('EmbeddedFiles'));
  }

  /** strict 면 뺀 페이지를 가리키는 책갈피는 아래 항목이 있어도 제목까지 뺀다. */
  bookmarks(strict: boolean): Bookmark[] {
    const root = this.source.doc.catalog.lookup(N('Outlines'));
    const found = root instanceof PDFDict ? this.readBookmarks(root, new Set(), 0, strict) : [];
    this.finish();
    return found;
  }

  private readBookmarks(parent: PDFDict, seen: Set<PDFObject>, depth: number, strict: boolean): Bookmark[] {
    const list: Bookmark[] = [];
    // 고리를 이룬 손상된 책갈피에서 멈추지 않도록 지나온 것을 적어 둔다.
    for (let item = parent.lookup(N('First')); item instanceof PDFDict && !seen.has(item) && depth < 50; item = item.lookup(N('Next'))) {
      seen.add(item);
      const action = item.lookup(N('A'));
      const goal = item.get(N('Dest')) ?? (action instanceof PDFDict && action.lookup(N('S')) === N('GoTo') ? action.get(N('D')) : undefined);
      const dest = goal && this.dest(goal);
      const children = this.readBookmarks(item, seen, depth + 1, strict);
      if (strict && !dest) {
        list.push(...children);
        continue;
      }
      const title = item.lookup(N('Title'));
      if ((!dest && !children.length) || !title) continue;
      const count = item.lookup(N('Count'));
      const [color, flags] = [item.get(N('C')), item.get(N('F'))].map((value) => value && this.copy(value));
      list.push({ title: title.clone(), dest, color, flags, open: count instanceof PDFNumber && count.asNumber() > 0, children });
    }
    return list;
  }

  private copy<T extends PDFObject>(value: T): T;
  private copy(value: PDFObject): PDFObject {
    if (value instanceof PDFRef) return this.move(value);
    if (value instanceof PDFStream) {
      const made = value.clone(this.to);
      for (const [key, entry] of value.dict.entries()) if (key !== N('PieceInfo')) made.dict.set(key, this.entry(value, key, entry));
      made.dict.delete(N('PieceInfo'));
      return made;
    }
    if (value instanceof PDFDict) {
      const made = PDFDict.withContext(this.to);
      for (const [key, entry] of value.entries()) made.set(key, this.entry(value, key, entry));
      return made;
    }
    if (value instanceof PDFArray) {
      const made = PDFArray.withContext(this.to);
      for (const entry of value.asArray()) if (!(entry instanceof PDFRef && this.skipped.has(entry))) made.push(this.copy(entry));
      return made;
    }
    if (value instanceof PDFInvalidObject) return this.repoint(value);
    return value.clone();
  }

  /** 규칙에 어긋나 읽지 못한 것도 뷰어는 알아서 읽는다. 적힌 그대로 옮기되 가리키는 번호만 새 파일의 것으로 바꾼다. */
  private repoint(value: PDFInvalidObject): PDFObject {
    const data = new Uint8Array(value.sizeInBytes());
    value.copyBytesInto(data, 0);
    let text = '';
    for (const byte of data) text += String.fromCharCode(byte);
    text = text.replace(/(?<![\d.])(\d+)\s+(\d+)\s+R(?![A-Za-z\d])/g, (_, number, generation) => String(this.move(PDFRef.of(Number(number), Number(generation)))));
    return PDFInvalidObject.of(Uint8Array.from(text, (letter) => letter.charCodeAt(0)));
  }

  /** 그림이나 글꼴이 가진 목록도 페이지처럼 쓰는 것만 옮긴다. */
  private entry(owner: PDFDict | PDFStream, key: PDFName, value: PDFObject): PDFObject {
    if (key === N('Resources')) {
      const resources = this.from.lookup(value);
      const contents = drawing(owner);
      if (resources instanceof PDFDict && contents.length) return this.used(resources, contents);
    }
    return this.copy(value);
  }

  /** 가리키는 것은 자리만 잡아 두고 finish 에서 옮긴다. 깊게 얽힌 문서에서도 호출이 쌓이지 않는다. */
  private move(ref: PDFRef): PDFObject {
    if (this.skipped.has(ref)) return PDFNull;
    let to = this.moved.get(ref);
    if (!to) {
      to = this.to.nextRef();
      this.moved.set(ref, to);
      this.waiting.push(ref);
    }
    return to;
  }

  finish(): void {
    for (let ref = this.waiting.pop(); ref; ref = this.waiting.pop()) {
      const value = this.from.lookup(ref);
      if (value) this.to.assign(this.moved.get(ref)!, this.copy(value));
    }
  }
}

/** 비치는 정도를 정하는 그림 */
function maskOf(state: PDFObject | undefined): PDFObject | undefined {
  const mask = state instanceof PDFDict ? state.lookup(N('SMask')) : undefined;
  return mask instanceof PDFDict ? mask.lookup(N('G')) : undefined;
}

/** 제 목록을 갖고 그리는 것(묶음 그림, 무늬, 그림으로 된 글꼴)의 내용. 다른 것이면 비어 있다. */
function drawing(item: PDFObject | undefined): PDFObject[] {
  if (item instanceof PDFStream) return item.dict.lookup(N('Subtype')) === N('Form') || item.dict.has(N('PatternType')) ? [item] : [];
  const glyphs = item instanceof PDFDict ? item.lookup(N('CharProcs')) : undefined;
  return glyphs instanceof PDFDict ? glyphs.values() : [];
}

function nameOf(field: PDFObject | undefined): string {
  const name = field instanceof PDFDict ? field.lookup(N('T')) : undefined;
  return name instanceof PDFString || name instanceof PDFHexString ? name.decodeText() : '';
}

function append(to: PDFDict, from: PDFDict, key: string): void {
  const [list, more] = [to.lookup(N(key)), from.lookup(N(key))];
  if (!(more instanceof PDFArray)) return;
  if (list instanceof PDFArray) for (const entry of more.asArray()) list.push(entry);
  else to.set(N(key), more);
}

/** 차례로 적힌 제목을 수준에 따라 안쪽으로 넣는다. */
function nested(doc: PDFDocument, headings: readonly Heading[]): Bookmark[] {
  const top: Bookmark[] = [];
  const path: { level: number; children: Bookmark[] }[] = [];
  const pages = headings.length ? doc.getPages() : [];
  for (const { title, level, page } of headings) {
    if (!pages[page]) continue;
    while (path.length && path[path.length - 1].level >= level) path.pop();
    const made: Bookmark = { title: PDFHexString.fromText(title), dest: doc.context.obj([pages[page].ref, 'Fit']), open: level < 1, children: [] };
    (path[path.length - 1]?.children ?? top).push(made);
    path.push({ level, children: made.children });
  }
  return top;
}

function writeBookmarks(target: PDFDocument, bookmarks: Bookmark[]): void {
  if (!bookmarks.length) return;
  const { context } = target;
  const write = (items: Bookmark[], node: PDFDict, parent: PDFRef): number => {
    const refs = items.map(() => context.nextRef());
    let shown = items.length;
    items.forEach(({ title, dest, color, flags, open, children }, i) => {
      const item = context.obj({ Parent: parent }) as PDFDict;
      item.set(N('Title'), title);
      if (dest) item.set(N('Dest'), dest);
      if (color) item.set(N('C'), color);
      if (flags) item.set(N('F'), flags);
      if (i) item.set(N('Prev'), refs[i - 1]);
      if (i < refs.length - 1) item.set(N('Next'), refs[i + 1]);
      if (children.length) {
        const below = write(children, item, refs[i]);
        item.set(N('Count'), PDFNumber.of(open ? below : -below));
        if (open) shown += below;
      }
      context.assign(refs[i], item);
    });
    node.set(N('First'), refs[0]);
    node.set(N('Last'), refs[refs.length - 1]);
    return shown;
  };
  const root = context.obj({ Type: 'Outlines' }) as PDFDict;
  const ref = context.register(root);
  root.set(N('Count'), PDFNumber.of(write(bookmarks, root, ref)));
  target.catalog.set(N('Outlines'), ref);
}
