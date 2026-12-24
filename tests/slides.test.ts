import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import { buildDeck, Deck, type Pick } from '../src/deck/build.ts';

const original = readFileSync('tests/fixtures/elements.pptx');

/** 시험 문서의 글과 설정을 바꾼 다른 파일 */
async function changed(change: (path: string, xml: string) => string): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(original);
  for (const path of Object.keys(zip.files)) if (/\.(xml|rels)$/.test(path)) zip.file(path, change(path, await zip.file(path)!.async('string')));
  return zip.generateAsync({ type: 'uint8array' });
}

async function make(sources: Uint8Array[], picks: [source: number, index: number][]) {
  const decks = await Promise.all(sources.map((data) => Deck.open(data)));
  const made = await buildDeck(decks, picks.map(([source, index]): Pick => ({ source, index })));
  return { ...made, zip: await JSZip.loadAsync(made.data), deck: await Deck.open(made.data) };
}

const textOf = async (deck: Deck, at: number) => (await deck.text(deck.slides[at].path)).replace(/<[^>]*>/g, ' ');
const files = (zip: JSZip, pattern: RegExp) => Object.keys(zip.files).filter((path) => pattern.test(path));

/** 가리키는 부품이 모두 있고, 적어 둔 형식이 부품과 짝이 맞는가 */
async function whole(zip: JSZip): Promise<void> {
  const types = await zip.file('[Content_Types].xml')!.async('string');
  for (const [, path] of types.matchAll(/PartName="\/([^"]*)"/g)) assert.ok(zip.file(path), path);
  const reached = new Set<string>();
  for (const path of files(zip, /\.rels$/)) {
    for (const [tag] of (await zip.file(path)!.async('string')).matchAll(/<Relationship [^>]*>/g)) {
      if (tag.includes('External')) continue;
      const target = posix.normalize(posix.join(posix.dirname(path), '..', /Target="([^"]*)"/.exec(tag)![1]));
      assert.ok(zip.file(target), `${path} → ${target}`);
      reached.add(target);
    }
  }
  for (const path of files(zip, /[^/]$/)) if (!/\.rels$|^\[Content_Types\]/.test(path)) assert.ok(reached.has(path), `아무도 가리키지 않는 ${path}`);
}

test('순서를 바꿔도 슬라이드의 내용과 노트가 그대로다', async () => {
  const { deck, zip, changes } = await make([original], [[0, 1], [0, 0]]);
  await whole(zip);
  assert.deepEqual(changes, []);
  assert.match(await textOf(deck, 0), /표와 차트/);
  assert.match(await textOf(deck, 1), /발표 자료 시험/);
  const before = await Deck.open(original);
  assert.equal(await deck.text(deck.slides[1].path), await before.text(before.slides[0].path));
  const note = await deck.linkTo(deck.slides[1].path, 'notesSlide');
  assert.match(await deck.text(note!), /첫 슬라이드 발표노트/);
  assert.equal(await deck.linkTo(note!, 'slide'), deck.slides[1].path);
});

test('뺀 슬라이드의 글, 노트, 차트는 새 파일에 남지 않는다', async () => {
  const first = await make([original], [[0, 0]]);
  await whole(first.zip);
  assert.equal(files(first.zip, /charts|embeddings/).filter((path) => !path.endsWith('/')).length, 0);
  const second = await make([original], [[0, 1]]);
  assert.equal(files(second.zip, /notesSlides\/.*xml$|docProps\/thumbnail/).length, 0);
  for (const path of files(second.zip, /\.xml$/)) assert.doesNotMatch(await second.zip.file(path)!.async('string'), /발표 자료 시험|첫 슬라이드 발표노트/, path);
});

test('레이아웃에 든 단추가 가리켜도 뺀 슬라이드는 딸려 오지 않는다', async () => {
  const button = '<p:cNvPr id="1" name=""><a:hlinkClick xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" r:id="rId99" action="ppaction://hlinksldjump"/></p:cNvPr>';
  const source = await changed((path, xml) => {
    if (/slideLayouts\/_rels\//.test(path)) return xml.replace('</Relationships>', '<Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide1.xml"/></Relationships>');
    return /slideLayouts\/slideLayout\d+\.xml$/.test(path) ? xml.replace(/<p:cNvPr id="1" name=""\s*(?:\/>|><\/p:cNvPr>)/, button) : xml;
  });
  const layoutOf = async (deck: Deck) => deck.text((await deck.linkTo(deck.slides[0].path, 'slideLayout'))!);
  assert.match(await layoutOf(await Deck.open(source)), /hlinkClick/);
  for (const sources of [[source], [original, source]]) {
    const { zip, deck, changes } = await make(sources, sources.length > 1 ? [[1, 1], [0, 1]] : [[0, 1]]);
    await whole(zip);
    assert.deepEqual(changes, ['links']);
    assert.equal(files(zip, /slides\/slide\d+\.xml$/).length, sources.length);
    assert.doesNotMatch(await layoutOf(deck), /hlinkClick/);
    for (const path of files(zip, /\.xml$/)) assert.doesNotMatch(await zip.file(path)!.async('string'), /발표 자료 시험|첫 슬라이드 발표노트/, path);
  }
  const { zip, deck, changes } = await make([source], [[0, 1], [0, 0]]);
  await whole(zip);
  assert.deepEqual(changes, []);
  assert.equal(await deck.linkTo((await deck.linkTo(deck.slides[0].path, 'slideLayout'))!, 'slide'), deck.slides[1].path);
});

test('수정 이력은 옮기지 않고, 이름이 %로 적힌 그림은 찾아 옮긴다', async () => {
  const zip = await JSZip.loadAsync(original);
  const main = 'ppt/_rels/presentation.xml.rels';
  const slide = 'ppt/slides/_rels/slide1.xml.rels';
  const add = async (path: string, relation: string) => zip.file(path, (await zip.file(path)!.async('string')).replace('</Relationships>', `${relation}</Relationships>`));
  zip.file('ppt/changesInfos/changesInfo1.xml', '<x name="고친 사람"/>');
  zip.file('ppt/media/그림.png', new Uint8Array([1, 2, 3]));
  const types = '[Content_Types].xml';
  zip.file(types, (await zip.file(types)!.async('string')).replace(/(<Types[^>]*>)/, '$1<Default Extension="png" ContentType="image/png"/>'));
  await add(main, '<Relationship Id="rId98" Type="http://schemas.microsoft.com/office/2016/11/relationships/changesInfo" Target="changesInfos/changesInfo1.xml"/>');
  await add(slide, `<Relationship Id="rId97" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${encodeURIComponent('그림')}.png"/>`);
  const source = await zip.generateAsync({ type: 'uint8array' });
  const made = await make([source], [[0, 0]]);
  await whole(made.zip);
  assert.deepEqual(made.changes, []);
  assert.equal(files(made.zip, /changesInfo/).length, 0);
  assert.equal(files(made.zip, /그림\.png$/).length, 1);
  await add(slide, '<Relationship Id="rId96" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/none.png"/>');
  assert.deepEqual((await make([await zip.generateAsync({ type: 'uint8array' })], [[0, 0]])).changes, ['missing']);
});

test('같은 슬라이드를 또 넣으면 차트와 노트를 따로 만든다', async () => {
  const { deck, zip } = await make([original], [[0, 1], [0, 1], [0, 0], [0, 0]]);
  await whole(zip);
  assert.equal(files(zip, /charts\/chart\d+\.xml$/).length, 2);
  assert.equal(files(zip, /notesSlides\/notesSlide\d+\.xml$/).length, 2);
  assert.equal(new Set(deck.slides.map(({ id }) => id)).size, 4);
});

test('다른 파일을 이으면 제 디자인을 가져오고, 번호가 겹치지 않는다', async () => {
  const other = await changed((_, xml) => xml.replaceAll('발표 자료 시험', '둘째 파일').replace(/(<p:sldSz cx=")\d+/, '$112192000'));
  const { deck, zip, changes } = await make([original, other], [[0, 0], [1, 0], [0, 1], [1, 1]]);
  await whole(zip);
  assert.deepEqual(changes, ['size']);
  assert.match(await textOf(deck, 1), /둘째 파일/);
  assert.equal(files(zip, /slideMasters\/slideMaster\d+\.xml$/).length, 2);
  assert.equal(files(zip, /notesMasters\/notesMaster\d+\.xml$/).length, 1);
  const masters = await Promise.all(files(zip, /slideMasters\/slideMaster\d+\.xml$/).map((path) => zip.file(path)!.async('string')));
  const ids = [deck.xml, ...masters].flatMap((xml) => [...xml.matchAll(/<p:sld(?:Master|Layout)Id [^>]*?\bid="(\d+)"/g)].map(([, id]) => id));
  assert.equal(new Set(ids).size, ids.length);
});

test('구역, 재구성한 쇼, 빠진 슬라이드로 가는 단추를 정리하고 알린다', async () => {
  const other = await changed((path, xml) => {
    if (path === 'ppt/presentation.xml') {
      const section = '<p:extLst><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}"><p14:sectionLst xmlns:p14="x"><p14:section name="앞" id="{1}"><p14:sldIdLst><p14:sldId id="256"/></p14:sldIdLst></p14:section></p14:sectionLst></p:ext></p:extLst>';
      return xml.replace(/<p:notesSz[^>]*>/, (tag) => `${tag}<p:custShowLst><p:custShow name="짧게" id="0"><p:sldLst><p:sld r:id="rId9"/></p:sldLst></p:custShow></p:custShowLst>`).replace(/<p:extLst>.*<\/p:extLst>/s, '').replace('</p:presentation>', `${section}</p:presentation>`);
    }
    if (path === 'ppt/slides/slide1.xml') return xml.replace(/<p:cNvPr [^>]*?(\/?)>/, (tag, closed) => (closed ? `${tag.slice(0, -2)}><a:hlinkClick r:id="rId77" action="ppaction://hlinksldjump"/></p:cNvPr>` : tag));
    if (path === 'ppt/slides/_rels/slide1.xml.rels') return xml.replace('</Relationships>', '<Relationship Id="rId77" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slide2.xml"/></Relationships>');
    return xml;
  });
  const { deck, zip, changes } = await make([other], [[0, 0]]);
  await whole(zip);
  assert.deepEqual([...changes].sort(), ['links', 'sections', 'shows']);
  assert.doesNotMatch(deck.xml, /sectionLst|custShow|<p:extLst>/);
  assert.doesNotMatch(await deck.text(deck.slides[0].path), /rId77/);
  const both = await make([other], [[0, 1], [0, 0]]);
  assert.equal(both.changes.includes('links'), false);
  assert.equal(await both.deck.linkTo(both.deck.slides[1].path, 'slide'), both.deck.slides[0].path);
});

test('수정을 막아 둔 발표 파일은 다루지 않는다', async () => {
  const locked = await changed((path, xml) => (path === 'ppt/presentation.xml' ? xml.replace(/<p:notesSz[^>]*>/, (tag) => `${tag}<p:modifyVerifier cryptProviderType="rsaAES"/>`) : xml));
  await assert.rejects(Deck.open(locked), (error: { title?: string }) => /수정하지 못하게/.test(error.title ?? ''));
});
