// 편집 부품이 고치지 못하는 것(엑셀의 피벗, PPT 의 화면 전환과 애니메이션)이 저장한 뒤에도 그대로인지 견준다.
import type JSZip from 'jszip';

/** XML 을 견줄 수 있게 한 줄씩 적는다. 속성의 순서와 `<a/>`·`<a></a>` 처럼 뜻이 같은 차이만 없애고, 요소의 차례와 값은 모두 남긴다. */
export function canon(xml: string): string[] {
  const lines: string[] = [];
  for (const [, tag, text] of xml.replace(/<\?[^>]*\?>/g, '').matchAll(/<([^>]+)>|([^<]+)/g)) {
    if (tag === undefined) {
      if (text.trim()) lines.push(text);
      continue;
    }
    const [name] = /^\/?[^\s/>]+/.exec(tag)!;
    const values = [...tag.matchAll(/\s([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].filter(([, key]) => !/^xmlns/.test(key)).map(([, key, a, b]) => `${key}="${a ?? b}"`);
    lines.push([name, ...values.sort()].join(' '));
    if (tag.endsWith('/')) lines.push(`/${name}`);
  }
  return lines;
}

const read = async (zip: JSZip, name: string) => (await zip.file(name)?.async('string')) ?? '';

/** 관계의 번호마다 가리키는 것. 번호는 저장하며 바뀔 수 있어 번호로 견주지 않는다. */
async function links(zip: JSZip, name: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const line of canon(await read(zip, name.replace(/([^/]+)$/, '_rels/$1.rels')))) {
    const [, id, target] = /^Relationship .*?Id="([^"]*)".*?Target="([^"]*)"/.exec(line) ?? [];
    if (id) found.set(id, new URL(target, `http://part/${name}`).pathname);
  }
  return found;
}

/** 피벗의 정의와 캐시, 캐시의 값, 그리고 그것들을 통합 문서와 시트가 가리키는 길까지 모두 적는다. */
export async function pivotsOf(zip: JSZip): Promise<Record<string, string[]>> {
  const made: Record<string, string[]> = {};
  const names = Object.keys(zip.files).filter((name) => !zip.files[name].dir);
  for (const name of names.filter((each) => /^xl\/pivot[^/]*\/[^/]+\.xml$/.test(each))) {
    made[name] = canon(await read(zip, name));
    made[`${name} 이 가리키는 것`] = [...(await links(zip, name)).values()].sort();
  }
  const book = await links(zip, 'xl/workbook.xml');
  made['통합 문서의 캐시'] = canon(await read(zip, 'xl/workbook.xml')).filter((line) => line.startsWith('pivotCache ')).map((line) => `${/cacheId="(\d+)"/.exec(line)![1]} ${book.get(/r:id="([^"]*)"/.exec(line)![1])}`);
  for (const name of names.filter((each) => /^xl\/worksheets\/[^/]+\.xml$/.test(each))) made[`${name} 의 피벗`] = [...(await links(zip, name)).values()].filter((each) => each.includes('/pivotTables/'));
  made['형식'] = canon(await read(zip, '[Content_Types].xml')).filter((line) => /^Override .*pivot/i.test(line)).sort();
  return made;
}

const slidesOf = (deck: JSZip) => Object.keys(deck.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name)).sort();

/**
 * 슬라이드마다 다른 화면 전환과, 순서가 있는 애니메이션 둘을 넣는다.
 * 누르면 `first` 가 나타나고, 그것이 끝나면 이어서 `second` 가 닦아 내며 나타난다.
 */
export async function addMoves(deck: JSZip): Promise<void> {
  const effect = (id: number, shape: number, kind: string, preset: number, delay: number, length: number, filter: string) =>
    `<p:par><p:cTn id="${id}" fill="hold"><p:stCondLst><p:cond delay="${delay}"/></p:stCondLst><p:childTnLst><p:par><p:cTn id="${id + 1}" presetID="${preset}" presetClass="entr" presetSubtype="0" fill="hold" ${kind === 'clickEffect' ? 'grpId="0" ' : ''}nodeType="${kind}"><p:stCondLst><p:cond delay="${delay / 2}"/></p:stCondLst><p:childTnLst><p:set><p:cBhvr><p:cTn id="${id + 2}" dur="1" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="${shape}"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set><p:animEffect transition="in" filter="${filter}"><p:cBhvr><p:cTn id="${id + 3}" dur="${length}"/><p:tgtEl><p:spTgt spid="${shape}"/></p:tgtEl></p:cBhvr></p:animEffect></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par>`;
  for (const [i, name] of slidesOf(deck).entries()) {
    const [first, second] = i % 2 ? [3, 2] : [2, 3];
    const shift = `advClick="0" advTm="${(i + 3) * 1000}"`;
    const look = ['<p:fade thruBlk="1"/>', '<p:push dir="u"/>'][i % 2];
    const transition = `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" Requires="p14"><p:transition spd="slow" p14:dur="${1250 + i * 500}" ${shift}>${look}</p:transition></mc:Choice><mc:Fallback><p:transition spd="slow" ${shift}>${look}</p:transition></mc:Fallback></mc:AlternateContent>`;
    const timing = `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst><p:par><p:cTn id="3" fill="hold"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst><p:childTnLst>${effect(4, first, 'clickEffect', 10, 0, 700 + i * 100, 'fade')}${effect(8, second, 'afterEffect', 22, 700, 1500 + i * 100, 'wipe(left)')}</p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn><p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>`;
    deck.file(name, (await read(deck, name)).replace('</p:clrMapOvr>', `</p:clrMapOvr>${transition}${timing}`));
  }
}

/** 슬라이드마다의 화면 전환과 애니메이션. 효과, 시간, 실행 순서와 대상 도형의 번호, 그리고 그 번호의 도형이 무엇인지까지 적는다. */
export async function movesOf(deck: JSZip): Promise<Record<string, string[]>> {
  const made: Record<string, string[]> = {};
  for (const name of slidesOf(deck)) {
    const lines = canon(await read(deck, name));
    const [from, to] = [lines.findIndex((line) => /^(mc:AlternateContent|p:transition|p:timing)\b/.test(line) && lines.indexOf('/p:clrMapOvr') < lines.indexOf(line)), lines.lastIndexOf('/p:timing')];
    const moves = lines.slice(from, to + 1);
    const shapes = new Set(moves.flatMap((line) => /^p:spTgt .*spid="(\d+)"/.exec(line)?.[1] ?? []));
    const named = lines.filter((line) => line.startsWith('p:cNvPr ')).map((line) => [/ id="(\d+)"/.exec(line)?.[1] ?? '', / name="([^"]*)"/.exec(line)?.[1]]);
    made[name] = [...moves, ...[...shapes].map((id) => `${id} = ${named.filter(([each]) => each === id).map(([, own]) => own).join(', ')}`)];
  }
  return made;
}
