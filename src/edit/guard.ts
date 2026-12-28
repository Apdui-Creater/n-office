import JSZip from 'jszip';
import { DocumentError } from '../errors.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function parse(xml: string): Document {
  const parsed = new DOMParser().parseFromString(xml, 'application/xml');
  if (parsed.querySelector('parsererror')) throw new Error('XML 이 깨짐');
  return parsed;
}

/** `w:val` 처럼 켜고 끄는 값. 적지 않으면 켠 것이다. */
const on = (value: string | null) => value === null || !['0', 'false', 'off'].includes(value);

/** 만든 사람이 막아 두었거나 고치면 잃는 것이 있는 문서는 고치지 않는다. 그 까닭을 던진다. */
export async function checkEditable(data: ArrayBuffer | Uint8Array): Promise<void> {
  const zip = await JSZip.loadAsync(data);
  const names = Object.keys(zip.files);
  if (names.some((name) => name.startsWith('_xmlsignatures/'))) {
    throw new DocumentError('디지털 서명이 있는 문서입니다', '고치면 서명이 효력을 잃습니다. 보기만 할 수 있습니다.');
  }
  if (names.some((name) => /vbaProject\.bin$/i.test(name))) {
    throw new DocumentError('매크로가 든 문서입니다', '매크로가 든 Word 문서는 아직 고칠 수 없습니다. 보기만 할 수 있습니다.');
  }
  const settings = await zip.file('word/settings.xml')?.async('string');
  if (!settings) return;
  const parsed = parse(settings);
  const lock = parsed.getElementsByTagNameNS(W, 'documentProtection')[0];
  if (lock && lock.hasAttributeNS(W, 'enforcement') && on(lock.getAttributeNS(W, 'enforcement'))) {
    throw new DocumentError('편집을 막아 둔 문서입니다', '만든 사람이 고치지 못하게 해 두었습니다. Word에서 편집 제한을 푼 뒤 고쳐 주세요.');
  }
  if (parsed.getElementsByTagNameNS(W, 'writeProtection')[0]) {
    throw new DocumentError('읽기 전용으로 저장한 문서입니다', '만든 사람이 읽기 전용으로 열도록 해 두었습니다. 보기만 할 수 있습니다.');
  }
}

/** 문서에 든 것을 센 값. 저장한 파일을 다시 열어 화면의 것과 견준다. */
export interface Tally {
  text: string;
  tables: number;
  drawings: number;
}

const DRAWN = new Set(['image', 'images', 'drawing', 'drawings', 'chart', 'textBox', 'shape', 'picture', 'inlineDrawing', 'diagram', 'embeddedObject', 'equation']);

/** 편집 부품의 문서 모형을 센다. 모형의 모양을 다 알 필요가 없도록, 글과 표, 그림 자리만 본다. */
export function tally(model: unknown): Tally {
  const parts: string[] = [];
  let tables = 0;
  let drawings = 0;
  const visit = (value: unknown, key: string): void => {
    if (Array.isArray(value)) return value.forEach((each) => visit(each, key));
    if (!value || typeof value !== 'object' || ArrayBuffer.isView(value)) return;
    if (DRAWN.has(key)) drawings++;
    const found = value as Record<string, unknown>;
    if (found.type === 'table') tables++;
    for (const [name, inner] of Object.entries(found)) {
      if (name === 'text' && typeof inner === 'string') parts.push(inner);
      else visit(inner, name);
    }
  };
  const { blocks, sections } = model as { blocks: unknown; sections?: unknown };
  visit(blocks, '');
  visit(sections, '');
  // 줄바꿈을 나누어 적는 자리는 저장하면서 달라질 수 있다.
  return { text: parts.join('').replace(/\s+/g, ''), tables, drawings };
}

/** 저장할 파일이 온전한가. 관계가 가리키는 것이 모두 들어 있고 XML 이 깨지지 않았는지 본다. */
export async function checkPackage(data: Uint8Array): Promise<void> {
  const zip = await JSZip.loadAsync(data);
  if (!zip.file('word/document.xml')) throw new Error('본문이 없음');
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir || !/\.(xml|rels)$/.test(name)) continue;
    const parsed = parse(await entry.async('string'));
    if (!name.endsWith('.rels')) continue;
    const base = name.replace(/_rels\/[^/]*$/, '');
    for (const relation of parsed.getElementsByTagName('Relationship')) {
      if (relation.getAttribute('TargetMode') === 'External') continue;
      const target = relation.getAttribute('Target')!.split('#')[0];
      if (!target || target === 'NULL') continue;
      const path = decodeURIComponent(new URL(target, `http://part/${base}`).pathname.slice(1));
      if (!zip.file(path) && !zip.file(decodeURI(path))) throw new Error(`${name} 이 가리키는 ${path} 이 없음`);
    }
  }
}
