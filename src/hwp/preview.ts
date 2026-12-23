/** 탐색기에 보여 주려고 문서 앞부분의 글과 그림을 암호 없이 따로 담아 둔 자리 */
const PREVIEWS = ['PrvText', 'PrvImage'];
/** 투명한 1×1 GIF. 그림이 깨졌다고 나오지 않게 빈 그림을 넣는다. */
const EMPTY = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), (letter) => letter.charCodeAt(0));
/** 이 번호부터는 구역이 아니라 끝이나 빈자리를 뜻한다. */
const LAST = 0xfffffffa;

/** 암호를 건 HWP 의 미리보기를 지운다. 자리와 길이는 그대로 두고 내용만 덮어쓴다. */
export function hidePreview(file: Uint8Array): void {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const word = (at: number) => view.getUint32(at, true);
  const size = 1 << view.getUint16(30, true);
  const small = 1 << view.getUint16(32, true);
  const at = (sector: number) => (sector + 1) * size;
  const wordsIn = (sector: number) => Array.from({ length: size / 4 }, (_, i) => word(at(sector) + i * 4));

  const tables = Array.from({ length: 109 }, (_, i) => word(76 + i * 4));
  for (let sector = word(68), left = word(72); sector < LAST && left > 0; left--) {
    const more = wordsIn(sector);
    sector = more.pop()!;
    tables.push(...more);
  }
  const next = tables.filter((sector) => sector < LAST).flatMap(wordsIn);
  const chain = (start: number, links: number[]): number[] => {
    const sectors: number[] = [];
    for (let sector = start; sector < LAST && sectors.length <= links.length; sector = links[sector]) sectors.push(sector);
    return sectors;
  };

  const entries = chain(word(48), next).flatMap((sector) => Array.from({ length: size / 128 }, (_, i) => at(sector) + i * 128));
  const nameOf = (entry: number) => String.fromCharCode(...Array.from({ length: Math.max(0, view.getUint16(entry + 64, true) / 2 - 1) }, (_, i) => view.getUint16(entry + i * 2, true)));
  const links = chain(word(60), next).flatMap(wordsIn);
  const pool = chain(word(entries[0] + 116), next).map(at);
  for (const entry of entries) {
    const name = nameOf(entry);
    if (!PREVIEWS.includes(name)) continue;
    const length = word(entry + 120);
    const start = word(entry + 116);
    const [pieces, unit] =
      length < word(56) ? [chain(start, links).map((sector) => pool[Math.floor((sector * small) / size)] + ((sector * small) % size)), small] : [chain(start, next).map(at), size];
    const blank = name === 'PrvImage' && length >= EMPTY.length ? EMPTY : new Uint8Array();
    // 파일의 마지막 구역은 짧게 끝날 수 있다. 쓰고 남은 뒤쪽까지 덮는다.
    for (const [i, piece] of pieces.entries()) {
      const target = file.subarray(piece, piece + unit);
      if (name === 'PrvText') for (let byte = 0; byte < target.length; byte++) target[byte] = byte % 2 ? 0 : 0x20;
      else target.fill(0).set(blank.subarray(i * unit, i * unit + target.length));
    }
  }
}
