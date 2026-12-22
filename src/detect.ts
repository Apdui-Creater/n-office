import { DocumentError, locked } from './errors.ts';

export type Format = 'hwp' | 'hwpx' | 'pptx' | 'pdf' | 'docx';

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

const isExcel = () =>
  new DocumentError('지원하지 않는 형식입니다', '엑셀 문서는 N-office에서 열지 않습니다. 엑셀에서 열어 주세요.');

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
    if (hasOleEntry(data, 'PowerPoint Document') || hasOleEntry(data, 'WordDocument')) {
      throw new DocumentError(
        '옛 형식의 문서입니다',
        '이 문서는 현재 지원하지 않는 형식입니다. 원래 프로그램에서 PPTX나 DOCX로 저장한 뒤 열어 주세요.',
      );
    }
    if (hasOleEntry(data, 'Workbook')) throw isExcel();
  }

  if (startsWith(data, ascii('PK'))) {
    const names = zipNames(data);
    if (names.has('Contents/content.hpf')) return 'hwpx';
    if (names.has('ppt/presentation.xml')) return 'pptx'; // 한쇼도 이 구조면 같은 엔진으로 연다
    if (names.has('word/document.xml')) return 'docx';
    if (names.has('xl/workbook.xml')) throw isExcel();
    if (names.size === 0) {
      throw new DocumentError('문서를 열 수 없습니다', '파일이 중간에 잘렸거나 손상됐습니다. 원본을 다시 받아 열어 주세요.');
    }
  }

  throw new DocumentError('지원하지 않는 형식입니다', 'HWP, HWPX, PPTX, PDF, DOCX 문서를 열 수 있습니다.');
}
