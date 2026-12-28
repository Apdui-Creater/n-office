// 새 Word·엑셀·PPT 문서의 바탕이 되는 빈 문서를 만든다. 고치면 다시 돌려 src-tauri/blank 에 넣는다: node scripts/blank.ts
import { writeFileSync } from 'node:fs';
import JSZip from 'jszip';
import { theme } from '../src/word/slides.ts';

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const FONT = '맑은 고딕';

const heading = (level: number, size: number) =>
  `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/>` +
  `<w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr><w:b/><w:bCs/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr></w:style>`;

const word: Record<string, string> = {
  '[Content_Types].xml':
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${TYPE}.styles+xml"/><Override PartName="/word/settings.xml" ContentType="${TYPE}.settings+xml"/>` +
    `<Override PartName="/word/fontTable.xml" ContentType="${TYPE}.fontTable+xml"/></Types>`,
  '_rels/.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${OFFICE}/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  'word/_rels/document.xml.rels':
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${OFFICE}/relationships/styles" Target="styles.xml"/>` +
    `<Relationship Id="rId2" Type="${OFFICE}/relationships/settings" Target="settings.xml"/><Relationship Id="rId3" Type="${OFFICE}/relationships/fontTable" Target="fontTable.xml"/></Relationships>`,
  // A4, 위 3cm 아래 2.54cm 양옆 2.54cm
  'word/document.xml':
    `<w:document ${W}><w:body><w:p/><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1701" w:right="1440" w:bottom="1440" w:left="1440" w:header="851" w:footer="992" w:gutter="0"/><w:cols w:space="425"/></w:sectPr></w:body></w:document>`,
  'word/styles.xml':
    `<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${FONT}" w:eastAsia="${FONT}" w:hAnsi="${FONT}" w:cs="Times New Roman"/><w:kern w:val="2"/><w:sz w:val="20"/><w:szCs w:val="22"/><w:lang w:val="en-US" w:eastAsia="ko-KR" w:bidi="ar-SA"/></w:rPr></w:rPrDefault>` +
    `<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>` +
    `<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/><w:unhideWhenUsed/></w:style>` +
    `<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>` +
    `<w:style w:type="numbering" w:default="1" w:styleId="NoList"><w:name w:val="No List"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/></w:style>` +
    `${heading(1, 32)}${heading(2, 26)}${heading(3, 22)}` +
    `<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="10"/><w:qFormat/><w:pPr><w:spacing w:before="240" w:after="120"/><w:jc w:val="center"/></w:pPr><w:rPr><w:b/><w:bCs/><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr></w:style>` +
    `<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:uiPriority w:val="39"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:tblPr><w:tblBorders>` +
    `${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`).join('')}</w:tblBorders></w:tblPr></w:style></w:styles>`,
  'word/settings.xml': `<w:settings ${W}><w:defaultTabStop w:val="800"/><w:characterSpacingControl w:val="doNotCompress"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat><w:themeFontLang w:val="en-US" w:eastAsia="ko-KR"/></w:settings>`,
  'word/fontTable.xml': `<w:fonts ${W}><w:font w:name="${FONT}"><w:altName w:val="Malgun Gothic"/><w:charset w:val="81"/><w:family w:val="modern"/><w:pitch w:val="variable"/></w:font><w:font w:name="Times New Roman"><w:charset w:val="00"/><w:family w:val="roman"/><w:pitch w:val="variable"/></w:font></w:fonts>`,
};

const S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const BOOK = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
const sheet: Record<string, string> = {
  '[Content_Types].xml':
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="${BOOK}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${BOOK}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${BOOK}.styles+xml"/></Types>`,
  '_rels/.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${OFFICE}/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  'xl/_rels/workbook.xml.rels':
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${OFFICE}/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${OFFICE}/relationships/styles" Target="styles.xml"/></Relationships>`,
  'xl/workbook.xml': `<workbook ${S} xmlns:r="${OFFICE}/relationships"><bookViews><workbookView activeTab="0"/></bookViews><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  // A4 세로
  'xl/worksheets/sheet1.xml':
    `<worksheet ${S}><sheetViews><sheetView tabSelected="1" workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="16.5"/><sheetData/><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/><pageSetup paperSize="9"/></worksheet>`,
  'xl/styles.xml':
    `<styleSheet ${S}><fonts count="1"><font><sz val="11"/><color rgb="FF000000"/><name val="${FONT}"/><family val="2"/><charset val="129"/></font></fonts>` +
    `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"><alignment vertical="center"/></xf></cellStyleXfs>` +
    `<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"><alignment vertical="center"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
};

const P = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${OFFICE}/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
const DECK = 'application/vnd.openxmlformats-officedocument.presentationml';
/** 1cm */
const CM = 360000;
type Spot = [x: number, y: number, w: number, h: number];
const TREE = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

/** 글을 쓰는 자리 하나. 위치는 cm. 위치가 없으면 바탕 슬라이드의 것을 따른다. */
const holder = (id: number, name: string, place: string, spot: Spot | undefined, body: string, inside: string): string => {
  const [x, y, w, h] = (spot ?? [0, 0, 0, 0]).map((cm) => Math.round(cm * CM));
  const shape = spot ? `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>` : '<p:spPr/>';
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${place}/></p:nvPr></p:nvSpPr>${shape}<p:txBody>${body}${inside}</p:txBody></p:sp>`;
};
const line = (text: string) => `<a:p><a:r><a:rPr lang="ko-KR"/><a:t>${text}</a:t></a:r></a:p>`;
const BODY = line('내용을 입력하세요');
const PLAIN = '<a:bodyPr/><a:lstStyle/>';
const title = (spot?: Spot, body = PLAIN) => holder(2, '제목', 'type="title"', spot, body, line('제목을 입력하세요'));
const small = (from: number): string =>
  holder(from, '날짜', 'type="dt" sz="half" idx="10"', undefined, PLAIN, '<a:p><a:endParaRPr lang="ko-KR"/></a:p>') +
  holder(from + 1, '바닥글', 'type="ftr" sz="quarter" idx="11"', undefined, PLAIN, '<a:p><a:endParaRPr lang="ko-KR"/></a:p>') +
  holder(from + 2, '페이지 번호', 'type="sldNum" sz="quarter" idx="12"', undefined, PLAIN, '<a:p><a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="ko-KR"/><a:t>‹#›</a:t></a:fld><a:endParaRPr lang="ko-KR"/></a:p>');
const sized = (anchor: string, align: string, size: number, more = '') => `<a:bodyPr anchor="${anchor}"/><a:lstStyle><a:lvl1pPr marL="0" indent="0" algn="${align}"><a:buNone/><a:defRPr sz="${size}"${more}/></a:lvl1pPr></a:lstStyle>`;

/** 16:9 슬라이드(33.87 x 19.05cm)의 모양 */
const LAYOUTS: [name: string, type: string, shapes: string][] = [
  ['제목 슬라이드', 'title', holder(2, '제목', 'type="ctrTitle"', [4.23, 3.12, 25.4, 6.63], sized('b', 'ctr', 5400), line('제목을 입력하세요')) + holder(3, '부제목', 'type="subTitle" idx="1"', [4.23, 10, 25.4, 4.6], sized('t', 'ctr', 2400), line('부제목을 입력하세요')) + small(4)],
  ['제목과 내용', 'obj', title() + holder(3, '내용', 'idx="1"', undefined, PLAIN, BODY) + small(4)],
  ['구역 제목', 'secHead', title([2.31, 4.75, 29.21, 7.92], sized('b', 'l', 5400)) + holder(3, '설명', 'type="body" idx="1"', [2.31, 12.75, 29.21, 4.17], sized('t', 'l', 2400), line('설명을 입력하세요')) + small(4)],
  ['내용 두 개', 'twoObj', title() + holder(3, '왼쪽 내용', 'sz="half" idx="1"', [2.33, 5.07, 14.39, 12.09], PLAIN, BODY) + holder(4, '오른쪽 내용', 'sz="half" idx="2"', [17.15, 5.07, 14.39, 12.09], PLAIN, BODY) + small(5)],
  ['제목만', 'titleOnly', title() + small(3)],
  ['빈 화면', 'blank', small(2)],
];
const links = (...to: [kind: string, target: string][]) =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${to.map(([kind, target], i) => `<Relationship Id="rId${i + 1}" Type="${OFFICE}/relationships/${kind}" Target="${target}"/>`).join('')}</Relationships>`;
const level = (n: number, size: number, bullet: boolean) =>
  `<a:lvl${n}pPr marL="${bullet ? 228600 + (n - 1) * 457200 : 0}" indent="${bullet ? -228600 : 0}" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="1" hangingPunct="1"><a:lnSpc><a:spcPct val="${bullet ? 100000 : 90000}"/></a:lnSpc><a:spcBef>${bullet ? `<a:spcPts val="${n === 1 ? 1000 : 500}"/>` : '<a:spcPct val="0"/>'}</a:spcBef>` +
  `${bullet ? '<a:buFont typeface="Arial"/><a:buChar char="•"/>' : '<a:buNone/>'}<a:defRPr sz="${size}" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+m${bullet ? 'n' : 'j'}-lt"/><a:ea typeface="+m${bullet ? 'n' : 'j'}-ea"/><a:cs typeface="+m${bullet ? 'n' : 'j'}-cs"/></a:defRPr></a:lvl${n}pPr>`;
const other = Array.from({ length: 9 }, (_, i) => `<a:lvl${i + 1}pPr marL="${i * 457200}" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="1" hangingPunct="1"><a:defRPr sz="1800" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl${i + 1}pPr>`).join('');
const faint = (align: string) => `<a:bodyPr anchor="ctr"/><a:lstStyle><a:lvl1pPr algn="${align}"><a:defRPr sz="1200"><a:solidFill><a:srgbClr val="7F7F7F"/></a:solidFill></a:defRPr></a:lvl1pPr></a:lstStyle>`;
const MAP = 'bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"';

const deck: Record<string, string> = {
  '[Content_Types].xml':
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/ppt/presentation.xml" ContentType="${DECK}.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${DECK}.slideMaster+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="${DECK}.slide+xml"/>` +
    `<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>${LAYOUTS.map((_, i) => `<Override PartName="/ppt/slideLayouts/slideLayout${i + 1}.xml" ContentType="${DECK}.slideLayout+xml"/>`).join('')}</Types>`,
  '_rels/.rels': links(['officeDocument', 'ppt/presentation.xml']),
  'ppt/_rels/presentation.xml.rels': links(['slideMaster', 'slideMasters/slideMaster1.xml'], ['slide', 'slides/slide1.xml'], ['theme', 'theme/theme1.xml']),
  'ppt/presentation.xml': `<p:presentation ${P} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle>${other}</p:defaultTextStyle></p:presentation>`,
  'ppt/theme/theme1.xml': theme(),
  'ppt/slideMasters/_rels/slideMaster1.xml.rels': links(...LAYOUTS.map((_, i): [string, string] => ['slideLayout', `../slideLayouts/slideLayout${i + 1}.xml`]), ['theme', '../theme/theme1.xml']),
  'ppt/slideMasters/slideMaster1.xml':
    `<p:sldMaster ${P}><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>${TREE}` +
    holder(2, '제목', 'type="title"', [2.33, 1.01, 29.21, 3.68], '<a:bodyPr anchor="ctr"><a:normAutofit/></a:bodyPr><a:lstStyle/>', line('제목을 입력하세요')) +
    holder(3, '내용', 'type="body" idx="1"', [2.33, 5.07, 29.21, 12.09], '<a:bodyPr><a:normAutofit/></a:bodyPr><a:lstStyle/>', BODY) +
    holder(4, '날짜', 'type="dt" sz="half" idx="2"', [2.33, 17.66, 7.62, 1.01], faint('l'), '<a:p><a:endParaRPr lang="ko-KR"/></a:p>') +
    holder(5, '바닥글', 'type="ftr" sz="quarter" idx="3"', [11.22, 17.66, 11.43, 1.01], faint('ctr'), '<a:p><a:endParaRPr lang="ko-KR"/></a:p>') +
    holder(6, '페이지 번호', 'type="sldNum" sz="quarter" idx="4"', [23.92, 17.66, 7.62, 1.01], faint('r'), '<a:p><a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="ko-KR"/><a:t>‹#›</a:t></a:fld><a:endParaRPr lang="ko-KR"/></a:p>') +
    `</p:spTree></p:cSld><p:clrMap ${MAP}/><p:sldLayoutIdLst>${LAYOUTS.map((_, i) => `<p:sldLayoutId id="${2147483649 + i}" r:id="rId${i + 1}"/>`).join('')}</p:sldLayoutIdLst>` +
    `<p:txStyles><p:titleStyle>${level(1, 4000, false)}</p:titleStyle><p:bodyStyle>${[2400, 2000, 1800, 1600, 1600, 1600, 1600, 1600, 1600].map((size, i) => level(i + 1, size, true)).join('')}</p:bodyStyle><p:otherStyle>${other}</p:otherStyle></p:txStyles></p:sldMaster>`,
  'ppt/slides/_rels/slide1.xml.rels': links(['slideLayout', '../slideLayouts/slideLayout1.xml']),
  'ppt/slides/slide1.xml':
    `<p:sld ${P}><p:cSld><p:spTree>${TREE}${holder(2, '제목', 'type="ctrTitle"', undefined, PLAIN, '<a:p><a:endParaRPr lang="ko-KR"/></a:p>')}${holder(3, '부제목', 'type="subTitle" idx="1"', undefined, PLAIN, '<a:p><a:endParaRPr lang="ko-KR"/></a:p>')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`,
};
LAYOUTS.forEach(([name, type, shapes], i) => {
  deck[`ppt/slideLayouts/slideLayout${i + 1}.xml`] = `<p:sldLayout ${P} type="${type}" preserve="1"><p:cSld name="${name}"><p:spTree>${TREE}${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
  deck[`ppt/slideLayouts/_rels/slideLayout${i + 1}.xml.rels`] = links(['slideMaster', '../slideMasters/slideMaster1.xml']);
});

for (const [kind, parts] of Object.entries({ docx: word, xlsx: sheet, pptx: deck })) {
  const zip = new JSZip();
  // 다시 만들어도 같은 파일이 되게 한다.
  for (const [name, text] of Object.entries(parts)) zip.file(name, HEAD + text, { date: new Date(Date.UTC(2026, 0, 1)), createFolders: false });
  writeFileSync(`src-tauri/blank/blank.${kind}`, await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
}
