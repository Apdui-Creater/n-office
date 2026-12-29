import { decodePDFRawStream, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFString, StandardFonts } from '@cantoo/pdf-lib';

/** 1페이지에서 가려야 할 번호. 넣은 자리마다 달라, 남으면 어디서 샜는지 알 수 있다. */
export const SECRETS = {
  본문: '900101-1234567',
  '본문의 계좌번호': '110-234-567890',
  '양식 칸': '900202-2345678',
  메모: '900303-1345678',
  링크: '900404-2456789',
  책갈피: '900505-1567890',
  '페이지에 딸린 정보': '900606-2678901',
  '문서 제목': '900707-1789012',
  '문서 키워드': '900808-2890123',
  '문서 정보(XMP)': '900909-1901234',
  '첨부 파일': '901010-2012345',
  '페이지에 붙인 파일': '901111-1123456',
  '문서에 넣은 스크립트': '901212-2234567',
} as const;

/** 가리지 않은 글 */
export const SHOWN = ['OPEN 2468', 'SECOND 1357'] as const;

/** 1페이지의 여러 자리에 번호를 적은 두 페이지 PDF. 본문의 번호는 오른쪽 위(가로 60~90%, 세로 10~40%)에 있다. */
export async function sensitivePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const { context, catalog } = doc;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const [first, second] = [doc.addPage([600, 800]), doc.addPage([600, 800])];
  first.drawText(SECRETS.본문, { x: 385, y: 640, size: 16, font });
  first.drawText(SECRETS['본문의 계좌번호'], { x: 385, y: 600, size: 16, font });
  first.drawText(SHOWN[0], { x: 80, y: 300, size: 28, font });
  second.drawText(SHOWN[1], { x: 80, y: 600, size: 28, font });
  const field = doc.getForm().createTextField('number');
  field.setText(SECRETS['양식 칸']);
  field.addToPage(first, { x: 385, y: 550, width: 130, height: 20 });
  const file = context.register(context.flateStream(SECRETS['페이지에 붙인 파일'], { Type: 'EmbeddedFile' }));
  const annotations = [
    { Subtype: 'Text', Rect: [385, 520, 405, 540], Contents: PDFHexString.fromText(SECRETS.메모) },
    { Subtype: 'Link', Rect: [385, 490, 405, 510], A: { S: 'URI', URI: PDFString.of(`https://example.com/${SECRETS.링크}`) } },
    { Subtype: 'FileAttachment', Rect: [420, 520, 440, 540], FS: { Type: 'Filespec', F: PDFString.of('a.txt'), EF: { F: file } } },
  ];
  for (const each of annotations) first.node.addAnnot(context.register(context.obj({ Type: 'Annot', ...each })));
  first.node.set(PDFName.of('Metadata'), context.register(context.stream(`<x>${SECRETS['페이지에 딸린 정보']}</x>`, { Type: 'Metadata', Subtype: 'XML' })));
  const outline = context.nextRef();
  const mark = context.register(context.obj({ Title: PDFHexString.fromText(SECRETS.책갈피), Parent: outline, Dest: [first.ref, 'Fit'] }));
  context.assign(outline, context.obj({ Type: 'Outlines', First: mark, Last: mark, Count: 1 }));
  catalog.set(PDFName.of('Outlines'), outline);
  catalog.set(PDFName.of('Metadata'), context.register(context.stream(`<x>${SECRETS['문서 정보(XMP)']}</x>`, { Type: 'Metadata', Subtype: 'XML' })));
  doc.setTitle(SECRETS['문서 제목']);
  doc.setKeywords([SECRETS['문서 키워드']]);
  doc.addJavaScript('a', `// ${SECRETS['문서에 넣은 스크립트']}`);
  await doc.attach(new TextEncoder().encode(SECRETS['첨부 파일']), 'b.txt', { mimeType: 'text/plain' });
  return doc.save();
}

/** 번호가 남은 자리. 파일의 바이트와, 압축을 푼 모든 객체를 글자를 적는 여러 방법으로 뒤진다. */
export async function traces(data: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(data, { updateMetadata: false });
  const parts = [Buffer.from(data)];
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    parts.push(Buffer.from(object.toString(), 'latin1'));
    if (!(object instanceof PDFRawStream)) continue;
    parts.push(Buffer.from(object.getContents()));
    try {
      parts.push(Buffer.from(decodePDFRawStream(object).decode()));
    } catch {
      // JPG 처럼 풀지 않고 담은 그림
    }
  }
  const all = parts.map((part) => part.toString('latin1').toLowerCase());
  const ways = (text: string): string[] => {
    const wide = Buffer.from(text, 'utf16le');
    return [Buffer.from(text), wide, Buffer.from(wide).swap16()].flatMap((bytes) => [bytes.toString('latin1'), bytes.toString('hex')]);
  };
  return Object.entries(SECRETS).filter(([, text]) => [text, text.replaceAll('-', '')].some((each) => ways(each).some((way) => all.some((part) => part.includes(way))))).map(([place]) => place);
}

/** 스캔한 페이지에 적은 글. 앞의 둘은 가려야 하고, 마지막은 남아야 한다. */
const SCANNED = ['900101-1234567', '110-234-567890', 'OPEN 2468'];
const SCAN = { width: 1654, height: 2339 };

/** 화면에서 돌릴 코드. 종이의 결이 있는 스캔을 JPG 로 그리고, 글마다 놓인 자리를 알려 준다. 결이 있어야 저장할 때도 JPG 가 된다. */
export const DRAW_SCAN = `(() => {
  const canvas = Object.assign(document.createElement('canvas'), ${JSON.stringify(SCAN)});
  const pen = canvas.getContext('2d');
  pen.fillStyle = '#eee';
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.fillStyle = '#222';
  pen.font = '46px Arial';
  const boxes = ${JSON.stringify(SCANNED)}.map((text, i) => {
    const [x, y] = [300, 500 + i * 300];
    pen.fillText(text, x, y);
    return { x, y: y - 33, w: pen.measureText(text).width, h: 33 };
  });
  const paper = pen.getImageData(0, 0, canvas.width, canvas.height);
  let seed = 7;
  for (let i = 0; i < paper.data.length; i += 4) {
    seed = (seed * 16807) % 2147483647;
    for (let k = 0; k < 3; k++) paper.data[i + k] += (seed % 25) - 12;
  }
  pen.putImageData(paper, 0, 0);
  return { data: canvas.toDataURL('image/jpeg', 0.9).split(',')[1], boxes };
})()`;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 스캔 한 장을 A4 한 페이지에 담은 PDF */
export async function scannedPdf(jpg: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595.28, 841.89]);
  page.drawImage(await doc.embedJpg(jpg), { x: 0, y: 0, width: 595.28, height: 841.89 });
  return doc.save();
}

/** PDF 에 담긴 JPG. 다른 형식의 그림은 세지 않는다. */
export async function jpgsIn(data: Uint8Array): Promise<Uint8Array[]> {
  const doc = await PDFDocument.load(data, { updateMetadata: false });
  const streams = doc.context.enumerateIndirectObjects().flatMap(([, object]) => (object instanceof PDFRawStream ? [object] : []));
  return streams.filter((each) => String(each.dict.get(PDFName.of('Filter'))).includes('DCTDecode')).map((each) => each.getContents());
}

/** 화면에서 돌릴 코드. 자리마다 가장 밝은 점과 가장 어두운 점을 잰다. 가렸으면 둘 다 검다. */
export const lightIn = (jpg: Uint8Array, boxes: Box[]): string => `(async () => {
  const image = await createImageBitmap(new Blob([Uint8Array.from(atob('${Buffer.from(jpg).toString('base64')}'), (letter) => letter.charCodeAt(0))]));
  const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
  const pen = canvas.getContext('2d');
  pen.drawImage(image, 0, 0);
  const [across, down] = [image.width / ${SCAN.width}, image.height / ${SCAN.height}];
  return ${JSON.stringify(boxes)}.map(({ x, y, w, h }) => {
    const { data } = pen.getImageData(Math.round(x * across), Math.round(y * down), Math.round(w * across), Math.round(h * down));
    let [most, least] = [0, 255];
    for (let i = 0; i < data.length; i += 4) {
      most = Math.max(most, data[i], data[i + 1], data[i + 2]);
      least = Math.min(least, data[i], data[i + 1], data[i + 2]);
    }
    return { most, least };
  });
})()`;
