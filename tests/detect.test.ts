import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectFormat } from '../src/detect.ts';
import { DocumentError } from '../src/errors.ts';

const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

/** 이름만 있는 ZIP. 형식을 가릴 때는 목록만 보므로 내용은 비워 둔다. */
function zip(...names: string[]): Uint8Array {
  const local = bytes('PK\x03\x04').length;
  const entries = names.map((name) => {
    const entry = new Uint8Array(46 + name.length);
    entry.set([0x50, 0x4b, 1, 2]);
    entry[28] = name.length;
    entry.set(bytes(name), 46);
    return entry;
  });
  const end = new Uint8Array(22);
  end.set([0x50, 0x4b, 5, 6]);
  end[16] = local;
  return Uint8Array.from([...bytes('PK\x03\x04'), ...entries.flatMap((e) => [...e]), ...end]);
}

/** 머리글(512바이트) 뒤에 디렉터리 항목만 있는 OLE 파일 */
function ole(...names: string[]): Uint8Array {
  const data = new Uint8Array(512 + 128 * names.length);
  data.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  names.forEach((name, i) => {
    [...name].forEach((c, k) => (data[512 + i * 128 + k * 2] = c.charCodeAt(0)));
    data[512 + i * 128 + 64] = name.length * 2 + 2;
  });
  return data;
}

const titleOf = (data: Uint8Array): string => {
  try {
    return detectFormat(data);
  } catch (error) {
    assert.ok(error instanceof DocumentError);
    return error.title;
  }
};

test('내용으로 형식을 가린다', () => {
  assert.equal(titleOf(ole('Root Entry', 'FileHeader', 'DocInfo')), 'hwp');
  assert.equal(titleOf(bytes('HWP Document File V3.00 ')), 'hwp');
  assert.equal(titleOf(zip('mimetype', 'Contents/content.hpf')), 'hwpx');
  assert.equal(titleOf(zip('[Content_Types].xml', 'ppt/presentation.xml')), 'pptx');
  assert.equal(titleOf(zip('[Content_Types].xml', 'word/document.xml')), 'docx');
  assert.equal(titleOf(zip('[Content_Types].xml', 'xl/workbook.xml')), 'xlsx');
  assert.equal(titleOf(bytes('\n%PDF-1.7\n')), 'pdf');
});

test('열 수 없는 파일은 이유를 알려 준다', () => {
  assert.equal(titleOf(new Uint8Array()), '빈 파일입니다');
  assert.equal(titleOf(bytes('\x9b DRMONE  This Document is encrypted')), '회사 보안(DRM)으로 보호된 문서입니다');
  assert.equal(titleOf(ole('Root Entry', 'EncryptedPackage')), '암호가 걸린 문서입니다');
  assert.equal(titleOf(ole('Root Entry', 'PowerPoint Document')), '옛 형식의 문서입니다');
  assert.equal(titleOf(bytes('PK\x03\x04cut')), '문서를 열 수 없습니다');
  assert.equal(titleOf(bytes('hello')), '지원하지 않는 형식입니다');
});
