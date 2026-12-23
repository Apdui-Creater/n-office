import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import JSZip from 'jszip';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { writeDocx } from '../src/word/docx.ts';
import { equation } from '../src/word/equation.ts';
import { readHwpx } from '../src/word/hwpx.ts';
import { writeMarkdown } from '../src/word/markdown.ts';
import { texOf } from '../src/word/tex.ts';
import { layOut } from '../src/word/layout.ts';
import type { Leaf, Rule, Word } from '../src/word/leaf.ts';
import type { Block, Inline, Look, Para, Table, Writing } from '../src/word/model.ts';
import type { Painter } from '../src/word/painter.ts';
import { readLeaf } from '../src/word/pdf.ts';
import { writeSlides } from '../src/word/slides.ts';
import { nodes, parse, textOf, type Node } from '../src/word/xml.ts';

/** 안쪽 깊은 곳까지 그 이름의 마디를 모두 */
const all = (node: Node, name: string): Node[] => nodes(node).flatMap((each) => [...(each.name === name ? [each] : []), ...all(each, name)]);

const textIn = (blocks: Block[]): string[] =>
  blocks.flatMap((block) => (block.kind === 'para' ? [block.inside.map((each) => (each.kind === 'text' ? each.text : each.kind === 'link' ? textIn([{ ...block, inside: each.inside }]).join('') : '')).join('')] : block.rows.flatMap(({ cells }) => cells.flatMap(({ blocks }) => textIn(blocks)))));
const tables = ({ sections }: Writing) => sections.flatMap(({ blocks }) => blocks).filter((block): block is Table => block.kind === 'table');

/** 저장한 파일이 온전한 XML 로 되어 있고, 적은 관계가 모두 있는 부품을 가리키는지 */
async function opened(data: Uint8Array | ArrayBuffer): Promise<JSZip> {
  const zip = await JSZip.loadAsync(data);
  for (const [path, file] of Object.entries(zip.files)) {
    if (!/\.(xml|rels)$/.test(path)) continue;
    const root = parse(await file.async('string'));
    if (!path.endsWith('.rels')) continue;
    const base = path.replace(/_rels\/[^/]+$/, '');
    for (const { attrs } of all(root, 'Relationship')) {
      if (attrs.TargetMode === 'External') continue;
      const target = new URL(attrs.Target, `http://x/${base}`).pathname.slice(1);
      assert.ok(zip.file(decodeURIComponent(target)), `${path}: ${attrs.Target}`);
    }
  }
  return zip;
}

test('한글 문서의 글과 표를 빠짐없이 Word 로 옮긴다', async () => {
  const data = readFileSync('tests/fixtures/elements.hwpx');
  const writing = await readHwpx(new Uint8Array(data));
  const zip = await opened(await writeDocx(writing));
  const made = parse(await zip.file('word/document.xml')!.async('string'));
  const words = new Set(all(made, 'p').map((para) => all(para, 't').map(textOf).join('').replace(/\s/g, '')));
  const source = await JSZip.loadAsync(data);
  const section = parse(await source.file('Contents/section0.xml')!.async('string'));
  const outside = ['header', 'footer', 'footNote', 'endNote'].flatMap((name) => all(section, name)).flatMap((part) => all(part, 'p'));
  const paras = all(section, 'p').filter((para) => !outside.includes(para) && !all(para, 'p').some((inner) => inner !== para));
  assert.ok(paras.length > 20);
  for (const para of paras) {
    const text = all(para, 't').map(textOf).join('').replace(/\s/g, '');
    if (text && !all(para, 'fieldBegin').length) assert.ok(words.has(text), text);
  }
  assert.equal(all(made, 'tbl').length, all(section, 'tbl').length);
});

test('여러 문단에 걸쳐 지운 글은 살리지 않고, 옮기지 못한 것을 알린다', async () => {
  const zip = await JSZip.loadAsync(readFileSync('tests/fixtures/elements.hwpx'));
  const path = Object.keys(zip.files).filter((name) => /section\d+\.xml$/.test(name)).sort().at(-1)!;
  const xml = await zip.file(path)!.async('string');
  const para = (inside: string) => `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${inside}</hp:run></hp:p>`;
  const added = [
    para('<hp:t>남긴 글<hp:deleteBegin Id="1"/>지운 첫 문단</hp:t>'),
    para('<hp:t>지운 둘째 문단</hp:t>'),
    para('<hp:t>지운 끝<hp:deleteEnd Id="1"/>다시 남긴 글<hp:unknown/></hp:t>'),
    para('<hp:ctrl><hp:hiddenComment/></hp:ctrl><hp:ctrl><hp:indexmark/></hp:ctrl><hp:t>끝</hp:t>'),
  ].join('');
  zip.file(path, xml.replace(/<\/hs:sec>\s*$/, `${added}</hs:sec>`));
  const { sections, notes } = await readHwpx(await zip.generateAsync({ type: 'uint8array' }));
  assert.deepEqual(textIn(sections.at(-1)!.blocks).slice(-4), ['남긴 글', '', '다시 남긴 글', '끝']);
  for (const what of ['고친 자취', '알 수 없는 글자', '숨은 설명', '찾아보기 표시']) assert.ok(notes[0].includes(what), what);
});

test('수식 글을 Word 수식으로 바꾼다', () => {
  const made = equation('x = {-b +- sqrt {b^2 - 4ac}} over {2a}');
  const root = parse(`<x>${made}</x>`);
  assert.equal(all(root, 'f').length, 1);
  assert.equal(all(root, 'rad').length, 1);
  assert.equal(all(root, 'sSup').length, 1);
  assert.match(all(root, 't').map(textOf).join(''), /x=.*−?b±b2.*4ac2a/);
  // 닫지 않은 괄호와 모르는 말도 멈추지 않고 옮긴다.
  assert.match(equation('sum from {i=1 over left ( ??? & "글 <&>" 글'), /글 &lt;&amp;&gt;/);
});

const blind = { weigh: async (_: unknown, __: number, words: Word[]) => words.map(() => 0), encode: async () => undefined, shoot: async () => ({ data: new Uint8Array(1), type: 'png' }), close: () => undefined } as unknown as Painter;

test('PDF 의 표와 문단을 다시 짠다', async () => {
  const doc = await getDocument({ data: new Uint8Array(readFileSync('tests/fixtures/elements.pdf')), fontExtraProperties: true, verbosity: 0, standardFontDataUrl: 'node_modules/pdfjs-dist/standard_fonts/' }).promise;
  const writing = await layOut(doc.numPages, (i) => readLeaf(doc, i, 0, blind));
  const [table, ...rest] = tables(writing);
  assert.equal(rest.length, 0, '페이지를 넘어간 표는 하나로 잇는다');
  assert.equal(table.columns.length, 4);
  assert.deepEqual(textIn([{ ...table, rows: [table.rows[1]] }]), ['2행 1열', '2행 2열', '2행 3열', '2행 4열']);
  const texts = textIn(writing.sections[0].blocks);
  assert.equal(texts.filter((text) => /^\d+번 문단입니다/.test(text)).length, 40, '두 줄로 나뉜 문단을 하나로');
  assert.ok(!texts.includes('머리말 시험'));
  assert.deepEqual(textIn(writing.sections[0].header.main!), ['머리말 시험']);
  await opened(await writeDocx(writing));
});

const word = (text: string, x: number, y: number, more: Partial<Word> = {}): Word => ({ text, x, y, w: text.length * 10, size: 10, font: '바탕', bold: false, italic: false, color: '000000', ...more });
const line = (text: string, x: number, y: number) => text.split(' ').map((each, i, all) => word(each, x + all.slice(0, i).reduce((sum, { length }) => sum + length * 10 + 5, 0), y));
const rule = (x1: number, y1: number, x2: number, y2: number): Rule => ({ x1, y1, x2, y2, width: 0.5, color: '000000' });
const leaf = (more: Partial<Leaf>): Leaf => ({ width: 595, height: 842, words: [], rules: [], fills: [], images: [], art: [], shoot: async () => ({ data: new Uint8Array(1), type: 'png' }), ...more });

const scan = { x: 0, y: 0, w: 595, h: 842, data: new Uint8Array(1), type: 'jpg' };
const drawings = (blocks: Block[]) => blocks.flatMap((block) => (block.kind === 'para' ? block.inside.filter((each) => each.kind === 'drawing') : []));

test('스캔한 페이지는 읽어 둔 글이 넉넉할 때만 그림을 뺀다', async () => {
  const few = await layOut(1, async () => leaf({ words: line('대외비 문서', 200, 420), images: [scan] }));
  assert.equal(drawings(few.sections[0].blocks).length, 1);
  assert.ok(textIn(few.sections[0].blocks).includes('대외비 문서'));
  const read = (count: number) => Array.from({ length: count }, (_, i) => line('스캔에서 읽어 둔 글자를 적은 줄이다.', 60, 100 + i * 40).map((each) => ({ ...each, hidden: true }))).flat();
  const little = await layOut(1, async () => leaf({ words: read(1), images: [scan] }));
  assert.deepEqual([drawings(little.sections[0].blocks).length, textIn(little.sections[0].blocks).join('')], [1, '']);
  const enough = await layOut(1, async () => leaf({ words: read(12), images: [scan] }));
  assert.equal(drawings(enough.sections[0].blocks).length, 0);
  assert.equal(enough.notes.length, 1);
  // 방금 읽은 글이면 몇 줄뿐이어도 빈 종이는 빼고, 읽지 못한 자리는 그림으로 남긴다.
  const missed = [{ x: 60, y: 300, w: 200, h: 14, data: new Uint8Array(1), type: 'png' }];
  const last = await layOut(1, async () => leaf({ words: read(1), images: [scan], scan: { bare: true, missed } }));
  assert.deepEqual([drawings(last.sections[0].blocks).length, textIn(last.sections[0].blocks).join('')], [1, '스캔에서 읽어 둔 글자를 적은 줄이다.']);
  assert.ok(last.sections[0].blocks.every((block) => block.kind !== 'para' || block.inside.every((each) => each.kind !== 'drawing' || each.drawing.width < 201)));
  const photo = await layOut(1, async () => leaf({ words: read(1), images: [scan], scan: { bare: false, missed } }));
  assert.deepEqual([drawings(photo.sections[0].blocks).length, textIn(photo.sections[0].blocks).join('')], [1, '']);
  assert.deepEqual(photo.notes.length, 1);
});

test('옆면에 찍은 글을 따라 스캔을 눕히지 않고, 돌려 쓴 종이는 세운다', async () => {
  const pages = await getDocument({ data: new Uint8Array(readFileSync('tests/fixtures/turned.pdf')), fontExtraProperties: true, verbosity: 0, standardFontDataUrl: 'node_modules/pdfjs-dist/standard_fonts/' }).promise;
  const [scanned, sideways] = [await readLeaf(pages, 0, 0, blind), await readLeaf(pages, 1, 0, blind)];
  assert.deepEqual([scanned.width, scanned.height], [595, 842]);
  assert.deepEqual([sideways.width, sideways.height], [842, 595]);
});

test('작은 동그라미로 그린 가운뎃점을 글로 되돌린다', async () => {
  const words = [word('인수', 60, 100), word('합병', 84, 100)];
  const { sections, notes } = await layOut(1, async () => leaf({ words, art: [{ x: 81.2, y: 95.5, w: 1.6, h: 1.6 }] }));
  assert.deepEqual([textIn(sections[0].blocks), notes], [['인수·합병'], []]);
});

test('비껴 여러 번 쓴 글, 돌린 글, 링크, 칸 안의 도장을 옮긴다', async () => {
  const doc = await getDocument({ data: new Uint8Array(readFileSync('tests/fixtures/odd.pdf')), fontExtraProperties: true, verbosity: 0, standardFontDataUrl: 'node_modules/pdfjs-dist/standard_fonts/' }).promise;
  const { sections, notes } = await layOut(1, (i) => readLeaf(doc, i, 0, blind));
  const { blocks } = sections[0];
  const texts = textIn(blocks);
  for (const text of ['Price 1,100,000,000', 'Up 90', 'Slant 45', 'Down 180', 'Flipped size', 'White title']) assert.ok(texts.some((each) => each.split('\t').includes(text)), `${text}: ${texts}`);
  const links = blocks.flatMap((block) => (block.kind === 'para' ? block.inside.flatMap((each) => (each.kind === 'text' && each.look.link ? [each] : [])) : []));
  assert.deepEqual(links.map(({ text, look }) => [text, look.link]), [['Home page', 'https://example.com/a']]);
  const [table] = tables({ sections } as Writing);
  assert.equal(drawings(table.rows[0].cells[1].blocks).length, 1);
  assert.equal(drawings(blocks).length, 1, '작은 로고');
  assert.ok(notes.some((note) => note.startsWith('그러데이션')) && notes.some((note) => note.startsWith('돌리거나')));
});

test('합친 칸과 바탕색, 글자색을 옮긴다', async () => {
  // 첫 줄은 두 칸을 합쳤고, 왼쪽 아래 두 칸도 합쳤다.
  const rules = [rule(100, 100, 300, 100), rule(100, 130, 300, 130), rule(200, 160, 300, 160), rule(100, 190, 300, 190), rule(100, 100, 100, 190), rule(300, 100, 300, 190), rule(200, 130, 200, 190)];
  const words = [word('제목', 180, 119, { color: 'FFFFFF' }), word('왼쪽', 140, 164), word('위', 210, 149), word('아래', 210, 179)];
  const [table] = tables(await layOut(1, async () => leaf({ rules, words, fills: [{ x: 100, y: 100, w: 200, h: 30, color: '003366' }] })));
  assert.deepEqual(table.rows.map(({ cells }) => cells.map(({ span, merge }) => [span, merge])), [[[2, undefined]], [[1, 'start'], [1, undefined]], [[1, 'more'], [1, undefined]]]);
  const [title] = table.rows[0].cells;
  assert.equal(title.fill, '003366');
  assert.deepEqual(title.blocks.map((block) => block.kind === 'para' && block.inside.map((each) => each.kind === 'text' && [each.text, each.look.color, each.look.fill])), [[['제목', 'FFFFFF', undefined]]]);
});

test('한 칸을 같은 색 여러 조각이 이어 칠해도 바탕색을 옮긴다', async () => {
  const rules = [rule(100, 100, 300, 100), rule(100, 130, 300, 130), rule(100, 160, 300, 160), rule(100, 100, 100, 160), rule(300, 100, 300, 160), rule(200, 130, 200, 160)];
  const words = [word('번호', 110, 119, { color: 'FFFFFF' }), word('이름', 210, 119, { color: 'FFFFFF' }), word('1', 110, 149), word('가', 210, 149)];
  const strip = (x: number, color: string) => ({ x, y: 100, w: 50, h: 30, color });
  const [table] = tables(await layOut(1, async () => leaf({ rules, words, fills: [100, 150, 200, 250].map((x) => strip(x, '003366')) })));
  assert.equal(table.rows[0].cells[0].fill, '003366');
  const [other] = tables(await layOut(1, async () => leaf({ rules, words, fills: [strip(100, 'FF0000'), strip(150, '003366'), strip(200, '003366'), strip(250, 'FF0000')] })));
  assert.equal(other.rows[0].cells[0].fill, undefined, '절반만 칠한 색은 칸의 바탕이 아니다');
});

test('줄이 바뀌며 잘린 낱말만 붙이고, 날짜로 시작하는 줄은 번호로 보지 않는다', async () => {
  const words = [
    ...line('이 규정은 증권시장 상장에 관하여 필요한 사항을 정한다.', 60, 100),
    ...line('회사가 제출하는 서류는 모두 원본으로 하고 이를 확인하여야 하는 증권', 60, 200).map((each) => ({ ...each, w: each.w * 1.05 })),
    ...line('시장 담당자는 결과를 알린다. 이 내용은 지난번에 고친 개정 2009. 1.', 60, 216).map((each) => ({ ...each, w: each.w * 1.05 })),
    ...line('28. 규정과 같다.', 60, 232),
    ...line('1. 첫째', 60, 260),
    ...line('2. 둘째', 60, 276),
  ];
  const right = Math.max(...words.map(({ x, w }) => x + w));
  for (const y of [200, 216]) {
    // 두 줄은 오른쪽 끝까지 찬 줄이다.
    const own = words.filter((each) => each.y === y);
    const gap = own.at(-1)!;
    gap.x = right - gap.w;
  }
  const { sections } = await layOut(1, async () => leaf({ words }));
  const texts = textIn(sections[0].blocks);
  assert.equal(texts.length, 4);
  assert.match(texts[1], /하는\s증권시장 담당자는.*2009\. 1\. 28\. 규정과 같다\.$/);
  assert.deepEqual(texts.slice(2), ['1. 첫째', '2. 둘째']);
});

test('두 단으로 나뉜 글은 왼쪽을 먼저 읽고 두 단 구역으로 만든다', async () => {
  const side = (name: string, x: number) => Array.from({ length: 12 }, (_, i) => line(`${name}${i} 가나다라마바사 아자차카타파하`, x, 150 + i * 16)).flat();
  const { sections } = await layOut(1, async () => leaf({ words: [...line('두 단에 걸친 제목을 가운데에 길게 적은 줄', 130, 100), ...side('왼', 60), ...side('오', 320)] }));
  assert.deepEqual(sections.map(({ columns, joined }) => [columns.count, joined]), [[1, false], [2, true]]);
  const text = textIn(sections[1].blocks).join(' ');
  assert.ok(text.indexOf('왼11') < text.indexOf('오0'));
});

test('세 단이면 두 단을 먼저 읽고 옆 단을 나중에 읽는다', async () => {
  const side = (name: string, x: number, wide: number) => Array.from({ length: 12 }, (_, i) => line(`${name}${i} ${'가나다라마바사아자차카타파하'.slice(0, wide)}`, x, 150 + i * 16)).flat();
  const { sections } = await layOut(1, async () => leaf({ width: 900, words: [...side('왼', 60, 14), ...side('중', 330, 14), ...side('옆', 660, 12)] }));
  const text = sections.flatMap(({ blocks }) => textIn(blocks)).join(' ');
  const order = ['왼0', '왼11', '중0', '중11', '옆0', '옆11'].map((each) => text.indexOf(each));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

test('페이지마다 그림 한 장인 PPT 를 만든다', async () => {
  const data = readFileSync('tests/fixtures/elements.pdf').buffer as ArrayBuffer;
  const slide = (width: number, height: number) => ({ data, width, height });
  const zip = await opened(await writeSlides([slide(595, 842), slide(842, 595)]));
  const deck = parse(await zip.file('ppt/presentation.xml')!.async('string'));
  const [{ attrs: size }] = all(deck, 'sldSz');
  assert.deepEqual([Number(size.cx), Number(size.cy)], [595 * 12700, 842 * 12700]);
  assert.equal(all(deck, 'sldId').length, 2);
  // 크기가 다른 페이지는 모양을 지켜 가운데에 놓는다.
  const wide = parse(await zip.file('ppt/slides/slide2.xml')!.async('string'));
  const picture = all(wide, 'pic')[0];
  const [ext] = all(picture, 'ext').filter(({ attrs }) => attrs.cx);
  assert.ok(Math.abs(Number(ext.attrs.cx) / Number(ext.attrs.cy) - 842 / 595) < 0.001);
});

const para = (text: string, more: Partial<Para['para']> = {}, look: Look = {}): Para => ({ kind: 'para', style: 0, para: more, look: {}, inside: [{ kind: 'text', text, look }] });
const paper = (blocks: Block[], lists: Writing['lists'] = []): Writing => ({
  styles: [{ name: '', para: {}, look: { size: 10 } }],
  lists,
  notes: [],
  sections: [{ width: 595, height: 842, margin: { top: 0, right: 0, bottom: 0, left: 0, header: 0, footer: 0, gutter: 0 }, columns: { count: 1, gap: 0, line: false }, joined: false, header: { main: [] }, footer: { main: [] }, blocks }],
});
const markdown = (blocks: Block[], lists?: Writing['lists']) => writeMarkdown(paper(blocks, lists)).text.trimEnd();
const cell = (text: string, more: Partial<Table['rows'][0]['cells'][0]> = {}) => ({ span: 1, borders: {}, blocks: [para(text)], ...more });
const grid = (...rows: ReturnType<typeof cell>[][]): Table => ({ kind: 'table', columns: [], margin: { top: 0, right: 0, bottom: 0, left: 0 }, rows: rows.map((cells) => ({ height: 10, cells })) });

test('한글 문서의 글을 빠짐없이 Markdown 으로 옮긴다', async () => {
  const writing = await readHwpx(new Uint8Array(readFileSync('tests/fixtures/elements.hwpx')));
  const { text, notes } = writeMarkdown(writing);
  const bare = text.replace(/\s|\\/g, '');
  for (const each of textIn(writing.sections.flatMap(({ blocks }) => blocks))) assert.ok(bare.includes(each.replace(/\s/g, '')), each);
  assert.match(text, /^# 1\. 제1장 표와 그림$/m);
  assert.match(text, /\| 2행 1열 \| 2행 2열 \| 2행 3열 \| 2행 4열 \|/);
  assert.match(text, /각주가 달린 문장입니다\.\[\^1\]/);
  assert.match(text, /^\[\^1\]: 각주 내용/m);
  assert.ok(text.includes('$x=\\frac{-b±\\sqrt{{b}^{2}-4ac}}{2a}$'));
  assert.ok(notes.includes('그림 1개는 넣지 않고 자리만 표시함'));
});

test('Markdown 의 제목은 개요, 장과 절, 글자 크기로 정한다', () => {
  assert.equal(
    markdown([para('시험 규정', { align: 'center' }), para('제1장 총칙'), para('제1장에서 정한 것은 다음과 같다.'), para('큰 제목', {}, { size: 20 }), para('작은 제목', {}, { size: 14 }), para('개요', { outline: 2 }), para('이 글은 개요를 쓴 본문이다', { outline: 0 }), para('본문입니다. '.repeat(20))]),
    ['# 시험 규정', '## 제1장 총칙', '제1장에서 정한 것은 다음과 같다.', '# 큰 제목', '## 작은 제목', '### 개요', '이 글은 개요를 쓴 본문이다', '본문입니다. '.repeat(20).trim()].join('\n\n'),
  );
});

test('Markdown 의 번호는 한글에서 보이는 대로 세고, 안쪽 목록은 들여 쓴다', () => {
  const lists = [[{ format: 'decimal', text: '%1.', start: 1 }, { format: 'bullet', text: '•', start: 1 }], [{ format: 'ganada', text: '%1.', start: 1 }, { format: 'decimal', text: '%1-%2)', start: 3 }]];
  const at = (id: number, level: number) => ({ list: { id, level } });
  assert.equal(markdown([para('하나', at(0, 0)), para('안', at(0, 1)), para('둘', at(0, 0))], lists), '1. 하나\n   - 안\n2. 둘');
  assert.equal(markdown([para('목적', at(1, 0)), para('안', at(1, 1)), para('범위', at(1, 0)), para('안', at(1, 1))], lists), '가. 목적\n\n가-3) 안\n\n나. 범위\n\n나-3) 안');
});

test('수식이나 그림만 있는 항목도 번호를 차지한다', () => {
  const lists = [[{ format: 'decimal', text: '%1.', start: 1 }]];
  const own = { list: { id: 0, level: 0 } };
  const only = (each: Inline): Para => ({ ...para('', own), inside: [each] });
  const math = only({ kind: 'math', xml: equation('sum _{i=1} ^{n} x_i') });
  const picture = only({ kind: 'drawing', drawing: { kind: 'picture', data: new Uint8Array(), type: 'png', width: 50, height: 50 } } as Inline);
  assert.equal(markdown([math, para('둘', own), picture, para('넷', own)], lists), '1. $\\sum_{i=1}^{n} {x}_{i}$\n2. 둘\n3. (그림)\n4. 넷');
  assert.equal(markdown([para('하나', own), para('', own), para('셋', own)], lists), '1. 하나\n\n3\\. 셋');
  assert.equal(markdown([grid([{ ...cell(''), blocks: [math, para('둘', own)] }, cell('값')])], lists).split('\n')[0], '| 1. $\\sum_{i=1}^{n} {x}_{i}$<br>2. 둘 | 값 |');
});

test('합계, 적분, 곱셈의 본문을 빠뜨리지 않는다', () => {
  for (const [script, tex] of [
    ['sum _{i=1} ^{n} x_i', '\\sum_{i=1}^{n} {x}_{i}'],
    ['sum from {i=1} to n {x_i ^2} + 1', '\\sum_{i=1}^{n} {x}_{i}^{2}+1'],
    ['int _0 ^1 {f(x)} dx', '\\int_{0}^{1} f(x)dx'],
    ['prod _{k=1} ^n {1 over k}', '\\prod_{k=1}^{n} \\frac{1}{k}'],
    ['matrix{sum & b # c & d}', '\\begin{matrix}\\sum  & b \\\\ c & d\\end{matrix}'],
  ]) assert.equal(texOf(equation(script)), tex);
});

test('글에 든 기호가 Markdown 표시가 되지 않는다', () => {
  assert.equal(markdown([para('1~3, 5~7 *별표* a_b _밑줄_ <b> <개정 2020> $5')]), '1\\~3, 5\\~7 \\*별표\\* a_b \\_밑줄\\_ \\<b> <개정 2020> \\$5');
  assert.equal(markdown([para('# 번호'), para('> 화살표'), para('2026. 12. 23.'), para('1. 2. 두 번'), para('• 점')]), '\\# 번호\n\n\\> 화살표\n\n2026\\. 12. 23.\n\n1\\. 2. 두 번\n\n- 점');
  assert.equal(markdown([para('[별표](서식)과 [별표 1]')]), '\\[별표](서식)과 [별표 1]');
});

test('굵은 글이 글자와 맞닿아 별표가 드러날 자리는 꾸미지 않는다', () => {
  const words = (...parts: [string, Look?][]): Para => ({ ...para(''), inside: parts.map(([text, look = {}]) => ({ kind: 'text', text, look })) });
  assert.equal(markdown([words(['매우 '], ['굵게 ', { bold: true }], ['씀'])]), '매우 **굵게** 씀');
  assert.equal(markdown([words(['회사', { bold: true }], ['는 '], ['(주)', { bold: true }], ['는'])]), '**회사**는 (주)는');
  assert.equal(markdown([words(['10m'], ['2', { raise: 'superscript' }])]), '10m<sup>2</sup>');
});

test('Markdown 표는 합친 칸을 비우고, 네모 하나는 인용으로 적는다', () => {
  const table = grid([cell('구분', { span: 2 }), cell('a|b')], [cell('위', { merge: 'start' }), cell('1'), cell('2')], [cell('', { merge: 'more' }), cell('3'), { ...cell(''), blocks: [para('첫 줄'), para('둘째 줄')] }]);
  assert.equal(markdown([table]), '| 구분 |  | a\\|b |\n| --- | --- | --- |\n| 위 | 1 | 2 |\n|  | 3 | 첫 줄<br>둘째 줄 |');
  assert.equal(markdown([grid([{ ...cell(''), blocks: [para('가'), para('나')] }])]), '> 가\n>\n> 나');
});

test('Markdown 이 다시 셀 번호는 목록으로 두지 않는다', () => {
  assert.equal(markdown(['1. 갑', '2. 을', '4. 정', '5. 무', '1. 갑', '1) 가', '2) 나'].map((text) => para(text))), '1. 갑\n\n2. 을\n\n4\\. 정\n\n5. 무\n\n1\\. 갑\n\n1) 가\n\n2) 나');
  const lists = Array.from({ length: 2 }, () => [{ format: 'decimal', text: '%1.', start: 1 }, { format: 'decimal', text: '%2.', start: 3 }]);
  const at = (id: number, level = 0) => ({ list: { id, level } });
  assert.equal(markdown([para('하나', at(0)), para('둘', at(0)), para('새 하나', at(1)), para('새 둘', at(1))], lists), '1. 하나\n2. 둘\n\n1\\. 새 하나\n\n2. 새 둘');
  // 1 이 아닌 번호로 시작하는 안쪽 목록은 빈 줄이 있어야 목록이 된다.
  assert.equal(markdown([para('하나', at(0)), para('안', at(0, 1)), para('안', at(0, 1))], lists), '1. 하나\n\n   3. 안\n   4. 안');
});

test('문단 안에서 줄을 바꾼 뒤의 기호도 글로 남긴다', () => {
  assert.equal(markdown([para('다음과 같다.\n- 첫째\n1. 둘째\n\n# 셋째\n')]), '다음과 같다.\\\n\\- 첫째\\\n1\\. 둘째\\\n\\# 셋째');
  assert.equal(markdown([para('합계\n---')]), '합계\\\n\\---');
  assert.equal(markdown([para('+'), para('#'), para('-')]), '\\+\n\n\\#\n\n\\-');
  assert.equal(markdown([para('하나\n- 둘', { list: { id: 0, level: 0 } })], [[{ format: 'bullet', text: '•', start: 1 }]]), '- 하나\\\n  \\- 둘');
  assert.equal(markdown([para('1. - 안쪽')]), '1. \\- 안쪽');
});

test('수식의 괄호 이름과 가로줄 없는 분수를 옮긴다', () => {
  assert.equal(texOf(equation('LEFT lceil x RIGHT rceil')), '\\left\\lceil x \\right\\rceil');
  assert.equal(texOf(equation('a atop b')), '{a \\atop b}');
  assert.equal(texOf(equation('LEFT foo x RIGHT )')), '\\left. foox \\right)');
});

test('각주 바로 뒤의 괄호와 쌍점을 링크나 각주 내용으로 읽히지 않게 한다', () => {
  const noted = (before: string, after: string): Block => {
    const block = para(before);
    block.inside = [...(before ? block.inside : []), { kind: 'note', blocks: [para('설명')] } as Inline, { kind: 'text', text: after, look: {} }];
    return block;
  };
  assert.equal(markdown([noted('대주', '(이하 "갑")')]), '대주[^1]\\(이하 "갑")\n\n[^1]: 설명');
  assert.equal(markdown([noted('', ': 갑')]), '[^1]\\: 갑\n\n[^1]: 설명');
});
