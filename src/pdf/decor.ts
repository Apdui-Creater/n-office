import type { PDFDocumentProxy } from 'pdfjs-dist';
import { check, heading, imagePick, labelled, note, pills, places, slider, textField } from '../fields.ts';
import type { Rect } from '../images/edit.ts';
import { button, element } from '../dom.ts';
import type { Stamp } from './finish.ts';
import type { Level } from './shrink.ts';

/** 페이지를 꾸미는 도구. 하는 차례대로 적는다. */
export type Decor = 'compress' | 'trim' | 'mark' | 'number';
export const DECORS: Decor[] = ['compress', 'trim', 'mark', 'number'];

export const startDecor = () => ({
  trim: { by: 'auto' as 'auto' | 'sides', keep: 5, top: '10', bottom: '10', left: '10', right: '10' },
  mark: { text: '', image: undefined as Blob | undefined, size: 12, color: '#808080', opacity: 30, tilt: true, place: 4 as number | 'tile' },
  number: { form: 'plain' as 'plain' | 'dash' | 'total', place: 7, size: 11, start: '1', skip: false },
  compress: { level: 'normal' as Level },
});
export type DecorOptions = ReturnType<typeof startDecor>;

const FORMS = [['1', 'plain'], ['- 1 -', 'dash'], ['1 / 10', 'total']] as const;
const LEVEL_NAMES = [['약하게', 'light'], ['보통', 'normal'], ['강하게', 'strong']] as const;

export function decorProblem(decor: Decor, o: DecorOptions): string {
  if (decor === 'mark' && !o.mark.text.trim() && !o.mark.image) return '넣을 글을 적거나 그림을 고르세요.';
  if (decor === 'number' && !o.number.start) return '첫 번호를 적어 주세요.';
  if (decor === 'trim' && o.trim.by === 'sides' && ![o.trim.top, o.trim.bottom, o.trim.left, o.trim.right].some(Number)) return '자를 만큼을 적어 주세요.';
  return '';
}

/** 여러 단계 칸에 적을 짧은 설명 */
export function decorSummary(decor: Decor, { trim, mark, number, compress }: DecorOptions): string {
  switch (decor) {
    case 'trim':
      return trim.by === 'auto' ? `흰 여백을 ${trim.keep}mm만 남김` : `위 ${trim.top || 0}, 아래 ${trim.bottom || 0}, 왼쪽 ${trim.left || 0}, 오른쪽 ${trim.right || 0}mm`;
    case 'mark':
      return mark.image ? '고른 그림' : `"${mark.text.trim()}"`;
    case 'number':
      return `${FORMS.find(([, form]) => form === number.form)![0]} · ${number.start}번부터`;
    case 'compress':
      return LEVEL_NAMES.find(([, level]) => level === compress.level)![0];
  }
}

/** changed 는 값이 바뀔 때, redraw 는 칸까지 새로 그려야 할 때 부른다. */
export function decorPanel(decor: Decor, o: DecorOptions, changed: () => void, redraw: () => void): Node[] {
  const { trim, mark, number, compress } = o;
  const digits = (value: string, length: number) => value.replace(/\D/g, '').slice(0, length);
  switch (decor) {
    case 'trim': {
      const side = (text: string, key: 'top' | 'bottom' | 'left' | 'right') =>
        textField(text, trim[key], (value) => ((trim[key] = digits(value, 3)), changed(), trim[key]), { unit: 'mm', placeholder: '0' });
      return [
        pills('방법', [['흰 여백 자동', 'auto'], ['직접 적기', 'sides']] as const, trim.by, (value) => ((trim.by = value), redraw())),
        ...(trim.by === 'auto'
          ? [pills('남길 여백', [['남기지 않음', 0], ['5mm 남김', 5], ['10mm 남김', 10]] as const, trim.keep, (value) => ((trim.keep = value), redraw())), note('페이지마다 글과 그림이 있는 곳을 찾아 자릅니다.')]
          : [side('위', 'top'), side('아래', 'bottom'), side('왼쪽', 'left'), side('오른쪽', 'right')]),
        note('자른 곳은 보이지 않을 뿐 파일에는 남습니다. 숨길 내용이 있으면 이 도구를 쓰지 마세요.'),
      ];
    }
    case 'mark': {
      const color = element('input', { type: 'color', value: mark.color });
      color.oninput = () => ((mark.color = color.value), changed());
      return [
        ...(mark.image
          ? [button('그림 빼고 글 넣기', () => ((mark.image = undefined), redraw()))]
          : [
              textField('넣을 글', mark.text, (value) => ((mark.text = value), changed(), value), { placeholder: '예: 대외비', maxLength: 60 }),
              labelled('글자 색', color),
              ...imagePick('글 대신 그림 넣기', (image) => ((mark.image = image), redraw())),
            ]),
        slider('크기', mark.size, 3, 60, (value) => ((mark.size = value), changed())),
        slider('진하기', mark.opacity, 5, 100, (value) => ((mark.opacity = value), changed())),
        check('비스듬히 기울이기', mark.tilt, (value) => ((mark.tilt = value), changed())),
        heading('자리'),
        places(mark.place, (place) => ((mark.place = place), redraw())),
        pills('되풀이', [['전체에 되풀이', 'tile']] as const, mark.place, () => ((mark.place = 'tile'), redraw())),
      ];
    }
    case 'number':
      return [
        heading('모양'),
        pills('모양', FORMS, number.form, (value) => ((number.form = value), redraw())),
        pills('글자 크기', [['작게', 9], ['보통', 11], ['크게', 14]] as const, number.size, (value) => ((number.size = value), redraw())),
        textField('첫 번호', number.start, (value) => ((number.start = digits(value, 5)), changed(), number.start)),
        check('첫 페이지에는 적지 않기', number.skip, (value) => ((number.skip = value), changed())),
        heading('자리'),
        places(number.place, (place) => ((number.place = place), redraw()), [0, 1, 2, 6, 7, 8]),
        note('이미 적힌 페이지 번호는 지우지 않습니다.'),
      ];
    case 'compress':
      return [
        pills('정도', LEVEL_NAMES, compress.level, (value) => ((compress.level = value), redraw())),
        note({ light: '인쇄해도 거의 차이가 없습니다.', normal: '화면으로 보기에 알맞습니다.', strong: '가장 작아지지만 사진이 흐려집니다.' }[compress.level]),
        note('문서 안의 사진만 다시 줄입니다. 글자는 그대로이고, 사진이 없는 문서는 거의 줄지 않습니다.'),
      ];
  }
}

/** 페이지마다 적을 번호 */
export function numbersFor({ form, start, skip }: DecorOptions['number'], count: number): string[] {
  const first = Number(start);
  return Array.from({ length: count }, (_, i) => {
    if (skip && !i) return '';
    const number = first + i;
    return form === 'plain' ? `${number}` : form === 'dash' ? `- ${number} -` : `${number} / ${first + count - 1}`;
  });
}

/** 글이나 그림으로 만든 워터마크 한 장. 화면의 작은 그림과 새 PDF 가 함께 쓴다. */
export interface MarkImage extends Omit<Stamp, 'png'> {
  canvas: HTMLCanvasElement;
}

const TEXT_HEIGHT = 200;
const LONGEST = 3000;

export async function markImage({ text, image, size, color, opacity, tilt, place }: DecorOptions['mark']): Promise<MarkImage> {
  let source: { draw: (pen: CanvasRenderingContext2D) => void; width: number; height: number };
  if (image) {
    const picture = await createImageBitmap(image).catch(() => {
      throw new Error('워터마크 그림을 읽을 수 없습니다');
    });
    const scale = Math.min(1, LONGEST / 2 / Math.max(picture.width, picture.height));
    source = { draw: (pen) => pen.drawImage(picture, 0, 0, source.width, source.height), width: picture.width * scale, height: picture.height * scale };
  } else {
    const font = (height: number) => `700 ${height}px 'Malgun Gothic', '맑은 고딕', sans-serif`;
    const ruler = document.createElement('canvas').getContext('2d')!;
    ruler.font = font(TEXT_HEIGHT);
    const long = ruler.measureText(text.trim()).width;
    const height = Math.min(TEXT_HEIGHT, (TEXT_HEIGHT * LONGEST) / long);
    source = {
      draw: (pen) => {
        pen.font = font(height);
        pen.textBaseline = 'middle';
        pen.fillStyle = color;
        pen.fillText(text.trim(), 0, (height * 1.3) / 2);
      },
      width: (long * height) / TEXT_HEIGHT,
      height: height * 1.3,
    };
  }
  const turn = tilt ? Math.PI / 4 : 0;
  const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(source.width * cos + source.height * sin);
  canvas.height = Math.ceil(source.width * sin + source.height * cos);
  const pen = canvas.getContext('2d')!;
  pen.translate(canvas.width / 2, canvas.height / 2);
  pen.rotate(-turn);
  pen.translate(-source.width / 2, -source.height / 2);
  source.draw(pen);
  // 글은 글자 높이를, 그림은 그림 높이를 고른 크기에 맞춘다. 페이지보다 커지지는 않는다.
  const unit = size / 100 / (image ? source.height : source.height / 1.3);
  const scale = Math.min(unit, 0.95 / canvas.width, 0.95 / canvas.height);
  return { canvas, width: canvas.width * scale, height: canvas.height * scale, opacity: opacity / 100, place };
}

export async function stampOf({ canvas, ...rest }: MarkImage): Promise<Stamp> {
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
  if (!blob) throw new Error('워터마크를 만들지 못했습니다');
  return { png: await blob.arrayBuffer(), ...rest };
}

const MM = 72 / 25.4;
/** 종이의 아주 옅은 얼룩은 흰색으로 친다. */
const PAPER = 245;
/** 이보다 좁게는 자르지 않는다. */
const LEAST = 0.1;

/** 자르고 남길 자리. 보이는 방향에서의 비율이다. */
export async function trimFor(doc: PDFDocumentProxy, index: number, turns: number, { by, keep, top, bottom, left, right }: DecorOptions['trim']): Promise<Rect> {
  const page = await doc.getPage(index + 1);
  const rotation = (page.rotate + turns * 90) % 360;
  const { width, height } = page.getViewport({ scale: 1, rotation });
  let [x1, y1, x2, y2] = [0, 0, 1, 1];
  if (by === 'sides') {
    [x1, y1, x2, y2] = [(Number(left) * MM) / width, (Number(top) * MM) / height, 1 - (Number(right) * MM) / width, 1 - (Number(bottom) * MM) / height];
  } else {
    const scale = 600 / Math.max(width, height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(width * scale));
    canvas.height = Math.max(1, Math.ceil(height * scale));
    await page.render({ canvas, viewport: page.getViewport({ scale, rotation }) }).promise;
    page.cleanup();
    const found = inkIn(canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height));
    if (found) {
      const [mx, my] = [(keep * MM) / width, (keep * MM) / height];
      [x1, y1, x2, y2] = [found.x - mx, found.y - my, found.x + found.w + mx, found.y + found.h + my];
    }
  }
  [x1, y1] = [Math.max(0, Math.min(x1, 1 - LEAST)), Math.max(0, Math.min(y1, 1 - LEAST))];
  return { x: x1, y: y1, w: Math.max(LEAST, Math.min(1, x2) - x1), h: Math.max(LEAST, Math.min(1, y2) - y1) };
}

/** 흰 바탕이 아닌 곳을 모두 담는 네모. 빈 페이지면 undefined */
export function inkIn({ data, width, height }: Pick<ImageData, 'data' | 'width' | 'height'>): Rect | undefined {
  let [left, top, right, bottom] = [width, height, -1, -1];
  for (let y = 0, at = 0; y < height; y++) {
    for (let x = 0; x < width; x++, at += 4) {
      if (data[at] >= PAPER && data[at + 1] >= PAPER && data[at + 2] >= PAPER) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      bottom = y;
    }
  }
  if (right < 0) return undefined;
  return { x: left / width, y: top / height, w: (right - left + 1) / width, h: (bottom - top + 1) / height };
}
