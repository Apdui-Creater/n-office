import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { degrees, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFString, decodePDFRawStream, StandardFonts } from '@cantoo/pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { assemble, openSource, type PageRef } from '../src/pdf/assemble.ts';
import { finish, type Finish } from '../src/pdf/finish.ts';
import { turned, type Placed } from '../src/pdf/marks.ts';
import { photoPdf } from '../src/pdf/photos.ts';
import { fieldsOf, formPages, lineAt, linesOf, snap } from '../src/pdf/sheet.ts';
import { clearWhite } from '../src/pdf/stamp.ts';

const N = (name: string) => PDFName.of(name);
const font = async () => new Uint8Array(readFileSync('node_modules/@expo-google-fonts/noto-sans-kr/400Regular/NotoSansKR_400Regular.ttf'));
const open = (data: Uint8Array, password = '') => getDocument({ data: data.slice(), password, verbosity: 0 }).promise;

async function run(doc: PDFDocument, last: Finish, turns: number[] = []): Promise<Uint8Array> {
  const source = await openSource((await doc.save({ updateFieldAppearances: false })).slice().buffer, 'a', '');
  const pages = doc.getPages().map((_, index) => ({ source: 0, index, turns: turns[index] ?? 0 }));
  return (await assemble([source], pages, (target) => finish(target, last, { font }))).data;
}

const mark = (more: Partial<Placed>): Placed => ({ kind: 'text', rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.05 }, text: '', color: '#d12828', size: 10, away: 0, ...more });

/** 보이는 방향으로 읽은 글과 자리 */
async function seen(data: Uint8Array, number: number) {
  const page = await (await open(data)).getPage(number);
  const { width, height, transform: [a, b, c, d, e, f] } = page.getViewport({ scale: 1 });
  const { items } = await page.getTextContent();
  return items.flatMap((item) => {
    if (!('str' in item) || !item.str) return [];
    const [p, q, , , x, y] = item.transform;
    return [{ text: item.str, x: (a * x + c * y + e) / width, y: (b * x + d * y + f) / height, turn: Math.round((Math.atan2(b * p + d * q, a * p + c * q) * 2) / Math.PI + 4) % 4 }];
  });
}

test('한글과 한자를 적고, 페이지를 돌리면 얹은 글도 함께 돌아간다', async () => {
  const doc = await PDFDocument.create();
  for (const turn of [0, 90, 180, 270]) doc.addPage([400, 600]).setRotation(degrees(turn));
  const text = '검토 金善厚\n둘째 줄';
  const straight = await run(doc, { marks: [0, 1, 2, 3].map(() => [mark({ text })]) });
  for (const number of [1, 2, 3, 4]) {
    const [first, second] = await seen(straight, number);
    assert.deepEqual([first.text, second.text], text.split('\n'));
    assert.ok(Math.abs(first.x - 0.1) < 0.001 && first.y > 0.2 && first.y < 0.23 && second.y > first.y && first.turn === 0, JSON.stringify(first));
  }
  // 얹은 뒤 오른쪽으로 한 번 돌린 페이지
  const rotated = await seen(await run(doc, { marks: [[mark({ text, away: 1 })], [], [], []] }, [1]), 1);
  const spot = turned({ x: 0.1, y: 0.2, w: 0, h: 0 }, 1);
  assert.equal(rotated[0].turn, 1);
  assert.ok(Math.abs(rotated[0].x - spot.x) < 0.03 && Math.abs(rotated[0].y - spot.y) < 0.001, JSON.stringify([rotated[0], spot]));
});

test('글꼴에 없는 글자는 깨진 채로 저장하지 않는다', async () => {
  const doc = await PDFDocument.create();
  doc.addPage();
  await assert.rejects(run(doc, { marks: [[mark({ text: '좋음 😀' })]] }), { title: /😀/ });
});

test('형광펜과 메모는 다른 프로그램도 읽는 표시로 넣는다', async () => {
  const doc = await PDFDocument.create();
  doc.addPage([400, 600]).setRotation(degrees(90));
  const data = await run(doc, { marks: [[mark({ kind: 'light', color: '#ffe14d' }), mark({ kind: 'memo', text: '확인 바람' })]] });
  const annots = await (await (await open(data)).getPage(1)).getAnnotations();
  assert.deepEqual(annots.map(({ subtype }) => subtype), ['Highlight', 'Text']);
  assert.equal(annots[1].contentsObj.str, '확인 바람');
  // 600×400 으로 보이는 페이지의 (60, 80)에서 180×20
  assert.deepEqual(annots[0].rect.map(Math.round), [80, 60, 100, 240]);
  assert.ok(annots.every(({ hasAppearance }) => hasAppearance));
});

async function formDoc(): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([500, 700]);
  const form = doc.getForm();
  const name = form.createTextField('사람.이름');
  name.addToPage(page, { x: 40, y: 560, width: 200, height: 22 });
  const memo = form.createTextField('memo');
  memo.enableMultiline();
  memo.addToPage(page, { x: 40, y: 460, width: 220, height: 80 });
  form.createCheckBox('agree').addToPage(page, { x: 40, y: 390, width: 16, height: 16 });
  const sex = form.createRadioGroup('sex');
  sex.addOptionToPage('M', page, { x: 80, y: 390, width: 16, height: 16 });
  sex.addOptionToPage('F', page, { x: 110, y: 390, width: 16, height: 16 });
  const bank = form.createDropdown('bank');
  bank.addToPage(page, { x: 40, y: 350, width: 140, height: 22 });
  bank.acroField.dict.set(N('Opt'), doc.context.obj([['01', '하나은행'], ['02', '국민은행']].map((pair) => pair.map((text) => PDFHexString.fromText(text)))));
  for (const [field, da] of [[name, '0 g /Helv 11 Tf'], [memo, '0 g /Helv 0 Tf'], [bank, '0 g /Helv 11 Tf']] as const) {
    for (const dict of [field.acroField.dict, ...field.acroField.getWidgets().map((widget) => widget.dict)]) dict.set(N('DA'), PDFString.of(da));
  }
  form.acroForm.dict.set(N('NeedAppearances'), doc.context.obj(true));
  return doc;
}

test('양식을 채우면 값과 보이는 모양이 함께 바뀐다', async () => {
  const answers = new Map<string, string | string[]>([['사람.이름', '홍길동 洪吉童'], ['memo', '첫 줄\n둘째 줄'], ['agree', 'Yes'], ['sex', 'F'], ['bank', ['02']]]);
  const data = await run(await formDoc(), { answers });
  const pdf = await open(data);
  assert.deepEqual([...(await formPages(pdf))], [0]);
  const fields = await fieldsOf({ doc: pdf, index: 0, turns: 0 });
  const value = (name: string) => [fields.find((field) => field.name === name)!.value].flat().join();
  assert.deepEqual(['사람.이름', 'memo', 'agree', 'sex', 'bank'].map(value), ['홍길동 洪吉童', '첫 줄\n둘째 줄', 'Yes', 'F', '02']);

  const made = await PDFDocument.load(data);
  const form = made.getForm();
  assert.equal(form.acroForm.dict.get(N('NeedAppearances')), undefined);
  assert.equal(form.getTextField('사람.이름').acroField.getDefaultAppearance(), '0 g /Helv 11 Tf');
  const look = (name: string) => {
    const [widget] = form.getField(name).acroField.getWidgets();
    return new TextDecoder('latin1').decode(decodePDFRawStream(made.context.lookup(widget.getNormalAppearance() as never, PDFRawStream)).decode());
  };
  assert.match(look('사람.이름'), /\b11 Tf/);
  assert.match(look('memo'), /\b12 Tf/); // 큰 칸에 두 글자를 적어도 칸만큼 커지지 않는다
  const states = form.getField('sex').acroField.getWidgets().map(({ dict }) => String(dict.get(N('AS'))));
  assert.deepEqual(states, ['/Off', '/1']);
});

test('이름이 같은 칸은 모두 채운다', async () => {
  const doc = await formDoc();
  const page = doc.getPage(0);
  const twin = doc.getForm().createTextField('twin');
  twin.addToPage(page, { x: 300, y: 200, width: 100, height: 20 });
  twin.acroField.dict.set(N('T'), PDFHexString.fromText('memo'));
  const pdf = await open(await run(doc, { answers: new Map([['memo', '같은 글']]) }));
  const values = (await fieldsOf({ doc: pdf, index: 0, turns: 0 })).filter(({ name }) => name === 'memo').map(({ value }) => value);
  assert.deepEqual(values, ['같은 글', '같은 글']);
});

test('이름이 같고 값이 다른 체크 칸은 고른 것만 켠다', async () => {
  const doc = await formDoc();
  const page = doc.getPage(0);
  for (const [i, on] of ['A', 'B'].entries()) {
    const box = doc.getForm().createCheckBox(`box${i}`);
    box.addToPage(page, { x: 300 + i * 30, y: 200, width: 16, height: 16 });
    box.acroField.dict.set(N('T'), PDFHexString.fromText('box'));
    const looks = box.acroField.getWidgets()[0].dict.lookup(N('AP'), PDFDict).lookup(N('N'), PDFDict);
    looks.set(N(on), looks.get(N('Yes'))!);
    looks.delete(N('Yes'));
  }
  const pdf = await open(await run(doc, { answers: new Map([['box', 'B']]) }));
  const values = (await fieldsOf({ doc: pdf, index: 0, turns: 0 })).filter(({ name }) => name === 'box').map(({ on, value }) => [on, value]);
  assert.deepEqual(values, [['A', ''], ['B', 'B']]);
  await assert.rejects(run(doc, { answers: new Map([['box', 'C']]) }), { title: /채우지 못함/ });
});

test('손대지 않은 칸에 문제가 있어도 다른 칸을 채운다', async () => {
  const doc = await formDoc();
  const code = doc.getForm().createTextField('code');
  code.setText('123456789');
  code.addToPage(doc.getPage(0), { x: 300, y: 200, width: 100, height: 20 });
  code.acroField.setMaxLength(4);
  const odd = doc.getForm().createTextField('odd');
  odd.addToPage(doc.getPage(0), { x: 300, y: 240, width: 100, height: 20 });
  odd.acroField.dict.set(N('V'), PDFHexString.fromText('웃음 😀'));
  const pdf = await open(await run(doc, { answers: new Map([['memo', '새 글']]) }));
  const value = async (name: string) => (await fieldsOf({ doc: pdf, index: 0, turns: 0 })).find((field) => field.name === name)!.value;
  assert.deepEqual([await value('memo'), await value('code'), await value('odd')], ['새 글', '123456789', '웃음 😀']);
  await assert.rejects(run(doc, { answers: new Map([['code', '12345']]) }), { title: /4자/ });
});

test('고르는 칸을 그리지 못해도 값은 그대로 둔다', async () => {
  const doc = await formDoc();
  const bank = doc.getForm().createDropdown('odd');
  bank.addToPage(doc.getPage(0), { x: 300, y: 200, width: 100, height: 20 });
  bank.acroField.dict.set(N('Opt'), doc.context.obj([[PDFString.of('01'), PDFHexString.fromText('우리 😀')], [PDFString.of('02'), PDFHexString.fromText('국민')]]));
  bank.acroField.dict.set(N('V'), PDFString.of('01'));
  const made = await PDFDocument.load(await run(doc, { answers: new Map([['memo', '새 글']]) }));
  assert.equal(made.getForm().getDropdown('odd').acroField.dict.lookup(N('V'), PDFHexString).decodeText(), '01');
});

test('목록 칸은 고른 항목이 보이게 그린다', async () => {
  const doc = await PDFDocument.create();
  const list = doc.getForm().createOptionList('list');
  list.addOptions(Array.from({ length: 20 }, (_, i) => `item ${i + 1}`));
  list.addToPage(doc.addPage([300, 300]), { x: 20, y: 20, width: 100, height: 60 });
  for (const dict of [list.acroField.dict, ...list.acroField.getWidgets().map((widget) => widget.dict)]) dict.set(N('DA'), PDFString.of('0 g /Helv 0 Tf'));
  for (const [item, top] of [[2, 0], [10, 9], [20, 18]]) {
    const made = await PDFDocument.load(await run(doc, { answers: new Map([['list', [`item ${item}`]]]) }));
    const field = made.getForm().getOptionList('list');
    assert.equal(field.getOptions().length, 20);
    assert.deepEqual(field.getSelected(), [`item ${item}`]);
    assert.equal(String(field.acroField.dict.get(N('TI'))), String(top));
  }
});

test('돌아간 페이지에서도 양식 칸의 자리를 찾는다', async () => {
  const doc = await formDoc();
  doc.getPage(0).setRotation(degrees(90));
  const pdf = await open(await doc.save({ updateFieldAppearances: false }));
  const [name] = await fieldsOf({ doc: pdf, index: 0, turns: 0 });
  const round = ({ x, y, w, h }: { x: number; y: number; w: number; h: number }) => [x * 700, y * 500, w * 700, h * 500].map(Math.round);
  assert.deepEqual(round(name.rect), [560, 40, 23, 201]);
});

test('암호를 건 새 파일은 그 암호로만 열리고 제한은 없다', async () => {
  const doc = await PDFDocument.create();
  doc.addPage().drawText('locked');
  const data = await run(doc, { secret: '비밀 1234' });
  await assert.rejects(open(data), /password/i);
  await assert.rejects(open(data, '1234'), /password/i);
  const pdf = await open(data, '비밀 1234');
  assert.equal([...(await pdf.getPermissions())!].length, 8);
  // 우리 도구로 다시 풀 수 있다.
  const source = await openSource(data.slice().buffer, 'a', '비밀 1234');
  const { data: free } = await assemble([source], [{ source: 0, index: 0, turns: 0 }]);
  assert.equal((await seen(free, 1))[0].text, 'locked');
});

/** 파일 안의 모든 것을 푼 글 */
function insides(doc: PDFDocument): string {
  const text = (value: Uint8Array) => new TextDecoder('latin1').decode(value);
  return doc.context.enumerateIndirectObjects().map(([, object]) => {
    if (!(object instanceof PDFRawStream)) return object.toString();
    return `${object.dict} ${object.dict.get(N('Subtype')) === N('Image') ? '' : text(decodePDFRawStream(object).decode())}`;
  }).join('\n');
}

test('가린 페이지의 글, 양식 값, 책갈피, 제목은 새 파일 어디에도 없다', async () => {
  const doc = await PDFDocument.create();
  const helvetica = await doc.embedFont(StandardFonts.Helvetica);
  doc.setTitle('SECRET title');
  const pages = [0, 1, 2].map((i) => {
    const page = doc.addPage([400, 600]);
    page.drawText(i === 1 ? 'SECRET 900101' : `open ${i}`, { x: 40, y: 500, font: helvetica });
    return page;
  });
  const field = doc.getForm().createTextField('SECRETfield');
  field.setText('SECRET value');
  field.addToPage(pages[1], { x: 40, y: 300, width: 100, height: 20 });
  const { context } = doc;
  const [root, first, inner] = [context.nextRef(), context.nextRef(), context.nextRef()];
  context.assign(root, context.obj({ Type: 'Outlines', First: first, Last: first, Count: 2 }));
  context.assign(first, context.obj({ Title: PDFString.of('SECRET mark'), Parent: root, Dest: [pages[1].ref, 'Fit'], First: inner, Last: inner, Count: 1 }));
  context.assign(inner, context.obj({ Title: PDFString.of('open mark'), Parent: first, Dest: [pages[2].ref, 'Fit'] }));
  doc.catalog.set(N('Outlines'), root);
  assert.match(insides(await PDFDocument.load(await doc.save())), /SECRET/);

  const sources = [await openSource((await doc.save()).slice().buffer, 'SECRET.pdf', '')];
  const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg=='), (letter) => letter.charCodeAt(0));
  const sheet = { width: 400, height: 600 };
  const cover = await openSource(await photoPdf([{ data: png.buffer, kind: 'png', size: sheet, sheet }], { size: 'photo', way: 'auto', margin: 10 }), '', '');
  sources.push({ ...cover, cover: true });
  const refs: PageRef[] = [{ source: 0, index: 0, turns: 0 }, { source: 1, index: 0, turns: 0 }, { source: 0, index: 2, turns: 0 }];
  const { data } = await assemble(sources, refs);
  const made = await PDFDocument.load(data);
  assert.doesNotMatch(insides(made), /SECRET|534543524554/i);
  assert.deepEqual(made.getPages().map((page) => page.getWidth()), [400, 400, 400]);
  assert.deepEqual((await (await open(data)).getOutline()).map(({ title }) => title), ['open mark']);
  assert.ok(made.getPage(1).node.Resources()!.lookup(N('XObject'), PDFDict).keys().length === 1);
  assert.equal(made.getPage(1).node.lookup(N('Annots'), PDFArray).size(), 0);
});

test('그은 자리를 글줄에 맞춘다', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 600]);
  page.drawText('first line of words', { x: 40, y: 500, size: 12 });
  page.drawText('second line of words', { x: 40, y: 480, size: 12 });
  const pdf = await open(await doc.save());
  const lines = await linesOf({ doc: pdf, index: 0, turns: 0 });
  const near = (y: number) => (value: { y: number; h: number }) => value.y * 600 < y && (value.y + value.h) * 600 > y;
  const both = snap({ x: 0.05, y: 0.14, w: 0.2, h: 0.07 }, lines);
  assert.equal(both.length, 2);
  assert.ok(near(96)(both[0]) && near(116)(both[1]));
  assert.ok(Math.abs(both[0].x - 0.1) < 0.001 && Math.abs(both[0].x + both[0].w - 0.25) < 0.001);
  assert.equal(snap({ x: 0.12, y: 0.16, w: 0.1, h: 0.001 }, lines).length, 1);
  const empty = { x: 0.1, y: 0.5, w: 0.2, h: 0.1 };
  assert.deepEqual(snap(empty, lines), [empty]);
  // 펜은 줄 바로 옆이나 살짝 위에 대도 그 줄을 고르고, 멀면 고르지 않는다.
  const [line] = lines;
  assert.equal(lineAt(line.x + line.w / 2, line.y - line.h * 0.2, lines), line);
  assert.equal(lineAt(line.x - 0.02, line.y + line.h / 2, lines), line);
  assert.equal(lineAt(line.x, 0.99, lines), undefined);
});

test('흰 종이는 비치고 도장은 남는다', () => {
  const data = new Uint8ClampedArray([255, 255, 255, 255, 200, 30, 30, 255, 0, 0, 0, 255]);
  clearWhite(data);
  assert.deepEqual([data[3], data[7], data[11]], [0, 255, 255]);
});
