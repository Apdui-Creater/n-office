const LONGEST = 1600;
/** 이보다 밝으면 바탕, 어두우면 도장으로 본다. 사이는 비치게 한다. */
const [DARK, WHITE] = [170, 235];

/** 얹을 그림을 PNG 로 바꾼다. clear 면 흰 바탕을 비치게 한다. */
export async function stampImage(file: Blob, clear: boolean): Promise<Blob> {
  const picture = await createImageBitmap(file);
  const scale = Math.min(1, LONGEST / Math.max(picture.width, picture.height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(picture.width * scale)), Math.max(1, Math.round(picture.height * scale)));
  const pen = canvas.getContext('2d')!;
  pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  if (clear) {
    const image = pen.getImageData(0, 0, canvas.width, canvas.height);
    clearWhite(image.data);
    pen.putImageData(image, 0, 0);
  }
  return canvas.convertToBlob({ type: 'image/png' });
}

/** 빨간 도장은 가장 어두운 색이 낮으므로 그대로 남고, 흰 종이만 비친다. */
export function clearWhite(data: Uint8ClampedArray): void {
  for (let at = 0; at < data.length; at += 4) {
    const least = Math.min(data[at], data[at + 1], data[at + 2]);
    if (least > DARK) data[at + 3] *= Math.max(0, (WHITE - least) / (WHITE - DARK));
  }
}
