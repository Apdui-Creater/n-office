import { OPS, Util, type PDFDocumentProxy } from 'pdfjs-dist';
import { both, type Box, type Fill, type Image, type Leaf, type Rule, type Word } from './leaf.ts';
import type { Painter } from './painter.ts';

type Matrix = number[];

/** 선으로 볼 네모의 굵기 */
const THIN = 2.5;

export async function readLeaf(doc: PDFDocumentProxy, index: number, turns: number, painter: Painter, again = false): Promise<Leaf> {
  const page = await doc.getPage(index + 1);
  const rotation = (page.rotate + turns * 90) % 360;
  const view = page.getViewport({ scale: 1, rotation });
  // 글꼴 이름은 그리는 차례를 읽은 뒤에야 알 수 있다.
  const list = await page.getOperatorList();
  const fonts = new Map<string, Font>();
  const { unread, across, ...found } = drawn(list.fnArray, list.argsArray, view.transform, view, (name) => {
    let font = fonts.get(name);
    if (!font) fonts.set(name, (font = fontOf(name, page.commonObjs.has(name) ? page.commonObjs.get(name) : undefined)));
    return font;
  });
  // 종이를 돌려 쓴 페이지는 바로 돌려서 읽는다.
  if (across && !again) return readLeaf(doc, index, turns + across, painter, true);
  const { rules, fills, art, pictures, words } = found;
  const nameless = words.filter((word) => word.nameless);
  if (nameless.length) for (const [i, ink] of (await painter.weigh(page, rotation, nameless)).entries()) nameless[i].nameless!.ink = ink;
  const images: Image[] = [];
  for (const { box, seen, source } of pictures) {
    let made;
    if (source !== undefined) {
      const object = typeof source === 'string' ? await new Promise((done) => (source.startsWith('g_') ? page.commonObjs : page.objs).get(source, done)) : source;
      made = await painter.encode(object, box);
    }
    images.push(made ? { ...box, ...made } : { ...seen, ...(await painter.shoot(page, rotation, seen)) });
  }
  const links = (await page.getAnnotations()).flatMap(({ subtype, url, dest, rect }) => (subtype === 'Link' && (url || dest) ? [{ ...around([view.convertToViewportPoint(rect[0], rect[1]), view.convertToViewportPoint(rect[2], rect[3])] as [number, number][]), url: (url as string) ?? '' }] : []));
  painter.close();
  page.cleanup();
  return { width: view.width, height: view.height, words, rules, fills, art, images, links, unread, shoot: (box) => painter.shoot(page, rotation, box) };
}

interface Font {
  font: string;
  bold: boolean;
  italic: boolean;
  /** 글자 폭 1 이 글자 크기의 얼마인지 */
  unit: number;
  upright: boolean;
  nameless?: string;
}

const NAMES: [RegExp, string][] = [
  [/^HCRBatang/i, '함초롬바탕'],
  [/^HCRDotum/i, '함초롬돋움'],
  [/^HancomMalangMalang/i, '한컴 말랑말랑'],
  [/^Malgun ?Gothic/i, '맑은 고딕'],
  [/^BatangChe/i, '바탕체'],
  [/^Batang/i, '바탕'],
  [/^GulimChe/i, '굴림체'],
  [/^Gulim/i, '굴림'],
  [/^DotumChe/i, '돋움체'],
  [/^Dotum/i, '돋움'],
  [/^Gungsuh/i, '궁서'],
  [/^NanumGothic/i, '나눔고딕'],
  [/^NanumMyeongjo/i, '나눔명조'],
  [/^NanumBarunGothic/i, '나눔바른고딕'],
  [/^(H2hdrM|HYHeadLine)/i, 'HY헤드라인M'],
  [/^(H2gtrM|HYGothic)/i, 'HY중고딕'],
  [/^(H2mjsM|HYSinMyeongJo|HYMyeongJo)/i, 'HY신명조'],
  [/^TimesNewRoman/i, 'Times New Roman'],
  [/^Times/i, 'Times New Roman'],
  [/^(Arial|Helvetica)/i, 'Arial'],
  [/^Courier/i, 'Courier New'],
];

function fontOf(key: string, object: { bold?: boolean; black?: boolean; italic?: boolean; data?: Uint8Array; vertical?: boolean; fontMatrix?: number[] } | undefined): Font {
  const full = postscriptName(object?.data).replace(/^[A-Z]{6}\+/, '');
  const bold = !!object?.bold || !!object?.black || /bold|black|heavy|hdrM|headline/i.test(full);
  const italic = !!object?.italic || /italic|oblique/i.test(full);
  const known = NAMES.find(([name]) => name.test(full))?.[1];
  const plain = full.replace(/[-,](bold|italic|oblique|regular|medium|light|semibold|black|roman|mt|ps)*$/i, '').replace(/(PS)?MT$/, '').replace(/([a-z])([A-Z])/g, '$1 $2');
  return { font: known ?? (/^[\p{L}\d][\p{L}\d ]+$/u.test(plain) ? plain : ''), bold, italic, unit: object?.fontMatrix?.[0] ?? 0.001, upright: !!object?.vertical, nameless: full ? undefined : key };
}

/** 글꼴 파일에 적힌 이름 */
function postscriptName(data: Uint8Array | undefined): string {
  if (!data || data.length < 12) return '';
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const tables = view.getUint16(4);
  for (let i = 0; i < tables && 28 + i * 16 <= data.length; i++) {
    const at = 12 + i * 16;
    if (view.getUint32(at) !== 0x6e616d65) continue; // name
    const start = view.getUint32(at + 8);
    if (start + 6 > data.length) return '';
    const strings = start + view.getUint16(start + 4);
    for (let n = 0; n < view.getUint16(start + 2); n++) {
      const row = start + 6 + n * 12;
      if (row + 12 > data.length || view.getUint16(row + 6) !== 6) continue;
      const from = strings + view.getUint16(row + 10);
      const text = String.fromCharCode(...data.subarray(from, from + view.getUint16(row + 8)));
      return text.replace(/\0/g, '');
    }
  }
  return '';
}

interface State {
  matrix: Matrix;
  fill: string | undefined;
  stroke: string;
  width: number;
  clip: Box;
  /** 네모가 아닌 모양으로 잘랐는지 */
  shaped: boolean;
  font: string;
  size: number;
  /** 글자 사이, 낱말 사이, 가로 배율, 줄 간격, 올린 높이 */
  between: number;
  space: number;
  stretch: number;
  leading: number;
  rise: number;
  mode: number;
}

interface Glyph {
  unicode: string;
  width: number;
  isSpace: boolean;
  vmetric?: number[] | null;
}

const FILLS = new Set<number>([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
const STROKES = new Set<number>([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);

/** 그리는 차례를 따라가며 선과 바탕과 그림을 모은다. */
function drawn(fns: number[], args: unknown[][], start: Matrix, page: { width: number; height: number }, fontNamed: (name: string) => Font) {
  const words: Word[] = [];
  const near = new Map<string, { x: number; y: number; word: Word }[]>();
  let unread = 0;
  // 세로로 쓰거나 돌린 글. 다음 글자가 올 자리에 오면 잇는다.
  let leaning: { word: Word; box: Box; x: number; y: number; dx: number; dy: number } | undefined;
  // 오른쪽, 위, 왼쪽, 아래로 나아가는 글자의 수. 보이는 것과 숨은 것을 따로 센다.
  const facing = [[0, 0, 0, 0], [0, 0, 0, 0]];
  const rules: Rule[] = [];
  const fills: Fill[] = [];
  const art: Box[] = [];
  // 돌리거나 뒤집거나 잘라 쓴 그림은 원본 없이, 보이는 대로 떠내게 한다.
  const pictures: { box: Box; seen: Box; source: unknown }[] = [];
  const plain: State = { matrix: start, fill: '000000', stroke: '000000', width: 1, clip: { x: 0, y: 0, w: page.width, h: page.height }, shaped: false, font: '', size: 1, between: 0, space: 0, stretch: 1, leading: 0, rise: 0, mode: 0 };
  let now = { ...plain };
  let [text, line]: Matrix[] = [[1, 0, 0, 1, 0, 0], [1, 0, 0, 1, 0, 0]];
  let clipping = false;
  const saved: State[] = [];
  const hex = (value: unknown): string | undefined => (typeof value === 'string' && /^#[\da-f]{6}$/i.test(value) ? value.slice(1).toUpperCase() : undefined);
  const place = ([a, b, c, d, e, f]: Matrix, x: number, y: number): [number, number] => [a * x + c * y + e, b * x + d * y + f];
  const picture = (source: unknown) => {
    const box = around([[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => place(now.matrix, x, y)));
    const inside = within(box, now.clip);
    if (inside.w < 0 || inside.h < 0) return;
    // 글자를 한 자씩 작은 그림으로 넣은 문서도 있다. 묶어서 떠낸다.
    if (inside.w <= 6 || inside.h <= 6) return void art.push(inside);
    const [a, b, c, d] = now.matrix;
    const whole = a > 0 && d < 0 && Math.abs(b) + Math.abs(c) < a * 0.01 && inside.w * inside.h > box.w * box.h * 0.97;
    pictures.push({ box, seen: inside, source: whole ? source : undefined });
  };
  // 작은 그림 여럿을 한꺼번에 그린 것
  const many = (placed: Matrix[]) => {
    for (const each of placed) {
      const box = within(around([[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => place(Util.transform(now.matrix, each), x, y))), now.clip);
      if (box.w > 0 && box.h > 0) art.push(box);
    }
  };
  const move = (x: number, y: number) => {
    line = Util.transform(line, [1, 0, 0, 1, x, y]);
    text = line;
  };
  const write = (glyphs: (Glyph | number)[]) => {
    const font = fontNamed(now.font);
    const { size } = now;
    const way = Math.sign(size) || 1;
    let word: Word | undefined;
    const forward = (by: number) => (text = Util.transform(text, font.upright ? [1, 0, 0, 1, 0, by] : [1, 0, 0, 1, by * now.stretch, 0]));
    for (const glyph of glyphs) {
      if (typeof glyph === 'number') {
        forward((-glyph / 1000) * size);
        continue;
      }
      const [a, b, c, d, e, f] = Util.transform(now.matrix, text);
      const wide = (font.upright ? (glyph.vmetric?.[0] ?? -1000) : glyph.width) * font.unit * size;
      forward(wide + (font.upright ? -1 : 1) * (now.between + (glyph.isSpace ? now.space : 0)));
      const letter = glyph.unicode.normalize('NFC').replace(/[\ufb00-\ufb06]/g, (each) => each.normalize('NFKC')).replace(/[\0-\x1f\u00ad\ufeff]/g, '');
      if (!letter) {
        if (wide && !/[\u00ad\ufeff]/.test(glyph.unicode)) unread++;
        continue;
      }
      if (!letter.trim()) {
        // 글과 띄어쓰기를 따로 그리는 문서도 있다.
        const last = word ?? words.at(-1);
        const near = last && Math.abs(last.y - f) < last.size * 0.1 && Math.abs(last.x + last.w - e) < last.size * 0.5;
        if (near && !last.text.endsWith(' ')) last.text += ' ';
        word = undefined;
        continue;
      }
      const tall = Math.hypot(c, d) * Math.abs(size);
      const flat = Math.hypot(a, b) || 1;
      const [dx, dy] = font.upright ? [-c, -d].map((side) => side / (Math.hypot(c, d) || 1)) : [(a / flat) * way, (b / flat) * way];
      const turned = font.upright || dx < 0.995;
      const long = Math.abs(wide) * (font.upright ? Math.hypot(c, d) : now.stretch * flat);
      const [x, y] = turned ? [e, f] : [e + c * now.rise, f + d * now.rise];
      if (x > page.width || x + long < 0 || y < 0 || y - tall > page.height) continue;
      // 굵게 보이려고 조금 비껴 여러 번 쓴 글자
      const hidden = now.mode === 3 || now.mode === 7;
      if (font.upright || Math.max(Math.abs(dx), Math.abs(dy)) > 0.99) facing[hidden ? 1 : 0][font.upright || dx > 0.9 ? 0 : dx < -0.9 ? 2 : dy < 0 ? 1 : 3]++;
      const spots = [-1, 0, 1].map((step) => `${letter}${hidden ? ' ' : ''}${Math.round(y / 4) + step}`);
      const again = spots.flatMap((spot) => near.get(spot) ?? []).find((each) => Math.hypot(each.x - x, each.y - y) < tall * 0.08)?.word;
      if (again) {
        again.bold = true;
        word = undefined;
        continue;
      }
      const color = hidden ? '000000' : now.mode === 1 ? now.stroke : (now.fill ?? '000000');
      const looks = { size: tall, font: font.font, bold: font.bold || now.mode === 2, color, ...(hidden && { hidden }), ...(font.nameless && { nameless: { key: font.nameless, ink: 0 } }) };
      if (turned) {
        // 가운데를 놓인 자리에 맞춰 가로로 눕힌다.
        const [ux, uy] = font.upright ? [0, 0] : [c, d].map((side) => (side / (Math.hypot(c, d) || 1)) * way * tall * 0.8);
        const half = font.upright ? tall / 2 : 0;
        let box = around([[x - half, y], [x + half, y], [x + dx * long, y + dy * long], [x + ux, y + uy], [x + ux + dx * long, y + uy + dy * long]]);
        const ahead = leaning ? (x - leaning.x) * dx + (y - leaning.y) * dy : 0;
        const aside = leaning ? Math.abs((x - leaning.x) * dy - (y - leaning.y) * dx) : 0;
        if (leaning && leaning.dx * dx + leaning.dy * dy > 0.99 && Math.abs(ahead) < tall * 1.2 && aside < tall * 0.2 && !leaning.word.hidden === !hidden) {
          ({ word } = leaning);
          box = both(leaning.box, box);
          word.text += (ahead > tall * 0.15 ? ' ' : '') + letter;
        } else {
          word = { text: letter, x, y, w: 0, italic: font.italic, turned, ...looks };
          words.push(word);
        }
        [word.x, word.w, word.y] = [box.x, box.w, box.y + box.h / 2 + word.size * 0.35];
        leaning = { word, box, x: x + dx * long, y: y + dy * long, dx, dy };
      } else if (word && Math.abs(word.x + word.w - x) < tall * 0.15) {
        word.text += letter;
        word.w = x + long - word.x;
      } else {
        word = { text: letter, x, y, w: long, italic: font.italic || Math.abs(c) > Math.abs(d) * 0.15, ...looks };
        words.push(word);
      }
      near.set(spots[1], [...(near.get(spots[1]) ?? []), { x, y, word }]);
    }
  };
  for (const [i, fn] of fns.entries()) {
    const own = args[i];
    switch (fn) {
      case OPS.save:
        saved.push({ ...now });
        break;
      case OPS.restore:
        now = saved.pop() ?? now;
        break;
      case OPS.transform:
        now.matrix = Util.transform(now.matrix, own as number[]);
        break;
      case OPS.paintFormXObjectBegin:
        saved.push({ ...now });
        if (own[0]) now.matrix = Util.transform(now.matrix, own[0] as number[]);
        break;
      case OPS.paintFormXObjectEnd:
        now = saved.pop() ?? now;
        break;
      case OPS.beginAnnotation: {
        // 도장이나 채운 양식처럼 문서 위에 얹은 것. 앞에서 그리던 것과 상관없이 새로 시작한다.
        const [, rect, placed, matrix] = own as [string, number[] | null, Matrix, Matrix];
        saved.length = 0;
        now = { ...plain, matrix: Util.transform(Util.transform(start, placed), matrix) };
        if (rect) now.clip = within(around([[rect[0], rect[1]], [rect[2], rect[3]]].map(([x, y]) => place(start, x, y))), plain.clip);
        break;
      }
      case OPS.endAnnotation:
        now = { ...plain };
        break;
      case OPS.shadingFill:
        if (now.clip.w < 0 || now.clip.h < 0) break;
        if (now.shaped) art.push(now.clip);
        else fills.push({ ...now.clip, color: 'D9D9D9', vague: true });
        break;
      case OPS.beginText:
        text = line = [1, 0, 0, 1, 0, 0];
        break;
      case OPS.setFont:
        [now.font, now.size] = own as [string, number];
        break;
      case OPS.setCharSpacing:
        now.between = own[0] as number;
        break;
      case OPS.setWordSpacing:
        now.space = own[0] as number;
        break;
      case OPS.setHScale:
        now.stretch = (own[0] as number) / 100;
        break;
      case OPS.setLeading:
        now.leading = own[0] as number;
        break;
      case OPS.setTextRise:
        now.rise = own[0] as number;
        break;
      case OPS.setTextRenderingMode:
        now.mode = own[0] as number;
        break;
      case OPS.setTextMatrix:
        text = line = Array.from(own[0] as ArrayLike<number>);
        break;
      case OPS.setLeadingMoveText:
        now.leading = -(own[1] as number);
        move(own[0] as number, own[1] as number);
        break;
      case OPS.moveText:
        move(own[0] as number, own[1] as number);
        break;
      case OPS.nextLine:
        move(0, -now.leading);
        break;
      case OPS.showText:
        write(own[0] as (Glyph | number)[]);
        break;
      case OPS.clip:
      case OPS.eoClip:
        clipping = true;
        break;
      case OPS.setLineWidth:
        now.width = own[0] as number;
        break;
      case OPS.setFillRGBColor:
        now.fill = hex(own[0]);
        break;
      case OPS.setFillColorN:
        now.fill = undefined; // 무늬
        break;
      case OPS.setStrokeRGBColor:
        now.stroke = hex(own[0]) ?? '000000';
        break;
      case OPS.paintImageMaskXObject:
      case OPS.paintSolidColorImageMask:
        picture(undefined);
        break;
      case OPS.paintImageMaskXObjectGroup:
        many((own[0] as { transform: Matrix }[]).map(({ transform }) => transform));
        break;
      case OPS.paintInlineImageXObjectGroup:
        many((own[1] as { transform: Matrix }[]).map(({ transform }) => transform));
        break;
      case OPS.paintImageMaskXObjectRepeat: {
        const [, scaleX, skewX = 0, skewY = 0, scaleY, at] = own as [unknown, number, number, number, number, ArrayLike<number>];
        many(Array.from({ length: at.length / 2 }, (_, i) => [scaleX, skewX, skewY, scaleY, at[i * 2], at[i * 2 + 1]]));
        break;
      }
      case OPS.paintImageXObjectRepeat: {
        const [, scaleX, scaleY, at] = own as [unknown, number, number, ArrayLike<number>];
        many(Array.from({ length: at.length / 2 }, (_, i) => [scaleX, 0, 0, scaleY, at[i * 2], at[i * 2 + 1]]));
        break;
      }
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
        picture(own[0]);
        break;
      case OPS.constructPath: {
        const [op, [data]] = own as [number, [ArrayLike<number> | null]];
        if (clipping) {
          clipping = false;
          const cut = data ? paths(data, (x, y) => place(now.matrix, x, y)) : [];
          const points = cut.flatMap(({ points }) => points);
          now.shaped ||= cut.some(({ curved, points }) => curved || points.length > 6);
          now.clip = points.length ? within(around(points), now.clip) : { x: 0, y: 0, w: -1, h: -1 };
        }
        if (!data || !(FILLS.has(op) || STROKES.has(op))) break;
        const scale = Math.sqrt(Math.abs(now.matrix[0] * now.matrix[3] - now.matrix[1] * now.matrix[2]));
        for (const path of paths(data, (x, y) => place(now.matrix, x, y))) {
          const box = around(path.points);
          const seen = within(box, now.clip);
          if (seen.w < 0 || seen.h < 0) continue;
          const straight = !path.curved && path.points.every(([x, y], n) => !n || Math.abs(x - path.points[n - 1][0]) < 0.6 || Math.abs(y - path.points[n - 1][1]) < 0.6);
          if (FILLS.has(op) && now.fill !== 'FFFFFF') {
            if (straight && path.points.length <= 6) {
              const color = now.fill ?? 'D9D9D9';
              if (box.h <= THIN && box.w > box.h * 2) rules.push({ x1: seen.x, x2: seen.x + seen.w, y1: box.y + box.h / 2, y2: box.y + box.h / 2, width: box.h, color });
              else if (box.w <= THIN && box.h > box.w * 2) rules.push({ x1: box.x + box.w / 2, x2: box.x + box.w / 2, y1: seen.y, y2: seen.y + seen.h, width: box.w, color });
              else fills.push({ ...seen, color, ...(!now.fill && { vague: true }) });
            } else art.push(seen);
          } else if (FILLS.has(op) && straight && path.points.length <= 6 && box.w > THIN && box.h > THIN) fills.push({ ...seen, color: 'FFFFFF' });
          if (STROKES.has(op) && now.stroke !== 'FFFFFF') {
            if (!straight) art.push(seen);
            else {
              const { points } = path;
              for (let n = 1; n < points.length; n++) {
                let [[ax, ay], [bx, by]] = [points[n - 1], points[n]];
                if (Math.hypot(bx - ax, by - ay) < 0.2) continue;
                const flat = Math.abs(by - ay) <= Math.abs(bx - ax);
                // 잘려 나간 만큼은 그려지지 않는다.
                [ax, bx] = [Math.min(ax, bx), Math.max(ax, bx)].map((x) => Math.min(Math.max(x, now.clip.x - 1), now.clip.x + now.clip.w + 1));
                [ay, by] = [Math.min(ay, by), Math.max(ay, by)].map((y) => Math.min(Math.max(y, now.clip.y - 1), now.clip.y + now.clip.h + 1));
                if (Math.hypot(bx - ax, by - ay) < 0.2) continue;
                rules.push({ x1: Math.min(ax, bx), x2: flat ? Math.max(ax, bx) : Math.min(ax, bx), y1: Math.min(ay, by), y2: flat ? Math.min(ay, by) : Math.max(ay, by), width: now.width * scale, color: now.stroke });
              }
            }
          }
        }
      }
    }
  }
  // 글이 거의 다 한쪽으로 누웠으면 페이지를 돌려야 바로 읽힌다.
  // 스캔은 읽어 둔 글만 본다. 옆면에 찍은 문서번호나 워터마크를 따라 돌리지 않는다.
  const scanned = pictures.some(({ seen }) => seen.w * seen.h > page.width * page.height * 0.5);
  const own = facing[1].map((count, i) => count + (scanned ? 0 : facing[0][i]));
  const most = own.indexOf(Math.max(...own));
  const across = own[most] >= 100 && own[most] > own.reduce((sum, count) => sum + count, 0) * 0.7 ? most : 0;
  return { rules, fills, art, pictures, words, unread, across };
}

/** pdf.js 는 길을 (종류, 좌표…) 로 이어 적는다. 0 옮기기, 1 곧은 선, 2 굽은 선, 3 덜 굽은 선, 4 닫기 */
function paths(data: ArrayLike<number>, place: (x: number, y: number) => [number, number]): { points: [number, number][]; curved: boolean }[] {
  const made: { points: [number, number][]; curved: boolean }[] = [];
  for (let i = 0; i < data.length; ) {
    const kind = data[i++];
    const last = made.at(-1);
    if (kind === 4) {
      if (last) last.points.push(last.points[0]);
      continue;
    }
    const count = kind === 2 ? 3 : kind === 3 ? 2 : 1;
    const points = Array.from({ length: count }, (_, n) => place(data[i + n * 2], data[i + n * 2 + 1]));
    i += count * 2;
    if (kind === 0 || !last) made.push({ points, curved: false });
    else {
      last.points.push(...points);
      last.curved ||= count > 1;
    }
  }
  return made.filter(({ points }) => points.length > 1);
}

function around(points: [number, number][]): Box {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** 보이지 않는 부분을 뗀다. 모두 밖이면 폭이나 높이가 음수다. */
function within({ x, y, w, h }: Box, clip: Box): Box {
  const [left, top] = [Math.max(clip.x, x), Math.max(clip.y, y)];
  return { x: left, y: top, w: Math.min(clip.x + clip.w, x + w) - left, h: Math.min(clip.y + clip.h, y + h) - top };
}
