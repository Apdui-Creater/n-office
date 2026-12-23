import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import JSZip from 'jszip';
import { edits } from '../src/compare/diff.ts';
import { redline } from '../src/compare/redline.ts';

const DATE = '2026-12-23T17:00:00Z';
const run = (text: string, look = '') => `<w:r>${look && `<w:rPr>${look}</w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (text: string, properties = '') => `<w:p>${properties && `<w:pPr>${properties}</w:pPr>`}${run(text)}</w:p>`;
const row = (...cells: string[]) => `<w:tr>${cells.map((text) => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${text.split('/').map((each) => p(each)).join('')}</w:tc>`).join('')}</w:tr>`;
const table = (...rows: string[]) => `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>${rows.join('')}</w:tbl>`;

async function docx(body: string, parts: Record<string, string> = {}): Promise<ArrayBuffer> {
  const zip = new JSZip();
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr/></w:body></w:document>`);
  for (const [name, inside] of Object.entries(parts)) zip.file(name, inside);
  return zip.generateAsync({ type: 'arraybuffer' });
}
async function marked(before: ArrayBuffer, after: ArrayBuffer): Promise<{ xml: string; count: number; notes: string[] }> {
  const { data, count, notes } = await redline(before, after, DATE);
  const xml = await (await JSZip.loadAsync(data)).file('word/document.xml')!.async('string');
  return { xml, count, notes };
}
/** 넣고 지운 글을 +[ ], -[ ] 로, 문단 끝을 넣고 지운 것을 +¶, -¶ 로 적은 짧은 글 */
const brief = (xml: string) =>
  xml
    .replace(/<w:rPr><w:(ins|del) [^>]*\/>.*?<\/w:rPr>/g, (_, state) => (state === 'ins' ? '+¶' : '-¶'))
    .replace(/<w:trPr>.*?<w:(ins|del) [^>]*\/><\/w:trPr>/g, (_, state) => (state === 'ins' ? '+행 ' : '-행 '))
    .replace(/<w:(ins|del) [^>]*>(.*?)<\/w:\1>/g, (_, state, inside) => `${state === 'ins' ? '+' : '-'}[${inside.replace(/<[^>]*>/g, '')}]`)
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]*>/g, '')
    .trimEnd();

test('고친 낱말만 변경 내용으로 적고 글자 모양을 지킴', async () => {
  const before = await docx(`<w:p>${run('회사는 매월 ')}${run('10일까지 보고한다.', '<w:b/>')}</w:p>`);
  const after = await docx(`<w:p>${run('회사는 매월 ')}${run('15일까지 감사에게 보고한다.', '<w:b/>')}</w:p>`);
  const { xml, count } = await marked(before, after);
  assert.equal(brief(xml), '회사는 매월 -[10일까지]+[15일까지 감사에게] 보고한다.');
  assert.equal(count, 1);
  assert.match(xml, /<w:ins [^>]*><w:r><w:rPr><w:b\/><\/w:rPr><w:t xml:space="preserve">15일까지 감사에게<\/w:t><\/w:r><\/w:ins>/);
  assert.match(xml, new RegExp(`w:author="N-Vkit" w:date="${DATE}"`));
});

test('넣고 지운 문단은 되돌려도 빈 줄이 남지 않게 문단 끝을 적음', async () => {
  const { xml } = await marked(await docx(p('첫 문단입니다.') + p('사라질 문단입니다.') + p('끝 문단입니다.')), await docx(p('첫 문단입니다.') + p('끝 문단입니다.') + p('새로 넣은 문단입니다.')));
  assert.equal(brief(xml), '첫 문단입니다.\n-¶-[사라질 문단입니다.]\n+¶끝 문단입니다.\n+[새로 넣은 문단입니다.]');
});

test('표는 행과 칸을 맞추어, 달라진 칸 안에만 적음', async () => {
  const before = table(row('구분', '금액'), row('매출', '100'), row('원가', '70'), row('비고', '없음'));
  const after = table(row('구분', '금액'), row('매출', '250'), row('비고', '없음'), row('영업이익', '30/전년보다 늘어남'));
  const { xml } = await marked(await docx(before + p('끝')), await docx(after + p('끝')));
  assert.equal(brief(xml), '구분\n금액\n매출\n-[100]+[250]\n-행 -¶-[원가]\n-¶-[70]\n비고\n없음\n+행 +¶+[영업이익]\n+¶+[30]\n+¶+[전년보다 늘어남]\n끝');
});

test('번호와 건너뛴 글을 알리고, 남아 있던 변경 내용은 적용한 것으로 봄', async () => {
  const mark = `w:id="1" w:author="홍길동" w:date="${DATE}"`;
  const after = await docx(`<w:p><w:pPr><w:rPr><w:del ${mark}/></w:rPr></w:pPr>${run('앞 ')}<w:del ${mark}><w:r><w:delText>지운 글</w:delText></w:r></w:del></w:p><w:p><w:ins ${mark}>${run('새 글')}</w:ins></w:p>`, {
    'word/header1.xml': `<w:hdr xmlns:w="x">${p('새 머리말')}</w:hdr>`,
  });
  const { xml, notes } = await marked(await docx(p('앞 옛 글')), after);
  assert.equal(brief(xml), '앞 -[옛]+[새] 글');
  assert.equal(xml.includes('홍길동'), false);
  assert.deepEqual(notes, ['머리말이나 꼬리말의 글도 다르지만 표시하지 못함', '원본에 남아 있던 변경 내용은 모두 적용한 것으로 봄']);
});

test('편집을 제한한 문서와 바뀐 글이 없는 문서는 만들지 않음', async () => {
  const locked = { 'word/settings.xml': '<w:settings xmlns:w="x"><w:documentProtection w:edit="readOnly" w:enforcement="1"/></w:settings>' };
  await assert.rejects(redline(await docx(p('가')), await docx(p('나'), locked), DATE), /편집을 제한해 둔/);
  await assert.rejects(redline(await docx(p('가 나')), await docx(p('가나')), DATE), /바뀐 글이 없음/);
});

test('형식이 섞인 표본에서도 적용하면 뒤 문서, 되돌리면 앞 문서가 됨', async () => {
  const [before, after] = ['rule-before', 'rule-after'].map((name) => new Uint8Array(readFileSync(`tests/fixtures/${name}.docx`)).buffer);
  // 두 글이 다르면 redline 이 스스로 멈춘다.
  assert.equal((await redline(before, after, DATE)).count, 8);
});

test('고치는 차례대로 바꾸면 앞 글이 뒤 글이 되고, 토막끼리 겹치지 않음', () => {
  let seed = 11;
  const random = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8) % n;
  const words = ['가나', '다라마', '바', 'a', 'a', 'shall', '하여야', '하여', '제2조(정의)'];
  const tight = (text: string) => text.replace(/\s+/g, '');
  for (let round = 0; round < 3000; round++) {
    const old = Array.from({ length: 1 + random(9) }, () => words[random(words.length)]);
    const now = old.flatMap((word) => (random(4) ? [word] : random(2) ? [] : [word, words[random(words.length)]]));
    const [a, b] = [old.join(random(4) ? ' ' : ''), now.join(' ')];
    let made = '';
    let at = 0;
    for (const { removed, added } of edits(a, b)) {
      assert.ok(removed[0] >= at, `${a} / ${b}`);
      made += a.slice(at, removed[0]) + b.slice(...added);
      [, at] = removed;
    }
    assert.equal(tight(made + a.slice(at)), tight(b), `${a} / ${b}`);
  }
});

const sdt = (inside: string) => `<w:sdt><w:sdtPr><w:id w:val="7"/></w:sdtPr><w:sdtContent>${inside}</w:sdtContent></w:sdt>`;

test('콘텐츠 컨트롤에 든 행과 칸도 견주고 잃지 않음', async () => {
  const cell = (text: string) => `<w:tc><w:tcPr/>${p(text)}</w:tc>`;
  const form = (name: string, ...more: string[]) => table(sdt(row('구분', '금액') + `<w:tr>${cell('담당')}${sdt(cell(name))}</w:tr>` + more.join('')));
  const { xml } = await marked(await docx(form('홍길동 과장', row('비고', '없음')) + p('끝')), await docx(form('김영희 과장') + p('끝')));
  assert.equal(brief(xml), '구분\n금액\n담당\n-[홍길동]+[김영희] 과장\n-행 -¶-[비고]\n-¶-[없음]\n끝');
});

const field = (...texts: string[]) => `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>HYPERLINK</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${texts.map((text) => run(text)).join('')}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;

test('필드 가운데를 지우면 필드의 글을 통째로 바꾼 것으로 적음', async () => {
  const line = (title: string) => `<w:p>${run('목차: ')}${field(title, ' 3')}${run(' 끝')}</w:p>`;
  const { xml, count } = await marked(await docx(line('제1장 일반 총칙')), await docx(line('제1장 총칙')));
  assert.equal(brief(xml).replace('HYPERLINK', ''), '목차: -[제1장 일반 총칙 3]+[제1장 총칙 3] 끝');
  assert.equal(count, 1);
});

test('여러 문단에 걸친 목차에서도 지운 글이 제자리에 남음', async () => {
  const mark = (kind: string) => `<w:r><w:fldChar w:fldCharType="${kind}"/></w:r>`;
  const toc = (title: string) => `<w:p>${mark('begin')}${mark('separate')}${run(title)}</w:p><w:p>${run('제2장 여신')}${mark('end')}</w:p>`;
  const { xml } = await marked(await docx(toc('제1장 일반 총칙')), await docx(toc('제1장 총칙')));
  assert.equal(brief(xml), '제1장 -[일반 ]총칙\n제2장 여신');
});

test('새로 넣은 빈 표를 표시하고, 수식과 기호가 다르면 알림', async () => {
  const added = await marked(await docx(p('가') + p('나')), await docx(p('가') + table(row('', '')) + p('나')));
  assert.equal(added.count, 1);
  assert.match(added.xml, /<w:trPr><w:ins /);
  const sign = (char: string) => `<w:p><w:r><w:sym w:font="Wingdings" w:char="${char}"/></w:r></w:p>`;
  await assert.rejects(redline(await docx(sign('F0A8') + p('가')), await docx(sign('F0FE') + p('가')), DATE), /수식이나 기호, 덧말만 다름/);
  const ruby = (text: string) => `<w:p><w:r><w:ruby><w:rt>${run(text)}</w:rt><w:rubyBase>${run('漢')}</w:rubyBase></w:ruby></w:r>${run('가')}</w:p>`;
  await assert.rejects(redline(await docx(ruby('한')), await docx(ruby('간')), DATE), /덧말만 다름/);
});
