// 프로그램에 들어가는 오픈소스의 이름, 주소, 사용 조건 전문을 public/licenses.txt 로 모은다.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

interface Part {
  name: string;
  license: string;
  url: string;
  folder: string;
}

/** 저장소 주소는 글자이거나 { url } 이다. */
const urlOf = (repository: string | { url: string } | undefined, name: string): string =>
  (typeof repository === 'string' ? repository : repository?.url)?.replace(/^git\+/, '') ?? `https://www.npmjs.com/package/${name}`;

const locked: Record<string, { dev?: boolean; optional?: boolean }> = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages;
const npm: Part[] = Object.entries(locked)
  .filter(([folder, { dev, optional }]) => folder && !dev && !optional)
  .map(([folder]) => {
    const { name, version, license, repository } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
    return { name: `${name} ${version}`, license, url: urlOf(repository, name), folder };
  });

interface Crate {
  name: string;
  version: string;
  license: string | null;
  repository: string | null;
  source: string | null;
  manifest_path: string;
}
const metadata = execFileSync(
  'cargo',
  ['metadata', '--format-version', '1', '--locked', '--filter-platform', 'x86_64-pc-windows-msvc', '--manifest-path', 'src-tauri/Cargo.toml'],
  { maxBuffer: 1 << 28 },
);
const cargo: Part[] = (JSON.parse(metadata.toString()).packages as Crate[])
  .filter(({ source }) => source) // 우리 프로그램은 뺀다
  .map(({ name, version, license, repository, manifest_path }) => ({
    name: `${name} ${version}`,
    license: license ?? '',
    url: repository ?? `https://crates.io/crates/${name}`,
    folder: dirname(manifest_path),
  }));

const LICENSE_FILE = /^(?:licen[cs]e|copying|notice|copyright|unlicense|third[-_]party)/i;

/**
 * 받은 꾸러미에 사용 조건 전문이 없는 것. 같은 저장소에서 나온 다른 꾸러미의 전문이나, scripts/licenses 에 둔 것을 싣는다.
 * onnxruntime, webview2-com, nodable 은 만든 이의 저장소에 있는 것과 같고, 나머지는 꾸러미에 적힌 만든 이와 조건으로 적었다.
 */
const text = (name: string) => `scripts/licenses/${name}.txt`;
const BORROWED: Record<string, string[] | { from: string }> = {
  '@lit-labs/ssr-dom-shim': { from: 'lit' },
  'alloc-stdlib': { from: 'alloc-no-stdlib' },
  'tauri-plugin': { from: 'tauri' },
  selectors: { from: 'cssparser' }, // 둘 다 MPL-2.0 이고 전문이 같다
  isarray: ['node_modules/isarray/README.md'],
  '@nodable/entities': [text('nodable')],
  brotli: [text('devongovett')],
  dfa: [text('devongovett')],
  'guid-typescript': [text('guid-typescript')],
  'onnxruntime-common': [text('onnxruntime')],
  'onnxruntime-web': [text('onnxruntime'), text('onnxruntime-third-party')],
  'webview2-com': [text('webview2-com')],
  'webview2-com-macros': [text('webview2-com')],
  'webview2-com-sys': [text('webview2-com')],
};

/** 폴더와, 그 안에 함께 든 다른 구성 요소의 고지문까지 찾는다. */
function textsIn(folder: string, depth = 2): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return depth && !/^(?:node_modules|src|tests?|examples?)$/.test(entry.name) ? textsIn(path, depth - 1) : [];
    if (/\.(?:[cm]?[jt]s|map)$/.test(entry.name)) return []; // 이름에 notice 가 든 코드
    return LICENSE_FILE.test(entry.name) || /[\\/]notices$/.test(folder) ? [path] : [];
  });
}

// 같은 전문은 한 번만 싣고, 그것을 쓰는 이름을 위에 모은다.
const users = new Map<string, string[]>();
// npm 이나 cargo 로 받지 않고 저장소에 넣어 둔 것
const bundled: Part[] = [
  { name: '나눔고딕, 나눔명조', license: 'OFL-1.1', url: 'http://hangeul.naver.com/', folder: 'src/fonts/nanum' },
  { name: 'Carlito', license: 'OFL-1.1', url: 'https://github.com/googlefonts/carlito', folder: 'src/fonts/carlito' },
  { name: 'PP-OCRv5 (글자 찾기, 한국어 글자 인식)', license: 'Apache-2.0', url: 'https://github.com/PaddlePaddle/PaddleOCR', folder: 'public/ocr' },
  // 용량을 줄이려고 모델의 수를 8비트로 바꾸었다.
  { name: 'BiRefNet lite (배경 찾기)', license: 'MIT', url: 'https://github.com/ZhengPeng7/BiRefNet', folder: 'public/ai/cut' },
  { name: 'U-2-Netp (배경 빨리 찾기)', license: 'Apache-2.0', url: 'https://github.com/xuebinqin/U-2-Net', folder: 'public/ai/fast' },
  { name: 'MediaPipe BlazeFace (얼굴 찾기, ONNX로 바꿈)', license: 'Apache-2.0', url: 'https://github.com/google-ai-edge/mediapipe', folder: 'public/ai/face' },
  { name: 'Real-ESRGAN general x4v3 (사진 늘리기, ONNX로 바꿈)', license: 'BSD-3-Clause', url: 'https://github.com/xinntao/Real-ESRGAN', folder: 'public/ai/grow' },
];
const parts = [...npm, ...cargo, ...bundled].sort((a, b) => a.name.localeCompare(b.name));
for (const { name, folder } of parts) {
  if (!existsSync(folder)) throw new Error(`설치되지 않은 구성 요소: ${name}`);
  const plain = name.replace(/ \S+$/, '');
  let texts = textsIn(folder);
  if (!texts.length) {
    const borrowed = BORROWED[plain];
    texts = Array.isArray(borrowed) ? borrowed : borrowed ? textsIn(parts.find((part) => part.name.replace(/ \S+$/, '') === borrowed.from)!.folder) : [];
    // 저작권 표시와 전문을 함께 넣는 것이 대부분의 사용 조건이다. 새로 생기면 BORROWED 에 채운다.
    if (!texts.length) throw new Error(`사용 조건 전문이 없는 구성 요소: ${name}`);
  }
  for (const file of texts) {
    const text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trim();
    users.set(text, [...(users.get(text) ?? []), `${name} (${relative(folder, file).replaceAll('\\', '/')})`]);
  }
}

const line = '='.repeat(72);
mkdirSync('public', { recursive: true });
writeFileSync(
  'public/licenses.txt',
  [
    'N-Vkit 에 들어 있는 오픈소스',
    '',
    'MPL-2.0 으로 받은 구성 요소는 고치지 않고 그대로 썼으며, 아래 주소에서 소스 코드를 받을 수 있습니다.',
    '둘 가운데 하나를 고를 수 있는 구성 요소는 jszip 은 MIT, dompurify 는 Apache-2.0 으로 받았습니다.',
    '',
    ...parts.map(({ name, license, url }) => `${name} | ${license} | ${url}`),
    ...[...users].flatMap(([text, names]) => ['', line, names.join('\n'), line, '', text]),
    '',
  ].join('\n'),
);
console.log(`구성 요소 ${parts.length}개, 사용 조건 ${users.size}종`);
