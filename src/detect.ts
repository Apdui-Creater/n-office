import { DocumentError, locked } from './errors.ts';

export type Format = 'hwp' | 'hwpx' | 'pptx' | 'pdf' | 'docx' | 'xlsx';

const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
/** OLE 파일 안의 이름은 UTF-16LE 로 적혀 있다. */
const utf16 = (s: string) => Uint8Array.from([...s].flatMap((c) => [c.charCodeAt(0), 0]));

function startsWith(data: Uint8Array, prefix: Uint8Array, at = 0): boolean {
  return prefix.every((b, i) => data[at + i] === b);
}

/** OLE 저장소의 항목 이름. 디렉터리 항목은 128바이트 단위로 놓인다. */
function hasOleEntry(data: Uint8Array, name: string): boolean {
  const want = utf16(name);
  const nameBytes = want.length + 2;
  for (let at = 512; at + 128 <= data.length; at += 128) {
    if (data[at + 64] === nameBytes && data[at + 65] === 0 && startsWith(data, want, at)) return true;
  }
  return false;
}

/** ZIP 끝의 목록에서 파일 이름을 읽는다. 목록이 없으면(잘린 파일) 빈 목록이다. */
function zipNames(data: Uint8Array): Set<string> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const names = new Set<string>();
  let end = data.length - 22;
  const limit = Math.max(0, end - 0xffff);
  while (end >= limit && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < limit) return names;
  let at = view.getUint32(end + 16, true);
  const decoder = new TextDecoder();
  while (at + 46 <= data.length && view.getUint32(at, true) === 0x02014b50) {
    const nameLength = view.getUint16(at + 28, true);
    names.add(decoder.decode(data.subarray(at + 46, at + 46 + nameLength)));
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return names;
}

export type ImageKind = 'jpg' | 'png' | 'gif' | 'webp' | 'bmp' | 'svg' | 'avif' | 'tiff';

/** 사진이면 그 형식, 아니면 undefined. 문서처럼 내용으로 가린다. */
export function detectImage(data: Uint8Array): ImageKind | undefined {
  const at = (offset: number, text: string) => startsWith(data, ascii(text), offset);
  if (startsWith(data, Uint8Array.of(0xff, 0xd8, 0xff))) return 'jpg';
  if (at(0, '\x89PNG\r\n')) return 'png';
  if (at(0, 'GIF8')) return 'gif';
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'webp';
  if (at(0, 'II*\0') || at(0, 'MM\0*')) return 'tiff';
  if (at(4, 'ftyp')) {
    if (at(8, 'avif') || at(8, 'avis')) return 'avif';
    if (at(8, 'hei') || at(8, 'hev') || at(8, 'mif1')) {
      throw new DocumentError(
        '아직 열 수 없는 사진 형식입니다',
        '아이폰의 HEIC 사진은 아직 열 수 없습니다. 아이폰에서 JPG로 내보낸 사진을 열어 주세요.',
      );
    }
  }
  // 'BM' 두 글자로 시작하는 글 파일도 있어, 머리글 크기까지 본다.
  if (at(0, 'BM') && data.length > 18 && [12, 40, 52, 56, 64, 108, 124].includes(data[14])) return 'bmp';
  const head = new TextDecoder().decode(data.subarray(0, 4096)).trimStart();
  if (head.startsWith('<') && /<svg[\s>]/.test(head)) return 'svg';
  return undefined;
}

/** 움직이는 사진인가. 도구는 첫 장면만 저장하므로 미리 알려 주는 데 쓴다. */
export function isMoving(data: Uint8Array, kind: ImageKind): boolean {
  const at = (offset: number, text: string) => startsWith(data, ascii(text), offset);
  switch (kind) {
    case 'webp':
      return at(12, 'VP8X') && (data[20] & 2) !== 0;
    case 'avif':
      return at(8, 'avis');
    case 'png':
      // 움직이는 PNG 는 그림 내용(IDAT)보다 앞에 표시가 있다.
      for (let i = 8; i + 8 <= data.length && !at(i + 4, 'IDAT'); ) {
        if (at(i + 4, 'acTL')) return true;
        i += 12 + new DataView(data.buffer, data.byteOffset + i, 4).getUint32(0);
      }
      return false;
    case 'gif':
      return gifScenes(data) > 1;
    default:
      return false;
  }
}

/** 두 장면이 넘으면 더 세지 않는다. */
function gifScenes(data: Uint8Array): number {
  const palette = (flags: number) => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0);
  let i = 13 + palette(data[10]);
  let scenes = 0;
  const skipBlocks = () => {
    while (i < data.length && data[i]) i += data[i] + 1;
    i++;
  };
  while (i < data.length && scenes < 2) {
    if (data[i] === 0x21) i += 2;
    else if (data[i] === 0x2c) {
      scenes++;
      i += 11 + palette(data[i + 9]);
    } else break;
    skipBlocks();
  }
  return scenes;
}

/** 확장자가 아니라 내용으로 형식을 가린다. */
export function detectFormat(data: Uint8Array): Format {
  if (data.length === 0) throw new DocumentError('빈 파일입니다', '파일에 내용이 없습니다. 원본을 다시 받아 열어 주세요.');

  if (startsWith(data, ascii('DRMONE'), 2)) {
    throw new DocumentError(
      '회사 보안(DRM)으로 보호된 문서입니다',
      '승인된 프로그램에서 보호를 해제한 파일을 열어 주세요.',
    );
  }

  // PDF 머리글은 앞쪽 1KB 안에만 있으면 된다.
  const pdf = ascii('%PDF-');
  for (let at = 0; at < Math.min(1024, data.length - 5); at++) if (startsWith(data, pdf, at)) return 'pdf';

  if (startsWith(data, ascii('HWP Document File'))) return 'hwp'; // 한글 3.0

  if (startsWith(data, Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0))) {
    if (hasOleEntry(data, 'EncryptedPackage')) throw locked();
    if (hasOleEntry(data, 'FileHeader')) return 'hwp';
    if (hasOleEntry(data, 'PowerPoint Document') || hasOleEntry(data, 'WordDocument') || hasOleEntry(data, 'Workbook')) {
      throw new DocumentError(
        '옛 형식의 문서입니다',
        '이 문서는 현재 지원하지 않는 형식입니다. 원래 프로그램에서 PPTX, DOCX, XLSX로 저장한 뒤 열어 주세요.',
      );
    }
  }

  if (startsWith(data, ascii('PK'))) {
    const names = zipNames(data);
    if (names.has('Contents/content.hpf')) return 'hwpx';
    if (names.has('ppt/presentation.xml')) return 'pptx'; // 한쇼도 이 구조면 같은 엔진으로 연다
    if (names.has('word/document.xml')) return 'docx';
    if (names.has('xl/workbook.xml')) return 'xlsx';
    if (names.has('xl/workbook.bin')) {
      throw new DocumentError('지원하지 않는 형식입니다', '엑셀의 이진 통합 문서(XLSB)는 열 수 없습니다. 엑셀에서 XLSX로 저장한 뒤 열어 주세요.');
    }
    if (names.size === 0) {
      throw new DocumentError('문서를 열 수 없습니다', '파일이 중간에 잘렸거나 손상됐습니다. 원본을 다시 받아 열어 주세요.');
    }
  }

  throw new DocumentError('지원하지 않는 형식입니다', 'HWP, HWPX, PPTX, XLSX, PDF, DOCX 문서와 JPG, PNG 같은 사진을 열 수 있습니다.');
}

const READ_ONLY = 4;

/** 배포용으로 저장한 한글 문서는 만든 사람이 복사와 인쇄를 막아 둔 것이다. */
export function isReadOnlyHwp(data: Uint8Array): boolean {
  const mark = [...'HWP Document File\0'].map((c) => c.charCodeAt(0));
  for (let at = data.indexOf(mark[0]); at >= 0; at = data.indexOf(mark[0], at + 1)) {
    if (mark.every((c, i) => data[at + i] === c)) return (data[at + 36] & READ_ONLY) !== 0;
  }
  return false;
}
