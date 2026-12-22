import { PDFArray, PDFBool, PDFCheckBox, PDFDict, PDFDropdown, PDFHexString, PDFName, PDFNumber, PDFOptionList, PDFString, PDFTextField, type PDFDocument, type PDFField, type PDFFont, type PDFObject } from '@cantoo/pdf-lib';
import { DocumentError } from '../errors.ts';
import type { Letters } from './letters.ts';

/** 양식 칸 이름마다 적은 값. 체크와 고르기는 문서가 정한 값을 적는다. */
export type Answers = Map<string, string | string[]>;

const N = (name: string) => PDFName.of(name);
/** 글자 크기를 정하지 않은 칸에서 쓰는 가장 큰 크기 */
const LARGEST = 12;

/** 양식 칸을 채운다. 값과 함께 보이는 모양도 만들어 어느 프로그램에서나 보이게 한다. */
export async function fillForm(doc: PDFDocument, answers: Answers, letters: () => Promise<Letters>): Promise<void> {
  const form = doc.getForm();
  const root = form.acroForm.dict;
  const redraw = root.lookup(N('NeedAppearances')) === PDFBool.True;
  let whole = true;
  // 이름이 같은 칸이 여럿이면 그중 하나만 켜질 수 있다. 하나도 켜지지 않은 이름만 남긴다.
  const lit = new Map<string, boolean>();
  for (const field of form.getFields()) {
    const answer = answers.get(field.getName());
    if (answer !== undefined) lit.set(field.getName(), (await fill(field, answer, letters)) || !!lit.get(field.getName()));
    else if (redraw && !(await refresh(field, letters))) whole = false;
  }
  for (const [name, done] of lit) if (!done) throw new DocumentError(`양식 칸 "${name}"을 채우지 못함`, '');
  // 이 표시가 남으면 여는 프로그램이 모양을 제 글꼴로 다시 만들어 한글이 깨질 수 있다. 모양이 없는 칸이 남았을 때만 둔다.
  if (whole) root.delete(N('NeedAppearances'));
}

/** 고르는 칸에서 고른 것이 이 칸에 없으면 false */
async function fill(field: PDFField, answer: string | string[], letters: () => Promise<Letters>): Promise<boolean> {
  if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
    await choose(field, [answer].flat(), letters);
    return true;
  }
  const text = [answer].flat().join('');
  if (!(field instanceof PDFTextField)) return check(field, text);
  const longest = field.getMaxLength();
  if (longest !== undefined && text.length > longest) throw new DocumentError(`양식 칸 "${field.getName()}"에는 ${longest}자까지 적을 수 있음`, '');
  field.acroField.dict.delete(N('RV')); // 꾸민 글이 남으면 예전 내용이 보인다
  field.disableRichFormatting();
  field.setText(text || undefined);
  await show(field, text, letters);
  return true;
}

/** 손대지 않은 칸은 적혀 있던 값으로 모양만 만든다. 만들 수 없으면 있던 모양을 둔다. 보일 모양이 아예 없으면 false */
async function refresh(field: PDFField, letters: () => Promise<Letters>): Promise<boolean> {
  const { dict } = field.acroField;
  const looks = () => field.acroField.getWidgets().every((widget) => !!widget.getAppearances()?.normal);
  const text = textIn(field.acroField.getInheritableAttribute(N('V')));
  try {
    if (field instanceof PDFTextField && text && !field.isRichFormatted()) await show(field, text, letters);
    else if ((field instanceof PDFDropdown || field instanceof PDFOptionList) && dict.has(N('V'))) await choose(field, field.getSelected(), letters);
    else return !text || looks();
    return true;
  } catch (error) {
    console.warn(error);
    return looks();
  }
}

/** 보이는 모양만 새 글꼴로 만든다. 다른 프로그램에서 다시 고칠 때 쓸 글꼴 설정은 그대로 둔다. */
async function show(field: PDFTextField | PDFDropdown | PDFOptionList, text: string, letters: () => Promise<Letters>): Promise<void> {
  const { font, check } = await letters();
  check(text);
  const dicts = [field.acroField.dict, ...field.acroField.getWidgets().map(({ dict }) => dict)];
  const before = dicts.map((dict) => dict.get(N('DA')));
  // 칸에 적지 않은 글꼴 설정은 위쪽 마디나 양식 전체의 것을 쓴다.
  const given = field.acroField.getInheritableAttribute(N('DA')) ?? field.doc.getForm().acroForm.dict.get(N('DA'));
  if (given && !before.some(Boolean)) dicts[0].set(N('DA'), given);
  try {
    // 글꼴 이름이 비어 있으면 pdf-lib 가 크기를 읽지 못한다.
    for (const dict of dicts) {
      const da = textIn(dict.lookup(N('DA')));
      if (da) dict.set(N('DA'), PDFString.of(da.replace(/\/\S*\s+([\d.]+)\s+Tf/, '/F $1 Tf')));
    }
    if (field instanceof PDFOptionList && !dicts.some((dict) => sizeIn(dict.lookup(N('DA'))) > 0))
      for (const dict of dicts) dict.set(N('DA'), PDFString.of(`0 g /F ${LARGEST} Tf`));
    const sized = dicts.some((dict) => sizeIn(dict.lookup(N('DA'))) > 0);
    if (field instanceof PDFOptionList) scroll(field, font, Math.max(...dicts.map((dict) => sizeIn(dict.lookup(N('DA'))))));
    else field.updateAppearances(font);
    if (field instanceof PDFTextField && field.isMultiline() && !sized && dicts.some((dict) => sizeIn(dict.lookup(N('DA'))) > LARGEST)) {
      for (const dict of dicts) dict.set(N('DA'), PDFString.of(`0 g /F ${LARGEST} Tf`));
      field.updateAppearances(font);
    }
  } finally {
    for (const [i, dict] of dicts.entries()) {
      const da = before[i];
      if (da) dict.set(N('DA'), da);
      else dict.delete(N('DA'));
    }
  }
}

/** 고른 항목이 칸 아래로 밀려 보이지 않으면, 그것이 보이는 줄부터 그린다. */
function scroll(field: PDFOptionList, font: PDFFont, size: number): void {
  const { dict } = field.acroField;
  const options = optionsOf(field).map(([, name]) => name);
  const chosen = options.findIndex((name) => field.getSelected().includes(name));
  const height = Math.min(...field.acroField.getWidgets().map((widget) => widget.getRectangle().height)) - 4;
  // pdf-lib 는 글자 높이의 1.2배씩 내려가며 적는다.
  const rows = Math.max(1, Math.floor(height / (font.heightAtSize(size) * 1.2)));
  const top = chosen < rows ? 0 : Math.min(chosen, options.length - rows);
  const before = dict.get(N('Opt'));
  dict.set(N('Opt'), doc(field).obj(options.slice(top).map((name) => PDFHexString.fromText(name))));
  try {
    field.updateAppearances(font);
  } finally {
    if (before) dict.set(N('Opt'), before);
    else dict.delete(N('Opt'));
  }
  dict.set(N('TI'), PDFNumber.of(top));
}

const doc = (field: PDFField) => field.doc.context;

function sizeIn(da: PDFObject | undefined): number {
  return Number(/(\d*\.?\d+)\s+Tf/.exec(textIn(da))?.[1] ?? 0);
}

/** 고르는 칸은 저장하는 값과 보이는 글이 다를 수 있다. 보이는 글로 모양을 만든 뒤 값을 적는다. */
async function choose(field: PDFDropdown | PDFOptionList, values: string[], letters: () => Promise<Letters>): Promise<void> {
  const { dict } = field.acroField;
  const options = optionsOf(field);
  const text = (values: string[]) => {
    const made = values.map((value) => PDFHexString.fromText(value));
    if (made.length === 1) dict.set(N('V'), made[0]);
    else if (made.length) dict.set(N('V'), doc(field).obj(made));
    else dict.delete(N('V'));
  };
  const shown = values.map((value) => options.find(([own]) => own === value)?.[1] ?? value);
  text(shown);
  try {
    await show(field, (field instanceof PDFOptionList ? options.map(([, name]) => name) : shown).join(''), letters);
  } finally {
    text(values); // 그리지 못해도 보이는 글이 값으로 남지 않게 한다
  }
  const chosen = options.flatMap(([own], i) => (values.includes(own) ? [i] : []));
  if (chosen.length) dict.set(N('I'), doc(field).obj(chosen.map((i) => PDFNumber.of(i))));
  else dict.delete(N('I'));
}

const textIn = (value: PDFObject | undefined) => (value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : '');

function optionsOf(field: PDFField): [value: string, name: string][] {
  const list = field.acroField.getInheritableAttribute(N('Opt'));
  const found = list && doc(field).lookup(list);
  if (!(found instanceof PDFArray)) return [];
  return Array.from({ length: found.size() }, (_, i) => {
    const item = found.lookup(i);
    return item instanceof PDFArray ? [textIn(item.lookup(0)), textIn(item.lookup(1))] : [textIn(item), textIn(item)];
  });
}

/** 체크 칸과 하나만 고르는 칸. value 가 비면 끈다. 값은 모양의 이름이거나, 칸 차례대로 적힌 목록(Opt)의 글이다. */
function check(field: PDFField, value: string): boolean {
  const off = N('Off');
  const options = optionsOf(field);
  let now: PDFName | undefined;
  let bare = true;
  for (const [i, { dict }] of field.acroField.getWidgets().entries()) {
    const looks = dict.lookup(N('AP'));
    const normal = looks instanceof PDFDict ? looks.lookup(N('N')) : undefined;
    const own = normal instanceof PDFDict ? normal.keys().find((key) => key !== off) : undefined;
    // 목록이 있으면 모양의 이름은 차례를 적은 숫자일 뿐이다.
    const on = !!value && !!own && (options.length ? options[i]?.[0] : own.decodeText()) === value;
    if (own) bare = false;
    if (on) now = own;
    dict.set(N('AS'), on ? own : off);
  }
  if (value && bare && field instanceof PDFCheckBox) {
    // 문서에 모양이 없는 칸은 모양부터 만들어야 켤 수 있다.
    field.defaultUpdateAppearances();
    field.check();
    return true;
  }
  field.acroField.dict.set(N('V'), now ?? off);
  return !value || !!now;
}
