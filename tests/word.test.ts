import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import JSZip from 'jszip';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { writeDocx } from '../src/word/docx.ts';
import { equation } from '../src/word/equation.ts';
import { readHwpx } from '../src/word/hwpx.ts';
import { layOut } from '../src/word/layout.ts';
import type { Leaf, Rule, Word } from '../src/word/leaf.ts';
import type { Block, Table, Writing } from '../src/word/model.ts';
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
  assert.equal(rest.length, 0, '쪽을 넘어간 표는 하나로 잇는다');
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

test('스캔한 쪽은 읽어 둔 글이 넉넉할 때만 그림을 뺀다', async () => {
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

test('쪽마다 그림 한 장인 PPT 를 만든다', async () => {
  const data = readFileSync('tests/fixtures/elements.pdf').buffer as ArrayBuffer;
  const slide = (width: number, height: number) => ({ data, width, height });
  const zip = await opened(await writeSlides([slide(595, 842), slide(842, 595)]));
  const deck = parse(await zip.file('ppt/presentation.xml')!.async('string'));
  const [{ attrs: size }] = all(deck, 'sldSz');
  assert.deepEqual([Number(size.cx), Number(size.cy)], [595 * 12700, 842 * 12700]);
  assert.equal(all(deck, 'sldId').length, 2);
  // 크기가 다른 쪽은 모양을 지켜 가운데에 놓는다.
  const wide = parse(await zip.file('ppt/slides/slide2.xml')!.async('string'));
  const picture = all(wide, 'pic')[0];
  const [ext] = all(picture, 'ext').filter(({ attrs }) => attrs.cx);
  assert.ok(Math.abs(Number(ext.attrs.cx) / Number(ext.attrs.cy) - 842 / 595) < 0.001);
});
