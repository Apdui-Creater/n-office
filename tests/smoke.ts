// 설치된 N-Vkit 로 시험 문서를 열어 보고, 창마다 끝까지 열렸는지 확인한다. Windows 에서만 돈다.
// 화면을 들여다보는 포트는 windows.yml 이 WebView2 정책으로 열어 둔다.
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDFDocument, degrees } from '@cantoo/pdf-lib';
import JSZip from 'jszip';
import { addMoves, movesOf, pivotsOf } from './kept.ts';
import { DRAW_SCAN, jpgsIn, lightIn, scannedPdf, SECRETS, sensitivePdf, traces, type Box } from './secrets.ts';

const PORT = 9222;
const EXPECTED: Record<string, number> = {
  'elements.hwp': 5,
  'elements.hwpx': 5,
  'elements.pptx': 2,
  'elements.docx': 6,
  'elements.pdf': 6,
  'elements.xlsx': 6,
};

/** 묶음에 담을 파일과 발표를 시작할 페이지(0부터) */
const BUNDLE: Record<string, { from: string; start: number }> = {
  '한글.hwp': { from: 'elements.hwp', start: 0 },
  '발표.pptx': { from: 'elements.pptx', start: 1 },
  '사진.jpg': { from: 'photos/1.jpg', start: 0 },
  '워드.docx': { from: 'elements.docx', start: 0 },
  '별첨.pdf': { from: 'elements.pdf', start: 0 },
  '엑셀.xlsx': { from: 'elements.xlsx', start: 0 },
};

const exe = join(process.env.LOCALAPPDATA!, 'N-Vkit', 'n-vkit.exe');
const files = Object.keys(EXPECTED).map((name) => resolve('tests/fixtures', name));
const run = (args: string[]) => spawn(exe, args, { stdio: 'inherit' });

type Target = { title: string; type: string; url: string; webSocketDebuggerUrl: string };
const pages = async (): Promise<Target[]> => {
  try {
    const list: Target[] = await (await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(10_000) })).json();
    return list.filter((t) => t.type === 'page');
  } catch {
    return []; // 아직 켜지는 중
  }
};
const isStrip = ({ url }: Target) => url.endsWith('/tabs.html');
/** 문서와 홈, 따로 뜨는 창. 창마다 있는 탭 줄은 뺀다. */
const targets = async () => (await pages()).filter((target) => !isStrip(target));
const strips = async () => (await pages()).filter(isStrip);

async function command<T>(target: Target, method: string, params: object): Promise<T> {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  // 닫히는 중인 화면은 대답하지 않을 수 있다.
  const late = AbortSignal.timeout(30_000);
  try {
    return await new Promise<T>((done, fail) => {
      late.onabort = () => fail(new Error(`${target.title} (${target.url}) 이 ${method} 에 대답하지 않음`));
      socket.onerror = socket.onclose = () => fail(new Error(`${target.title} (${target.url}) 과 끊김`));
      socket.onmessage = (e) => done(JSON.parse(e.data).result);
      socket.onopen = () => socket.send(JSON.stringify({ id: 1, method, params }));
    });
  } finally {
    socket.close();
  }
}

const evaluate = async <T>(target: Target, expression: string): Promise<T> => {
  const { result, exceptionDetails } = await command<{ result: { value: T }; exceptionDetails?: { exception?: { description?: string } } }>(target, 'Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true, // 복사처럼 사용자가 눌러야 되는 기능도 시험한다
  });
  if (exceptionDetails) throw new Error(`화면에서 난 오류: ${exceptionDetails.exception?.description}\n${expression}`);
  return result.value;
};

async function until<T>(what: string, check: () => Promise<T | undefined>, most = 60_000): Promise<T> {
  let problem: unknown;
  for (const end = Date.now() + most; Date.now() < end; await sleep(500)) {
    // 화면이 아직 덜 그려져 난 오류일 수 있으므로 기다려 본다.
    const value = await check().catch((error) => void (problem = error));
    if (value !== undefined) return value;
  }
  throw new Error(`시간 초과: ${what}`, { cause: problem });
}

const windowOf = (name: string) =>
  until(`${name} 창`, async () => {
    for (const target of await targets()) {
      if ((await evaluate<string>(target, 'document.title')).startsWith(name)) return target;
    }
    return undefined;
  });

/** 프로그램이 떠 있는 동안의 프로세스와 화면(base64 JPEG)을 로그에 남긴다. */
function describeFailure(): void {
  const script = `
    Get-CimInstance Win32_Process | Where-Object Name -match 'n-vkit|msedgewebview2' | ForEach-Object { $_.Name + ' ' + $_.CommandLine }
    Get-Process | Where-Object MainWindowTitle | ForEach-Object { 'window: ' + $_.ProcessName + ' / ' + $_.MainWindowTitle + ' / 응답 ' + $_.Responding }
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $area = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $image = New-Object System.Drawing.Bitmap $area.Width, $area.Height
    [System.Drawing.Graphics]::FromImage($image).CopyFromScreen(0, 0, 0, 0, $image.Size)
    $small = New-Object System.Drawing.Bitmap $image, 800, 600
    $stream = New-Object System.IO.MemoryStream
    $small.Save($stream, [System.Drawing.Imaging.ImageFormat]::Jpeg)
    'screen: ' + [Convert]::ToBase64String($stream.ToArray())`;
  console.log(execFileSync('pwsh', ['-NoProfile', '-Command', script]).toString());
}

/** 지금 앞에 있는 창과 입력을 받는 칸 */
function describeFocus(): void {
  const script = `Add-Type -Namespace N -Name W -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p); [DllImport("user32.dll")] public static extern bool GetGUIThreadInfo(uint t, long[] i); [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n); [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);'
    function Say($what, $h) { $c = [Text.StringBuilder]::new(200); $t = [Text.StringBuilder]::new(200); $null = [N.W]::GetClassName($h, $c, 200); $null = [N.W]::GetWindowText($h, $t, 200); "입력: $what $h $c / $t" }
    $front = [N.W]::GetForegroundWindow(); Say '앞 창' $front
    $p = [uint32]0; $thread = [N.W]::GetWindowThreadProcessId($front, [ref]$p)
    $info = [long[]]::new(9); $info[0] = 72; $null = [N.W]::GetGUIThreadInfo($thread, $info)
    Say '활성' ([IntPtr]$info[1]); Say '입력 칸' ([IntPtr]$info[2])`;
  console.log(execFileSync('pwsh', ['-NoProfile', '-Command', script]).toString());
}

const NOTE = '껐다 켜도 남을 노트';

const shoot = async (target: Target, name: string) => {
  const { data } = await command<{ data: string }>(target, 'Page.captureScreenshot', { format: 'png' });
  writeFileSync(join('smoke-out', `${name}.png`), Buffer.from(data, 'base64'));
};

/** 화면에 그 글자가 적힌 단추를 누른다. 감춰 둔 다른 도구에도 같은 이름이 있어 보이는 것을 고른다. */
const press = (target: Target, label: string) =>
  evaluate(target, `[...document.querySelectorAll('button')].findLast((b) => b.getClientRects().length && b.textContent.startsWith(${JSON.stringify(label)})).click()`);

/** 창을 닫으라는 신호를 보낸다. 제목 줄의 X 를 누른 것과 같다. */
const askToClose = (title: string) =>
  execFileSync('pwsh', [
    '-NoProfile',
    '-Command',
    `Add-Type -Namespace N -Name W -MemberDefinition '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t); [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);'
     [N.W]::PostMessage([N.W]::FindWindow([NullString]::Value, '${title}'), 0x10, 0, 0)`,
  ]);

/** 창의 맨 위가 화면에서 어디인지 */
const topOf = (title: string) =>
  Number(
    execFileSync('pwsh', [
      '-NoProfile',
      '-Command',
      `Add-Type -Namespace N -Name W -MemberDefinition '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t); [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, int[] r);'
       $r = [int[]](0, 0, 0, 0)
       if (-not [N.W]::GetWindowRect([N.W]::FindWindow([NullString]::Value, '${title}'), $r)) { throw '창이 없음' }
       $r[1]`,
    ]).toString(),
  );

/** 그 이름의 탭이 있는 탭 줄과 탭의 자리 */
const tabOf = (name: string) =>
  until(`${name} 탭`, async () => {
    for (const strip of await strips()) {
      const box = await evaluate<{ x: number; y: number } | undefined>(strip, `[...document.querySelectorAll('.tab-face')].find((face) => face.title.startsWith(${JSON.stringify(name)}))?.getBoundingClientRect().toJSON()`).catch(() => undefined);
      if (box) return { strip, ...box };
    }
    return undefined;
  });

const closeTab = async (name: string) => {
  const { strip } = await tabOf(name);
  await evaluate(strip, `[...document.querySelectorAll('.tab')].find((tab) => tab.querySelector('.tab-face').title.startsWith(${JSON.stringify(name)})).querySelector('.tab-close').click()`).catch(() => {}); // 마지막 탭이면 창이 닫혀 대답도 끊긴다.
};

/** 진짜 마우스로 탭을 끌어 그 창의 안쪽에서 잰 자리에, 창 제목이 비어 있으면 화면에서 잰 자리에 놓는다. */
async function drag(name: string, title: string, toX: number, toY: number): Promise<void> {
  const { strip, x, y } = await tabOf(name);
  const shown = await evaluate<string>(strip, `document.querySelector('.tab.active .tab-face').title`);
  const from = shown === '홈' ? 'N-Vkit' : `${shown} - N-Vkit`;
  execFileSync('pwsh', [
    '-NoProfile',
    '-Command',
    `Add-Type -Namespace N -Name W -MemberDefinition '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t); [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, int[] p); [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, IntPtr e);'
     function At($title, $x, $y) {
       $at = [int[]]($x, $y)
       if ($title -and -not [N.W]::ClientToScreen([N.W]::FindWindow([NullString]::Value, $title), $at)) { throw "창이 없음: $title" }
       , $at
     }
     $from = At '${from}' ${Math.round(x + 60)} ${Math.round(y + 12)}
     $to = At '${title}' ${toX} ${toY}
     $null = [N.W]::SetCursorPos($from[0], $from[1])
     Start-Sleep -Milliseconds 300
     [N.W]::mouse_event(2, 0, 0, 0, 0)
     Start-Sleep -Milliseconds 100
     foreach ($i in 1..20) {
       $null = [N.W]::SetCursorPos([int]($from[0] + ($to[0] - $from[0]) * $i / 20), [int]($from[1] + ($to[1] - $from[1]) * $i / 20))
       Start-Sleep -Milliseconds 30
     }
     Start-Sleep -Milliseconds 200
     [N.W]::mouse_event(4, 0, 0, 0, 0)`,
  ]);
}

/** 다른 프로그램에서 파일을 끌어 그 제목의 창에 놓고, 열린 탭을 기다린다. */
async function dropOn(title: string, file: string): Promise<void> {
  const answer = execFileSync('pwsh', ['-NoProfile', '-File', 'tests/drop.ps1', '-Process', 'n-vkit', '-Title', title, '-File', file]).toString().trim();
  check(answer === 'Copy', `${title} 창에 끌어다 놓은 ${basename(file)}를 받음`, answer);
  await windowOf(`${basename(file)} `);
  await sleep(1000);
}

/** 감춰 둔 채 만든 화면이 끌어온 파일을 때때로 받지 못한 적이 있어, 프로그램을 여러 번 다시 띄워 본다. */
async function dropFiles(home: Target): Promise<Target> {
  const [hwp, , , docx, pdf, xlsx] = files;
  for (let round = 1; ; round++) {
    await dropOn('N-Vkit', hwp);
    await closeTab('elements.hwp');
    if (round === 5) break;
    app.kill();
    await until('프로그램 종료', async () => ((await targets()).length ? undefined : true));
    await sleep(2000);
    app = run([]);
    home = await windowOf('N-Vkit');
    await until('시작 화면', async () => (await evaluate<boolean>(home, `!!document.querySelector('.library-bar')`)) || undefined);
  }
  // 뒤에서 연 탭을 골라 놓는다.
  run([pdf, docx]);
  await windowOf('elements.pdf ');
  await windowOf('elements.docx ');
  run([pdf]);
  await sleep(2000);
  await dropOn('elements.pdf - N-Vkit', xlsx);
  // 다른 창으로 옮긴 탭에 놓으면 그 창에 열린다.
  run([pdf]);
  await sleep(2000);
  await drag('elements.pdf', 'elements.pdf - N-Vkit', 300, 400);
  await until('빼낸 창', async () => (await strips()).length === 2 || undefined);
  await sleep(1000);
  await dropOn('elements.pdf - N-Vkit', hwp);
  const { strip } = await tabOf('elements.hwp');
  const together = await evaluate<string>(strip, `[...document.querySelectorAll('.tab-face')].map((face) => face.title).join()`);
  check(together === 'elements.pdf,elements.hwp', '옮긴 창에 놓은 파일이 그 창에 열림', together);
  for (const name of ['elements.hwp', 'elements.pdf', 'elements.docx', 'elements.xlsx']) await closeTab(name);
  await until('홈만 남음', async () => ((await strips()).length === 1 && (await targets()).length === 1) || undefined);
  return home;
}

/** 시험 기계에는 모니터가 하나뿐이라, 화면 쪽에는 두 대로 알리고 창은 모두 그 한 대에 띄운다. */
const pretendTwoScreens = (target: Target) =>
  evaluate(
    target,
    `(() => {
       const real = window.fetch;
       window.fetch = async (url, options) => {
         const at = String(url);
         if (at.endsWith('/place_show')) {
           const body = typeof options.body === 'string' ? options.body : new TextDecoder().decode(options.body);
           options = { ...options, body: body.replaceAll('#2', '') };
         }
         const reply = await real(url, options);
         if (!at.endsWith('/screens')) return reply;
         const [one] = await reply.clone().json();
         const two = { ...one, name: one.name + '#2', x: one.x + one.width, primary: false, current: false };
         return new Response(JSON.stringify([one, two]), { status: reply.status, headers: reply.headers });
       };
     })()`,
  );

/** 노트를 쓰고, 발표자 화면과 청중 화면을 띄워 한 페이지 넘긴 뒤 끝낸다. */
async function present(): Promise<void> {
  const main = await windowOf('elements.pptx ');
  await evaluate(
    main,
    `document.getElementById('notes-toggle').click();
     document.getElementById('page').value = '1';
     document.getElementById('page').dispatchEvent(new Event('change'));
     const area = document.querySelector('#notes textarea');
     area.value = '${NOTE}';
     area.dispatchEvent(new Event('input'))`,
  );
  await until('노트 저장', async () => (await evaluate<string>(main, `document.querySelector('.note-state').textContent`)) === '저장됨' || undefined);

  const width = await evaluate<number>(main, 'innerWidth');
  await pretendTwoScreens(main);
  await evaluate(main, `document.getElementById('show-start').click()`);
  await until('발표 시작 창', async () => (await evaluate<boolean>(main, `!!document.querySelector('.screen-map .chosen')`)) || undefined);
  await press(main, '처음부터');
  const audience = await windowOf('N-Vkit 청중 화면');
  const shown = () =>
    evaluate<string>(audience, `[...document.querySelectorAll('.sheet')].filter((s) => s.style.visibility === 'visible').map((s) => s.textContent).join()`);
  await until('청중 화면 첫 페이지', async () => (await shown()).includes('발표 자료 시험') || undefined);
  await shoot(audience, 'show-audience');
  await shoot(main, 'show-presenter');
  const full = await evaluate<boolean>(main, 'innerWidth === screen.width && document.documentElement.clientWidth === innerWidth && document.documentElement.clientHeight === screen.height');
  check(full, '발표자 화면이 스크롤 막대 없이 모니터에 꽉 참');
  check((await evaluate<string>(main, `document.querySelector('.presenter textarea').value`)) === NOTE, '발표자 화면의 노트');
  // 청중 화면에서 누른 키도 발표를 넘겨야 한다.
  await evaluate(audience, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', code: 'PageDown' }))`);
  await until('청중 화면 둘째 페이지', async () => (await shown()).includes('표와 차트') || undefined);
  await press(main, '발표 끝내기');
  await until('청중 화면 닫힘', async () => ((await targets()).some((t) => t.title.includes('청중')) ? undefined : true));
  await sleep(1000);
  check((await evaluate<number>(main, 'innerWidth')) === width, '끝낸 뒤 원래 창 크기');
  check((await evaluate<string>(main, `document.getElementById('page').value`)) === '2', '끝낸 뒤 발표하던 페이지');
}

/** 마우스로 사진이나 페이지 위에 네모를 그린다. */
async function drawArea(target: Target, board = '.areas'): Promise<void> {
  const box = await until('가릴 곳을 그릴 판', () =>
    evaluate<{ x: number; y: number; width: number; height: number } | undefined>(target, `document.querySelector('${board}')?.getBoundingClientRect().toJSON()`),
  );
  const mouse = (type: string, x: number, y: number) =>
    command(target, 'Input.dispatchMouseEvent', { type, x: box.x + box.width * x, y: box.y + box.height * y, button: 'left', buttons: 1, clickCount: 1 });
  await mouse('mousePressed', 0.6, 0.1);
  await mouse('mouseMoved', 0.8, 0.3);
  await mouse('mouseReleased', 0.9, 0.4);
}

async function textOf(file: string): Promise<string[]> {
  const doc = await getDocument({ data: new Uint8Array(readFileSync(file)) }).promise;
  const texts = [];
  for (let n = 1; n <= doc.numPages; n++) texts.push((await (await doc.getPage(n)).getTextContent()).items.map((item) => ('str' in item ? item.str : '')).join(''));
  return texts;
}

let menus = 0;
/** 보고 있는 파일의 도구 단추를 펼쳐 하나를 고른다. */
async function openTool(target: Target, name: string): Promise<void> {
  await evaluate(target, `document.getElementById('file-tools').click()`);
  await until('도구 펼치기', async () => (await evaluate<boolean>(target, `document.querySelectorAll('#tool-menu:popover-open button').length > 0`)) || undefined);
  await shoot(target, `tool-menu-${++menus}`);
  await evaluate(target, `[...document.querySelectorAll('#tool-menu button')].find((b) => b.textContent === '${name}').click()`);
  check(await evaluate<boolean>(target, `!document.querySelector('#tool-menu:popover-open')`), '연 파일에서 도구 열기', name);
}

/** 열어 둔 PDF 에서 페이지를 지우고 돌려 저장하고, 두 파일로 나눈다. */
async function pdfTools(): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'pdf-'));
  const original = readFileSync('tests/fixtures/elements.pdf');
  const file = join(folder, '페이지 시험.pdf');
  writeFileSync(file, original);
  run([file]);
  const target = await windowOf('페이지 시험.pdf');
  await until('PDF 열기', async () => (await evaluate<string>(target, 'document.body.dataset.state')) === 'complete' || undefined);
  await evaluate(target, `document.getElementById('page').value = '3'; document.getElementById('page').dispatchEvent(new Event('change'))`);
  await openTool(target, '페이지 정리');
  const cards = `[...document.querySelectorAll('.cards:not([hidden]) .card')]`;
  // 그림은 보이는 페이지만 그리므로, 작은 창에서도 보이는 첫 페이지만 기다린다.
  await until('페이지 그림', async () => (await evaluate<boolean>(target, `${cards}.length === 6 && !!${cards}[0].querySelector('canvas')`)) || undefined);
  check((await evaluate<number>(target, `document.getElementById('notes').offsetWidth`)) === 0, 'PDF 도구에서는 노트 칸을 감춤');
  const save = async (made: string[]) => {
    await evaluate(target, `document.querySelector('#pdf-tools .tool-save').click()`);
    await until(`${made} 저장`, async () => (await evaluate<string>(target, `document.querySelector('#pdf-tools .tool-result').textContent`)).includes('저장했습니다') || undefined);
    return Promise.all(made.map(async (name) => (await PDFDocument.load(readFileSync(join(folder, name)))).getPages().map((page) => page.getRotation().angle)));
  };
  await evaluate(target, `${cards}[1].click(); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' })); ${cards}[0].click()`);
  await press(target, '오른쪽으로 돌리기');
  await shoot(target, 'pdf-tools');
  const [arranged] = await save(['페이지 시험_정리.pdf']);
  check(arranged.join() === '90,0,0,0,0', 'PDF 페이지를 지우고 돌려 저장', arranged);
  await press(target, '나누기');
  await press(target, '몇 페이지씩');
  await evaluate(target, `const size = document.querySelector('#pdf-tools .tool-options input'); size.value = '3'; size.dispatchEvent(new Event('input'))`);
  const split = await save(['페이지 시험_1-3페이지.pdf', '페이지 시험_4-5페이지.pdf']);
  check(split.map((pages) => pages.length).join() === '3,2', 'PDF 나누기', split);
  await press(target, '그림으로 저장');
  await evaluate(target, `document.querySelector('#pdf-tools .tool-result').textContent = ''; document.querySelector('#pdf-tools .tool-save').click()`);
  await until('그림 저장', async () => (await evaluate<string>(target, `document.querySelector('#pdf-tools .tool-result').textContent`)).includes('저장했습니다') || undefined);
  const pictures = readdirSync(folder).filter((name) => name.endsWith('.jpg'));
  check(pictures.length === 5 && pictures.every((name) => readFileSync(join(folder, name)).length > 5000), 'PDF 페이지를 그림으로', pictures);
  const decorate = async (tab: string, setUp: string, made: string) => {
    await press(target, tab);
    await evaluate(target, `${setUp}; document.querySelector('#pdf-tools .tool-result').textContent = ''`);
    const [angles] = await save([made]);
    const text = await textOf(join(folder, made));
    check(angles.join() === '90,0,0,0,0', 'PDF 꾸미기', made, `${readFileSync(join(folder, made)).length}바이트`);
    return text;
  };
  const before = await textOf(join(folder, '페이지 시험_정리.pdf'));
  const numbered = await decorate('페이지 번호', `[...document.querySelectorAll('.tool-options button')].find((b) => b.textContent === '- 1 -').click()`, '페이지 시험_페이지번호.pdf');
  check(numbered.every((text, i) => text.includes(before[i]) && text.includes(`- ${i + 1} -`)), '페이지 번호를 적고 글은 그대로임');
  await press(target, '워터마크');
  await evaluate(target, `const mark = document.querySelector('.tool-options input[type=text]'); mark.value = '대외비'; mark.dispatchEvent(new Event('input'))`);
  const all = await decorate('여러 단계', `for (const n of [1, 2, 3, 4]) document.querySelector('.steps li:nth-child(' + n + ') input').click()`, '페이지 시험_처리.pdf');
  check(all.every((text, i) => text.includes(`- ${i + 1} -`)), '여러 단계를 한 번에');
  await shoot(target, 'pdf-steps');
  await evaluate(target, `document.querySelector('.task-save input').value = '메일용'; document.querySelector('.task-save').requestSubmit()`);
  await until('작업 저장', async () => (await evaluate<boolean>(target, `!!document.querySelector('.tasks li')`)) || undefined);
  await onPages(target, folder, before);
  check(readFileSync(file).equals(original), 'PDF 원본은 그대로임');
  await evaluate(target, `document.querySelector('#pdf-tools .tool-back').click()`);
  await sleep(500);
  check((await evaluate<string>(target, `document.getElementById('page').value`)) === '3', 'PDF 도구를 닫으면 보던 페이지로 돌아옴');
  // 열어 둔 사이에 원본의 이름이 바뀌어도 도구를 쓸 수 있다.
  const away = join(folder, '다른 이름.pdf');
  renameSync(file, away);
  await openTool(target, '페이지 번호');
  await until('열어 둔 내용으로 작업', async () => (await evaluate<string>(target, `document.querySelector('#pdf-tools .tool-files').textContent`)).includes('6페이지 · 원본을 읽지 못해') || undefined);
  await save(['페이지 시험_페이지번호 (2).pdf']);
  check((await textOf(join(folder, '페이지 시험_페이지번호 (2).pdf'))).length === 6, '원본의 이름이 바뀌어도 열어 둔 내용으로 저장');
  await evaluate(target, `document.querySelector('#pdf-tools .tool-back').click()`);
  renameSync(away, file);
  await openTool(target, '다른 문서와 비교');
  await until('비교에 담기', async () => (await evaluate<string>(target, `document.getElementById('versus').innerText`)).includes('페이지 시험.pdf') || undefined);
  await evaluate(target, `document.querySelector('#versus .tool-back').click()`);
  check((await evaluate<string>(target, 'document.body.dataset.part')) === 'pages', '비교를 닫으면 보던 문서로 돌아옴');
}

/** 번호를 가린 파일을 뒤지고 글자까지 읽어도 번호가 나오지 않는지 */
async function hideSecrets(): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'hide-'));
  const data = await sensitivePdf();
  writeFileSync(join(folder, '번호.pdf'), data);
  check((await traces(data)).length === Object.keys(SECRETS).length, '가리기 전에는 번호를 모두 찾아냄');
  const save = async (target: Target, tab: string, name: string) => {
    await evaluate(target, `document.querySelector('#pdf-tools .tool-result').textContent = ''; document.querySelector('#pdf-tools .tool-save').click()`);
    await until(`${tab} 저장`, async () => (await evaluate<string>(target, `document.querySelector('#pdf-tools .tool-result').textContent`)).includes('저장했습니다') || undefined);
    return join(folder, name);
  };
  const ready = async (name: string) => {
    run([join(folder, name)]);
    const target = await windowOf(name);
    await until(`${name} 열기`, async () => (await evaluate<string>(target, 'document.body.dataset.state')) === 'complete' || undefined);
    return target;
  };
  const seek = async (target: Target) => {
    await openTool(target, '가리기');
    await until('크게 펼친 페이지', async () => (await evaluate<boolean>(target, `!!document.querySelector('.leaf canvas')`)) || undefined);
    await evaluate(target, `document.querySelector('.tool-options button.primary').click()`);
    await until('민감정보 찾기', async () => (await evaluate<string>(target, `document.querySelector('#pdf-tools .tool-result').textContent`)).includes('찾았습니다') || undefined);
  };
  const target = await ready('번호.pdf');
  await seek(target);
  const found = await evaluate<string>(target, `document.querySelector('.finds').textContent`);
  check(['본문', '본문의 계좌번호', '양식 칸', '메모'].every((name) => found.includes(SECRETS[name as keyof typeof SECRETS])), '가릴 번호를 찾아 목록으로 보여 줌', found);
  check(await evaluate<boolean>(target, `document.querySelector('#pdf-tools .tool-save').disabled`), '고른 것을 가리기 전에는 저장하지 못함');
  await press(target, '고른');
  await shoot(target, 'pdf-hide-secrets');
  const hidden = await save(target, '가리기', '번호_가림.pdf');
  const left = await traces(new Uint8Array(readFileSync(hidden)));
  check(!left.length, '가린 번호가 새 파일 어디에도 없음', left);
  const second = await ready('번호_가림.pdf');
  await openTool(second, '글자 인식');
  await until('가린 파일을 도구에 담기', async () => (await evaluate<boolean>(second, `!document.querySelector('#pdf-tools .tool-save').disabled`)) || undefined);
  const read = await textOf(await save(second, '글자 인식', '번호_가림_글자인식.pdf'));
  await shoot(second, 'pdf-hide-read');
  const digits = read.join('').replace(/\D/g, '');
  check(digits.includes('2468') && !/9001|1234567|567890/.test(digits), '가린 자리를 글자 인식으로도 읽지 못함', read);

  // 그림뿐인 스캔은 JPG 로 저장된다. 가린 자리의 점이 모두 검은지 본다.
  const scan = await evaluate<{ data: string; boxes: Box[] }>(second, DRAW_SCAN);
  writeFileSync(join(folder, '번호 스캔.pdf'), await scannedPdf(Buffer.from(scan.data, 'base64')));
  const third = await ready('번호 스캔.pdf');
  await seek(third);
  await press(third, '고른');
  await shoot(third, 'pdf-hide-scan');
  const jpgs = await jpgsIn(new Uint8Array(readFileSync(await save(third, '가리기', '번호 스캔_가림.pdf'))));
  check(jpgs.length === 1, '스캔을 가리면 처음 그림은 없고 가린 그림만 JPG 로 남음', jpgs.length);
  const [number, account, shown] = await evaluate<{ most: number; least: number }[]>(third, lightIn(jpgs[0], scan.boxes));
  check(number.most < 60 && account.most < 60, 'JPG 로 저장해도 가린 자리는 모두 검음', { number, account });
  check(shown.most > 180 && shown.least < 90, '가리지 않은 글은 그대로 보임', shown);
}

/** 1,000페이지 PDF 를 열고, 도구에 담고, 그만두고, 저장하는 동안 화면이 멈추지 않는지 */
async function largePdf(): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'large-'));
  const file = join(folder, '천 페이지.pdf');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont('Helvetica');
  const photo = await doc.embedJpg(readFileSync('tests/fixtures/photos/1.jpg'));
  for (let n = 1; n <= 1000; n++) {
    const page = doc.addPage([595, 842]);
    for (let line = 0; line < 40; line++) page.drawText(`Page ${n} line ${line} the quick brown fox jumps over the lazy dog`, { x: 50, y: 780 - line * 16, size: 11, font });
    if (n % 10 === 0) page.drawImage(photo, { x: 50, y: 30, width: 120, height: 90 });
  }
  writeFileSync(file, await doc.save());
  const began = Date.now();
  run([file]);
  const target = await windowOf('천 페이지.pdf');
  // 화면이 가장 오래 멈춘 시간을 잰다.
  await evaluate(target, `(() => { let last = performance.now(); window.stuck = 0; setInterval(() => { const now = performance.now(); window.stuck = Math.max(window.stuck, now - last - 50); last = now; }, 50); })()`);
  const stuck = async () => Math.round(await evaluate<number>(target, `(() => { const most = window.stuck; window.stuck = 0; return most; })()`));
  await until('천 페이지 열기', async () => (await evaluate<string>(target, 'document.body.dataset.state')) === 'complete' || undefined, 120_000);
  check((await evaluate<string>(target, `document.getElementById('page-count').textContent`)) === '1000', '1,000페이지 PDF 열기', `${Date.now() - began}ms`, `가장 오래 멈춘 시간 ${await stuck()}ms`);
  const ready = (what: string) => until(what, async () => (await evaluate<boolean>(target, `!document.querySelector('#pdf-tools .tool-save').disabled`)) || undefined, 120_000);
  const result = () => evaluate<string>(target, `document.querySelector('#pdf-tools .tool-result').textContent`);
  const click = () => evaluate(target, `document.querySelector('#pdf-tools .tool-result').textContent = ''; document.querySelector('#pdf-tools .tool-save').click()`);
  let from = Date.now();
  await openTool(target, '그림으로 저장');
  await ready('천 페이지 담기');
  check(true, '1,000페이지를 도구에 담기', `${Date.now() - from}ms`, `가장 오래 멈춘 시간 ${await stuck()}ms`);
  await click();
  await sleep(3000);
  from = Date.now();
  await press(target, '그만하기');
  await until('그만두기', async () => (await evaluate<string>(target, `document.querySelector('#pdf-tools .tool-save').textContent`)) !== '그만하기' || undefined, 30_000);
  const after = Date.now() - from;
  const left = readdirSync(folder).length;
  await sleep(2000);
  check(after < 5000 && readdirSync(folder).length === left, '그림으로 바꾸는 일을 그만두기', `${after}ms`, `파일 ${left}개`, `가장 오래 멈춘 시간 ${await stuck()}ms`);
  await press(target, '페이지 번호');
  await ready('페이지 번호 준비');
  from = Date.now();
  await click();
  await until('천 페이지 저장', async () => (await result()).includes('저장했습니다') || undefined, 180_000);
  const memory = await evaluate<number>(target, 'Math.round(performance.memory.usedJSHeapSize / 1048576)');
  const slow = await stuck();
  const saved = await PDFDocument.load(readFileSync(join(folder, '천 페이지_페이지번호.pdf')), { updateMetadata: false });
  check(saved.getPageCount() === 1000 && slow < 3000, '1,000페이지에 번호를 적어 저장', `${Date.now() - from}ms`, `가장 오래 멈춘 시간 ${slow}ms`, `화면이 쓰는 메모리 ${memory}MB`);
}

/** 스캔한 PDF 의 글자를 읽어, 찾을 수 있는 PDF 와 고칠 수 있는 Word 로 만든다. */
async function readScan(): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'scan-'));
  const file = join(folder, '스캔.pdf');
  cpSync('tests/fixtures/scan.pdf', file);
  run([file]);
  const target = await windowOf('스캔.pdf');
  await until('스캔 열기', async () => (await evaluate<string>(target, 'document.body.dataset.state')) === 'complete' || undefined);
  await openTool(target, '페이지 정리');
  await until('스캔 페이지', async () => (await evaluate<boolean>(target, `!!document.querySelector('.cards:not([hidden]) .card canvas')`)) || undefined);
  const save = async (tab: string) => {
    await press(target, tab);
    const began = Date.now();
    await evaluate(target, `document.querySelector('#pdf-tools .tool-result').textContent = ''; document.querySelector('#pdf-tools .tool-save').click()`);
    await until(`${tab} 저장`, async () => (await evaluate<string>(target, `document.querySelector('#pdf-tools .tool-result').textContent`)).includes('저장했습니다') || undefined);
    return `${Date.now() - began}ms`;
  };
  const took = await save('글자 인식');
  await shoot(target, 'scan');
  const text = (await textOf(join(folder, '스캔_글자인식.pdf'))).join('').replace(/\s/g, '');
  check(['업무위탁계약서', '매달1,250,000원을지급한다', '홍길동', '2026년12월31일'].every((part) => text.includes(part)), '스캔에서 글자 읽기', took, text.slice(0, 60));
  await save('Word·PPT로');
  const word = await (await JSZip.loadAsync(readFileSync(join(folder, '스캔.docx')))).file('word/document.xml')!.async('string');
  check(word.includes('<w:tbl>') && word.includes('홍길동'), '스캔을 Word로');
  await press(target, '가리기');
  await until('크게 펼친 스캔', async () => (await evaluate<boolean>(target, `!!document.querySelector('.leaf canvas')`)) || undefined);
  await evaluate(target, `document.querySelector('.tool-options button.primary').click()`);
  await until('스캔에서 찾기', async () => (await evaluate<string>(target, `document.querySelector('#pdf-tools .tool-result').textContent`)).includes('찾았습니다') || undefined);
  const listed = await evaluate<string>(target, `document.querySelector('.finds').textContent`);
  check(listed.includes('홍길동'), '그림으로 된 PDF에서도 가릴 것을 찾음', listed);
  await press(target, '고른');
  await shoot(target, 'scan-hide');
  await save('가리기');
  check((await PDFDocument.load(readFileSync(join(folder, '스캔_가림.pdf')))).getPageCount() > 0, '찾은 것을 한 번에 가려 저장');
}

/** 한글 문서의 글을 바꾸고, 형식을 바꾸고, 나누고, 암호를 건 뒤 그 문서를 암호로 연다. */
async function hwpTools(): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'hwp-'));
  const original = readFileSync('tests/fixtures/elements.hwp');
  const file = join(folder, '한글 시험.hwp');
  writeFileSync(file, original);
  run([file]);
  const target = await windowOf('한글 시험.hwp');
  await until('한글 문서 열기', async () => (await evaluate<string>(target, 'document.body.dataset.state')) === 'complete' || undefined);
  await openTool(target, '찾아 바꾸기');
  const save = async (tool: string, setUp: string) => {
    await evaluate(target, `document.querySelector('#hwp-tools [data-tool=${tool}]').click()`);
    await evaluate(
      target,
      `(() => {
         const type = (at, text) => { const input = document.querySelectorAll('#hwp-tools .tool-body section:last-child input')[at]; input.value = text; input.dispatchEvent(new Event('input')); };
         const pick = (label) => [...document.querySelectorAll('#hwp-tools .tool-body section:last-child button')].find((b) => b.textContent === label).click();
         ${setUp}
       })()`,
    );
    await until(`${tool} 준비`, async () => (await evaluate<boolean>(target, `!document.querySelector('#hwp-tools .tool-save').disabled`)) || undefined);
    await evaluate(target, `document.querySelector('#hwp-tools .tool-save').click()`);
    const said = await until(`${tool} 저장`, async () => /^.*저장(?:했|하지 않았)습니다.*$/.exec(await evaluate<string>(target, `document.querySelector('#hwp-tools .tool-result').textContent`))?.[0]);
    check(said.includes('저장했습니다'), '한글 도구', tool, said);
  };
  await save('replace', `type(0, '시험용'); type(1, '연습용');`);
  await shoot(target, 'hwp-tools');
  await save('convert', `pick('HWPX');`);
  await save('split', `type(0, '1-2, 3-');`);
  await save('lock', `type(0, '가나다12'); type(1, '가나다12');`);
  // 담아 둔 문서를 그대로 넘겨 Word 로 바꾸고, 닫으면 한글 도구로 돌아온다.
  await press(target, 'Word로 바꾸기');
  await until('한글 문서를 Word 도구에 담기', async () => (await evaluate<boolean>(target, `document.body.dataset.part === 'pdf-tools' && !document.querySelector('#pdf-tools .tool-save').disabled`)) || undefined);
  // 빌린 문서는 빼도 다시 넣을 수 있다.
  await evaluate(target, `document.querySelector('#pdf-tools .tool-files .tool-remove').click()`);
  check(await evaluate<boolean>(target, `document.querySelector('#pdf-tools .tool-save').disabled`), '빌린 문서를 뺌');
  await press(target, '다시 넣기');
  await until('뺀 문서를 다시 담기', async () => (await evaluate<boolean>(target, `!document.querySelector('#pdf-tools .tool-save').disabled && document.querySelectorAll('#pdf-tools .tool-files li').length === 1`)) || undefined);
  await evaluate(target, `document.querySelector('#pdf-tools .tool-save').click()`);
  await until('한글을 Word로', async () => existsSync(join(folder, '한글 시험.docx')) || undefined);
  await until('저장 안내', async () => (await evaluate<string>(target, `document.querySelector('#pdf-tools .tool-result').textContent`)).includes('저장했습니다') || undefined);
  await evaluate(target, `document.querySelector('#pdf-tools .tool-back').click()`);
  check((await evaluate<string>(target, 'document.body.dataset.part')) === 'hwp-tools' && (await evaluate<number>(target, `document.querySelectorAll('.hwp-list li').length`)) === 1, 'Word로 바꾼 뒤 한글 도구로 돌아옴');
  const made = readdirSync(folder).sort();
  check(['한글 시험_바꾸기.hwp', '한글 시험.hwpx', '한글 시험_1-2페이지.hwp', '한글 시험_3-5페이지.hwp', '한글 시험_암호.hwp'].every((name) => made.includes(name)), '한글 도구가 만든 파일', made);
  check(readFileSync(file).equals(original), '한글 도구가 원본을 그대로 둠');
  const pages = async (name: string, password = '') => {
    run([join(folder, name)]);
    const opened = await windowOf(name);
    if (password) {
      await until('암호 묻기', async () => (await evaluate<boolean>(opened, `!!document.querySelector('form input[aria-label="암호"]')`)) || undefined);
      await evaluate(opened, `document.querySelector('form input[aria-label="암호"]').value = ${JSON.stringify(password)}; document.querySelector('form [type=submit]').click()`);
    }
    await until(`${name} 열기`, async () => (await evaluate<string>(opened, 'document.body.dataset.state')) === 'complete' || undefined);
    return evaluate<string>(opened, `document.getElementById('page-count').textContent`);
  };
  check((await pages('한글 시험.hwpx')) === '5', 'HWPX로 바꾼 문서 열기');
  check((await pages('한글 시험_암호.hwp', '가나다12')) === '5', '암호가 걸린 한글 문서 열기');
  // 연 문서의 암호를 도구에서 다시 묻지 않는다.
  const locked = await windowOf('한글 시험_암호.hwp');
  const asked = () => evaluate<boolean>(locked, `!!document.querySelector('form input[aria-label="암호"]')`);
  await openTool(locked, '다른 문서와 비교');
  await until('암호 문서를 비교에 담기', async () => (await asked()) || (await evaluate<string>(locked, `document.getElementById('versus').innerText`)).includes('5페이지') || undefined);
  check(!(await asked()), '비교에서 암호를 다시 묻지 않음');
  await evaluate(locked, `document.querySelector('#versus .tool-back').click()`);
  await openTool(locked, 'PDF로 바꾸기');
  await until('암호 문서를 PDF로 바꾸기', async () => (await asked()) || (await evaluate<boolean>(locked, `!document.querySelector('#pdf-tools .tool-save').disabled`)) || undefined);
  check(!(await asked()), 'PDF로 바꿀 때 암호를 다시 묻지 않음');
  await evaluate(locked, `document.querySelector('#pdf-tools .tool-save').click()`);
  await until('암호 문서의 PDF', async () => readdirSync(folder).find((name) => name.endsWith('.pdf')));
}

/** 문서를 보면서 돌리고, 돌린 대로 PDF 로 저장한다. */
async function turnPages(): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'turn-'));
  for (const [name, count] of [['elements.pdf', 6], ['elements.hwp', 0], ['elements.pptx', 2]] as const) {
    const own = `돌리기 ${name}`;
    const file = join(folder, own);
    const original = readFileSync(`tests/fixtures/${name}`);
    writeFileSync(file, original);
    run([file]);
    const target = await windowOf(own);
    await until(`${own} 열기`, async () => (await evaluate<string>(target, 'document.body.dataset.state')) === 'complete' || undefined);
    const sizes = () => evaluate<boolean[]>(target, `[...document.querySelectorAll('#pages > .page')].map((page) => page.offsetWidth > page.offsetHeight)`);
    const before = await sizes();
    if (count) check(before.length === count, '돌릴 문서의 페이지', before.length);
    const tap = (label: string) => evaluate(target, `[...document.querySelectorAll('#turn-menu button')].find((each) => each.textContent === '${label}').click()`);
    await evaluate(target, `document.getElementById('turn').click()`);
    await tap('오른쪽으로');
    await tap('고른 페이지');
    await evaluate(target, `document.querySelector('#turn-menu input').value = '2'`);
    await tap('왼쪽으로');
    const after = await sizes();
    check(after.every((wide, i) => (wide === before[i]) === (i === 1)), '전체를 돌리고 2페이지만 되돌림', name, after);
    await until('돌린 페이지 그림', async () => (await evaluate<boolean>(target, `!!document.querySelector('.page > div > div > div')?.firstElementChild`)) || undefined);
    await shoot(target, `turned-${name.split('.')[1]}`);
    await tap('돌린 대로 저장');
    await until(`${own} 저장`, async () => (await evaluate<string>(target, `document.querySelector('#pdf-tools .tool-result').textContent`)).includes('저장했습니다') || undefined, 90_000);
    const made = (await PDFDocument.load(readFileSync(join(folder, `돌리기 elements_정리.pdf`)))).getPages().map((page) => page.getRotation().angle);
    check(made.length === before.length && made.every((angle, i) => angle === (i === 1 ? 0 : 90)), '돌린 대로 PDF 저장', name, made);
    rmSync(join(folder, `돌리기 elements_정리.pdf`));
    check(readFileSync(file).equals(original), '원본은 그대로', name);
  }
}

/** Word 문서를 고쳐 저장하고, 고치기 전으로 되돌리고, 새 문서를 만든다. */
async function editWord(home: Target): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'edit-'));
  const own = '고칠 문서.docx';
  const file = join(folder, own);
  const original = readFileSync('tests/fixtures/elements.docx');
  writeFileSync(file, original);
  const state = (target: Target, wanted: string) => until(`${target.title} ${wanted}`, async () => (await evaluate<string>(target, 'document.body.dataset.state')) === wanted || undefined);
  const said = (target: Target) => evaluate<string>(target, `document.querySelector('.edit-status').textContent`);
  const type = (target: Target, text: string) => command(target, 'Input.insertText', { text });
  const bodyOf = async (path: string) => (await JSZip.loadAsync(readFileSync(path))).file('word/document.xml')!.async('string');
  const save = async (target: Target) => {
    await until('저장 단추', async () => (await evaluate<boolean>(target, `!document.querySelector('.edit-top [title^="원본"]').disabled`)) || undefined);
    await press(target, '저장');
    await until('저장', async () => (await said(target)).includes('저장했습니다') || undefined);
  };
  run([file]);
  let target = await windowOf(own);
  await state(target, 'complete');
  // 두 번 눌러도 편집기는 하나만 열린다.
  await evaluate(target, `(() => { const edit = document.getElementById('edit-open'); edit.click(); edit.click(); })()`);
  await state(target, 'editing');
  check(await evaluate<boolean>(target, `document.querySelectorAll('docx-editor').length === 1 && !document.querySelector('dialog[open]')`), '[수정]을 두 번 눌러도 한 번만 열림');
  await type(target, '고친글자');
  await save(target);
  const edited = await bodyOf(file);
  check(edited.includes('고친글자') && edited.split('<w:tbl>').length === (await bodyOf('tests/fixtures/elements.docx')).split('<w:tbl>').length, 'Word 를 고쳐 원본에 저장');
  check(readdirSync(folder).length === 1, '저장하며 쓴 임시 파일이 남지 않음', readdirSync(folder));
  // 부품의 화면이 그대로 드러나거나 다른 회사의 이름이 보이면 안 된다.
  const shown = await shownOn(target);
  check(shown.includes('찾아 바꾸기') && !/Microsoft|Office|OneDrive|Copilot|검토|디자인/.test(shown), '고치는 화면에 N-Vkit 의 도구만 보임');
  await shoot(target, 'edit-word');
  // 다른 프로그램이 잡고 있으면 까닭을 알리고, 원본을 그대로 둔다.
  await type(target, '더');
  const held = spawn('pwsh', ['-NoProfile', '-Command', `$f = [IO.File]::Open('${file}', 'Open', 'Read', 'Read'); 'held'; Start-Sleep 60`]);
  await new Promise((done) => held.stdout.once('data', done));
  await press(target, '저장');
  const why = await until('저장 못 한 까닭', async () => (await evaluate<string>(target, `document.querySelector('dialog.ask[open]')?.textContent ?? ''`)) || undefined);
  check(why.includes('다른 프로그램') && readFileSync(file).length > 0 && (await bodyOf(file)) === edited, '잡혀 있는 파일은 저장하지 않고 알림', why);
  held.kill();
  await press(target, '확인');
  await until('까닭 닫힘', async () => (await evaluate<boolean>(target, `!document.querySelector('dialog.ask[open]')`)) || undefined);
  await sleep(1000);
  await save(target);
  check((await bodyOf(file)).includes('더'), '파일이 풀린 뒤 저장');
  // 수정내역을 기록하고, 목록에서 그것을 버린다.
  const mark = (title: string) => evaluate(target, `document.querySelector('.edit-bar button[title^="${title}"]').click()`);
  await mark('켜면 지금부터');
  await type(target, '남길 글');
  if (await evaluate<boolean>(target, `document.querySelector('.edit-changes').hidden`)) await mark('수정내역을 보고');
  const card = `[...document.querySelectorAll('.change-card')].find((each) => each.textContent.includes('남길 글'))`;
  const listed = await until('수정내역', async () => (await evaluate<string | undefined>(target, `${card}?.textContent`)) || undefined);
  check(/^넣음 N-Vkit 사용자 · \d{4}-/.test(listed), '기록을 켜고 쓴 글이 수정내역 목록에 나옴', listed);
  await shoot(target, 'edit-changes');
  await save(target);
  const tracked = await bodyOf(file);
  check(/<w:ins [^>]*w:author="N-Vkit 사용자"[^>]*w:date="[^".]*:00Z"/.test(tracked), '기록한 것을 Word 의 수정내역으로 저장', tracked.match(/<w:ins [^>]*>/)?.[0]);
  // [다음]으로 고른 뒤 친 글은 고른 자리에 들어가야 한다.
  await evaluate(target, `document.querySelector('.edit-changes button[title^="뒤에 있는"]').click()`);
  await type(target, '남길 글둘');
  const retyped = await until('고른 자리에 친 글', async () => ((texts) => (texts.some((each) => each.includes('글둘')) ? texts : undefined))(await evaluate<string[]>(target, `[...document.querySelectorAll('.change-card ins')].map((each) => each.textContent)`)));
  check(retyped.length === 1 && retyped[0] === '남길 글둘', '[다음]으로 고른 자리에 이어서 친 글이 들어감', retyped);
  await evaluate(target, `${card}.querySelector('button[title^="이 수정을 버"]').click()`);
  await until('버린 뒤', async () => (await evaluate<boolean>(target, `!${card}`)) || undefined);
  await save(target);
  const refused = await bodyOf(file);
  check(!refused.includes('남길 글') && refused.includes('고친글자'), '[적용 안 함]을 누르면 그 글만 빠짐');
  await mark('켜면 지금부터');
  // 고치는 사이에 다른 프로그램이 같은 파일을 저장하면 덮어쓰지 않고 묻는다.
  const others = await JSZip.loadAsync(readFileSync(file)).then((zip) => zip.file('docProps/남.txt', '남이 고친 것').generateAsync({ type: 'nodebuffer' }));
  writeFileSync(file, others);
  await type(target, '겹친글자');
  const answer = async (label: string) => {
    await press(target, '저장');
    const asked = await until('바뀐 파일을 묻는 창', async () => (await evaluate<string>(target, `document.querySelector('dialog.ask[open]')?.textContent ?? ''`)) || undefined);
    check(asked.includes('그사이 파일이 바뀌었습니다') && readFileSync(file).equals(others), '다른 프로그램이 저장한 파일을 덮어쓰지 않고 물음', asked);
    await evaluate(target, `[...document.querySelectorAll('dialog.ask[open] button')].find((each) => each.textContent === '${label}').click()`);
  };
  await answer('취소');
  await sleep(1000);
  check(readFileSync(file).equals(others), '취소하면 다른 프로그램이 저장한 것이 그대로임');
  await answer('덮어쓰기');
  await until('덮어쓰기', async () => !readFileSync(file).equals(others) || undefined);
  check((await bodyOf(file)).includes('겹친글자'), '덮어쓰기를 고르면 고친 것을 저장');
  await until('덮어쓴 뒤', async () => (await said(target)).includes('저장했습니다') || undefined);
  await press(target, '이전 파일');
  await until('이전 파일 목록', async () => (await evaluate<boolean>(target, `!!document.querySelector('.edit-history button')`)) || undefined);
  check((await evaluate<number>(target, `document.querySelectorAll('.edit-history button').length`)) >= 2, '덮어쓰면 [이전 파일]이 늘어남');
  await evaluate(target, `document.querySelector('.edit-history').lastElementChild.click()`);
  await until('되돌림', async () => readFileSync(file).equals(original) || undefined);
  check(true, '고치기 전의 파일로 되돌림');
  await sleep(1000);
  target = await windowOf(own);
  await state(target, 'complete');
  await closeTab(own);

  // 저장할 곳을 묻는 창에서 [저장]을 누른다.
  await press(home, '새 Word 문서');
  await acceptPlace('새 Word 문서를 저장할 곳');
  const made = await windowOf('새 문서.docx');
  await state(made, 'editing');
  await type(made, '새로 쓴 글');
  await save(made);
  await shoot(made, 'edit-new');
  await press(made, '수정 끝내기');
  await sleep(1000);
  const read = await windowOf('새 문서.docx');
  await state(read, 'complete');
  check((await evaluate<string>(read, `document.getElementById('pages').textContent`)).includes('새로 쓴 글'), '새 Word 문서를 만들어 쓰고 저장');
  await closeTab('새 문서.docx');
}

/** 고치는 화면에 보이는 글. 부품의 감춘 화면이 드러났는지 본다. */
const shownOn = (target: Target) =>
  evaluate<string>(
    target,
    `(() => {
       const found = [];
       const look = (root) => {
         for (const each of root.querySelectorAll('*')) {
           if (each.shadowRoot) look(each.shadowRoot);
           const own = [...each.childNodes].filter((node) => node.nodeType === 3).map((node) => node.data).join('') + (each.title ?? '');
           if (own.trim() && each.checkVisibility({ visibilityProperty: true }) && each.getBoundingClientRect().height) found.push(own);
         }
       };
       look(document.getElementById('edit'));
       return found.join(' ');
     })()`,
  );

/** 저장할 곳을 묻는 창에서 [저장]을 누른다. */
const acceptPlace = (title: string) =>
  until(title, async () =>
    execFileSync('pwsh', [
      '-NoProfile',
      '-Command',
      `Add-Type -Namespace N -Name W -MemberDefinition '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t); [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);'
       $h = [N.W]::FindWindow([NullString]::Value, '${title}')
       if ($h -ne [IntPtr]::Zero) { Start-Sleep 1; $null = [N.W]::PostMessage($h, 0x111, 1, 0); 'ok' }`,
    ]).toString().includes('ok') || undefined);

/** 엑셀 문서를 고쳐 원본에 저장하고, 새 엑셀 문서를 만드는지 본다. */
async function editSheet(home: Target): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'sheet-'));
  const own = '고칠 표.xlsx';
  const file = join(folder, own);
  cpSync('tests/fixtures/elements.xlsx', file);
  const state = (target: Target, wanted: string) => until(`${target.title} ${wanted}`, async () => (await evaluate<string>(target, 'document.body.dataset.state')) === wanted || undefined);
  const key = async (target: Target, name: string) => {
    const code = name === 'Enter' ? 13 : 40;
    await command(target, 'Input.dispatchKeyEvent', { type: 'keyDown', key: name, code: name, windowsVirtualKeyCode: code, ...(name === 'Enter' && { text: '\r' }) });
    await command(target, 'Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: code });
  };
  // 이름 상자에 적어 그 칸으로 간다.
  const go = async (target: Target, cell: string) => {
    await evaluate(target, `(() => { const box = [...document.querySelector('#edit .edit-paper > *').shadowRoot.querySelectorAll('input')].find((each) => each.checkVisibility({ visibilityProperty: true })); box.focus(); box.select(); })()`);
    await command(target, 'Input.insertText', { text: cell });
    await key(target, 'Enter');
    await until(`${cell} 칸`, async () => (await evaluate<string>(target, `document.querySelector('.edit-place').textContent`)).startsWith(cell) || undefined);
  };
  const write = async (target: Target, cell: string, text: string) => {
    await go(target, cell);
    await command(target, 'Input.insertText', { text });
    await key(target, 'Enter');
  };
  const save = async (target: Target) => {
    await until('저장 단추', async () => (await evaluate<boolean>(target, `!document.querySelector('.edit-top [title^="원본"]').disabled`)) || undefined);
    await press(target, '저장');
    await until('저장', async () => (await evaluate<string>(target, `document.querySelector('.edit-status').textContent`)).includes('저장했습니다') || undefined);
  };
  const partsOf = async (path: string) => {
    const zip = await JSZip.loadAsync(readFileSync(path));
    return { names: Object.keys(zip.files), sheet: await zip.file('xl/worksheets/sheet1.xml')!.async('string'), strings: (await zip.file('xl/sharedStrings.xml')?.async('string')) ?? '' };
  };
  run([file]);
  const target = await windowOf(own);
  await state(target, 'complete');
  await evaluate(target, `document.getElementById('edit-open').click()`);
  await state(target, 'editing');
  await write(target, 'C6', '220');
  await write(target, 'J20', '고친글자');
  await go(target, 'J20');
  await evaluate(target, `document.querySelector('.edit-bar [title^="굵게"]').click()`);
  await until('굵게', async () => (await evaluate<boolean>(target, `document.querySelector('.edit-bar [title^="굵게"]').ariaPressed === 'true'`)) || undefined);
  const shown = await shownOn(target);
  check(shown.includes('찾아 바꾸기') && !/Microsoft|Office|OneDrive|Copilot|검토|디자인/.test(shown), '엑셀을 고치는 화면에 N-Vkit 의 도구만 보임');
  await shoot(target, 'edit-sheet');
  await save(target);
  const [before, after] = [await partsOf('tests/fixtures/elements.xlsx'), await partsOf(file)];
  const charts = (names: string[]) => names.filter((name) => /charts\/chart\d+\.xml$|media\//.test(name)).length;
  check(`${after.sheet}${after.strings}`.includes('고친글자') && />220</.test(after.sheet) && charts(after.names) === charts(before.names), '엑셀을 고쳐 원본에 저장하고 차트와 그림이 남음', after.names);
  check(readdirSync(folder).length === 1, '엑셀을 저장하며 쓴 임시 파일이 남지 않음', readdirSync(folder));
  await press(target, '수정 끝내기');
  await sleep(1000);
  await closeTab(own);

  // 다른 시트에 동적 배열이 있어도, 연 뒤에 쉬었다가 처음 적은 수식을 셈한다.
  const spill = join(folder, '배열.xlsx');
  cpSync('tests/fixtures/spill.xlsx', spill);
  run([spill]);
  const arrays = await windowOf('배열.xlsx');
  await state(arrays, 'complete');
  await evaluate(arrays, `document.getElementById('edit-open').click()`);
  await state(arrays, 'editing');
  await sleep(2000);
  await write(arrays, 'A6', '=1+2');
  check((await evaluate<number | null>(arrays, `document.querySelector('#edit .edit-paper > *').workbook.sheets[0].rows.get(5)?.get(0)?.value ?? null`)) === 3, '동적 배열이 든 문서에서 처음 적은 수식을 셈함');
  await save(arrays);
  await press(arrays, '수정 끝내기');
  await sleep(1000);
  await closeTab('배열.xlsx');

  // 피벗은 부품이 고치지 못하므로 그대로 남아야 한다.
  const pivot = join(folder, '피벗.xlsx');
  cpSync('tests/fixtures/pivot.xlsx', pivot);
  run([pivot]);
  const turned = await windowOf('피벗.xlsx');
  await state(turned, 'complete');
  await evaluate(turned, `document.getElementById('edit-open').click()`);
  await state(turned, 'editing');
  await write(turned, 'B2', '15');
  await save(turned);
  const [had, has] = [await partsOf('tests/fixtures/pivot.xlsx'), await partsOf(pivot)];
  check(had.names.every((name) => has.names.includes(name)) && />15</.test(has.sheet) && has.sheet.includes('<mergeCell ') && has.sheet.includes('SUM(B2:B4)'), '엑셀을 고쳐도 피벗과 합친 칸, 수식이 남음', has.names);
  const [first, last] = await Promise.all(['tests/fixtures/pivot.xlsx', pivot].map(async (path) => pivotsOf(await JSZip.loadAsync(readFileSync(path)))));
  check(first['통합 문서의 캐시'].length === 1 && isDeepStrictEqual(first, last), '피벗의 정의와 캐시, 캐시의 값, 서로 가리키는 길이 그대로임', [first, last]);
  await press(turned, '수정 끝내기');
  await sleep(1000);
  await closeTab('피벗.xlsx');

  await press(home, '새 엑셀 문서');
  await acceptPlace('새 엑셀 문서를 저장할 곳');
  const made = await windowOf('새 문서.xlsx');
  await state(made, 'editing');
  await write(made, 'A1', '12');
  await write(made, 'A2', '30');
  await write(made, 'A3', '=SUM(A1:A2)');
  await save(made);
  await press(made, '수정 끝내기');
  await sleep(1000);
  const read = await windowOf('새 문서.xlsx');
  await state(read, 'complete');
  check((await evaluate<string>(read, `document.getElementById('pages').textContent`)).includes('42'), '새 엑셀 문서를 만들어 쓰고, 셈한 값까지 저장');
  await closeTab('새 문서.xlsx');
}

/** 단추를 감추려는 모양과 바깥으로 나가는 링크가 든 Word 문서를 열어도 화면이 그대로인지 본다. */
async function hostileWord(): Promise<void> {
  const own = '꾸민 문서.docx';
  const file = join(mkdtempSync(join(tmpdir(), 'hostile-')), own);
  const zip = await JSZip.loadAsync(readFileSync('tests/fixtures/elements.docx'));
  const edit = async (name: string, change: (xml: string) => string) => zip.file(name, change(await zip.file(name)!.async('string')));
  await edit('word/styles.xml', (xml) => xml.replace('</w:styles>', '<w:style w:type="paragraph" w:styleId="ZZ"><w:name w:val="ZZ"/><w:rPr><w:color w:val="red}header{display:none!important}.docx{position:fixed!important}.zz{color:red"/></w:rPr></w:style></w:styles>'));
  await edit('word/document.xml', (xml) => xml.replace('<w:body>', '<w:body><w:p><w:hyperlink r:id="zz1" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:r><w:t>바깥 링크</w:t></w:r></w:hyperlink></w:p>'));
  await edit('word/_rels/document.xml.rels', (xml) => xml.replace('</Relationships>', '<Relationship Id="zz1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/" TargetMode="External"/></Relationships>'));
  writeFileSync(file, await zip.generateAsync({ type: 'uint8array' }));
  run([file]);
  const target = await windowOf(own);
  await until(`${own} 열기`, async () => (await evaluate<string>(target, 'document.body.dataset.state')) === 'complete' || undefined);
  await until('바깥 링크', async () => (await evaluate<boolean>(target, `document.getElementById('pages').textContent.includes('바깥 링크')`)) || undefined);
  const seen = await evaluate<{ shown: boolean; links: number }>(target, `({ shown: document.getElementById('open').checkVisibility() && document.getElementById('open').getBoundingClientRect().height > 0, links: document.querySelectorAll('a[href^="http"]').length })`);
  check(seen.shown && !seen.links, '문서에 끼운 모양이 단추를 감추지 못하고, 링크로 창이 넘어가지 않음', seen);
  check(await evaluate<boolean>(target, `[...document.querySelectorAll('p[class*="docx-num"]')].filter((each) => getComputedStyle(each, '::before').content.includes('counter')).length > 0`), 'Word 문서의 자동 번호와 글머리표가 남음');
  // 다른 길로 넘어가려 해도 프로그램이 막는다.
  await evaluate(target, `void (location.href = 'https://example.com/')`);
  await sleep(1500);
  check((await evaluate<string>(target, 'location.host')) === 'tauri.localhost' && (await evaluate<string>(target, 'document.body.dataset.state')) === 'complete', '창이 바깥 주소로 넘어가지 않음');
  await closeTab(own);
}

/** 일부가 깨진 Word 문서. 그리는 데 쓰는 곳이면 알리고, 쓰지 않는 곳이면 보여 주되 저장할 수 없으니 고치기 전에 알린다. */
async function brokenWord(): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'broken-'));
  const open = async (own: string, wanted: string, change: (zip: JSZip) => void, broken?: string) => {
    const zip = await JSZip.loadAsync(readFileSync('tests/fixtures/elements.docx'));
    change(zip);
    const data = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    // 압축된 내용의 앞을 못 쓰게 만든다.
    if (broken) data.fill(0xff, data.indexOf(broken) + broken.length, data.indexOf(broken) + broken.length + 8);
    writeFileSync(join(folder, own), data);
    run([join(folder, own)]);
    const target = await windowOf(own);
    await until(`${own} ${wanted}`, async () => (await evaluate<string>(target, 'document.body.dataset.state')) === wanted || undefined);
    return target;
  };
  const unused = 'customXml/item9.xml';

  // 부품의 이름은 문서가 정할 수 있어 이름으로 가리지 않는다. 그리는 데 쓰는 것이면 무엇이 깨져도 알려야 한다.
  for (const [own, name] of [
    ['본문이 깨진 문서.docx', 'word/document.xml'],
    ['연결이 깨진 문서.docx', 'word/_rels/document.xml.rels'],
    ['모양이 깨진 문서.docx', 'word/styles.xml'],
    ['번호가 깨진 문서.docx', 'word/numbering.xml'],
    ['머리말이 깨진 문서.docx', 'word/header1.xml'],
  ]) {
    const failed = await open(own, 'failed', () => {}, name);
    check((await evaluate<string>(failed, 'document.body.innerText')).includes('손상'), 'Word 문서에서 그리는 데 쓰는 것이 깨지면 알림', name);
    await closeTab(`열지 못함: ${own}`);
  }

  const part = await open('안 쓰는 곳이 깨진 문서.docx', 'complete', (zip) => void zip.file(unused, `<a>${'가나다'.repeat(50)}</a>`), unused);
  await evaluate(part, `document.getElementById('edit-open').click()`);
  const why = await until('고칠 수 없는 까닭', async () => (await evaluate<string>(part, `document.querySelector('dialog.ask[open]')?.textContent ?? ''`)) || undefined);
  check(why.includes('일부가 손상된 문서'), '쓰지 않는 곳이 깨진 Word 문서는 보여 주고, 고치기 전에 알림', why);
  await press(part, '확인');
  await closeTab('안 쓰는 곳이 깨진 문서.docx');

  const rels = 'word/_rels/document.xml.rels';
  const link = await JSZip.loadAsync(readFileSync('tests/fixtures/elements.docx')).then((zip) => zip.file(rels)!.async('string'));
  const own = '그림이 없는 문서.docx';
  const gone = await open(own, 'complete', (zip) => {
    zip.file(rels, link.replace('</Relationships>', '<Relationship Id="zz9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/gone.png"/></Relationships>'));
    // 엑셀의 파워 쿼리처럼 UTF-16 으로 적은 것도 멀쩡한 것이다.
    zip.file(unused, Buffer.from('\ufeff<a>가나</a>', 'utf16le'));
  });
  await evaluate(gone, `document.getElementById('edit-open').click()`);
  await until(`${own} 고치기`, async () => (await evaluate<string>(gone, 'document.body.dataset.state')) === 'editing' || undefined);
  await command(gone, 'Input.insertText', { text: '고친글자' });
  await until('저장 단추', async () => (await evaluate<boolean>(gone, `!document.querySelector('.edit-top [title^="원본"]').disabled`)) || undefined);
  await press(gone, '저장');
  await until('저장', async () => (await evaluate<string>(gone, `document.querySelector('.edit-status').textContent`)).includes('저장했습니다') || undefined);
  const saved = await JSZip.loadAsync(readFileSync(join(folder, own)));
  check((await saved.file('word/document.xml')!.async('string')).includes('고친글자'), '처음부터 그림이 빠져 있고 UTF-16 이 든 Word 문서도 고쳐 저장');
  await closeTab(own);
}

/** 여러 문단과 떨어진 곳의 수정내역을 오가며 고치고, 저장한 파일에서 그 자리를 본다. */
async function reviewWord(): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'review-'));
  const own = '수정내역이 든 문서.docx';
  const file = join(folder, own);
  const by = (id: number, author: string) => `w:id="${id}" w:author="${author}" w:date="2026-12-01T10:00:00Z"`;
  const words = (text: string, look = '') => `<w:r>${look && `<w:rPr>${look}</w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r>`;
  const line = (inside: string, mark = '') => `<w:p>${mark && `<w:pPr><w:rPr>${mark}</w:rPr></w:pPr>`}${inside}</w:p>`;
  const added = (id: number, text: string) => `<w:ins ${by(id, '김영희')}>${words(text)}</w:ins>`;
  const bold = (id: number) => `<w:b/><w:rPrChange ${by(id, '김영희')}><w:rPr/></w:rPrChange>`;
  const zip = await JSZip.loadAsync(readFileSync('tests/fixtures/elements.docx'));
  const main = 'word/document.xml';
  const xml = await zip.file(main)!.async('string');
  const end = xml.lastIndexOf('<w:sectPr');
  const body = [
    line(`${words('대금은 ')}<w:del ${by(901, '홍길동')}><w:r><w:delText>30일</w:delText></w:r></w:del><w:ins ${by(902, '홍길동')}>${words('60일')}</w:ins>${words(' 안에 낸다.')}`),
    line(added(904, '새 문단 하나'), `<w:ins ${by(903, '김영희')}/>`),
    line(added(906, '새 문단 둘'), `<w:ins ${by(905, '김영희')}/>`),
    line(`${words('굵은 앞', bold(907))}${words(' 그대로인 글 ')}${words('굵은 뒤', bold(908))}`),
  ];
  zip.file(main, xml.slice(0, end) + body.join('') + xml.slice(end));
  writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  const bodyOf = async () => (await JSZip.loadAsync(readFileSync(file))).file(main)!.async('string');

  run([file]);
  const target = await windowOf(own);
  const state = (wanted: string) => until(`${own} ${wanted}`, async () => (await evaluate<string>(target, 'document.body.dataset.state')) === wanted || undefined);
  await state('complete');
  await evaluate(target, `document.getElementById('edit-open').click()`);
  await state('editing');
  const cards = () => evaluate<string[]>(target, `[...document.querySelectorAll('.change-card .change-what')].map((each) => [each.querySelector('b').textContent, ...[...each.querySelectorAll('del, ins, span:not(.change-who)')].map((part) => part.textContent)].join(':'))`);
  const wait = async (what: string, wanted: string[]) => {
    const same = await until(what, async () => isDeepStrictEqual(await cards(), wanted) || undefined, 20_000).catch(() => false);
    check(same, what, await cards());
  };
  const tap = (title: string) => evaluate(target, `document.querySelector('.edit-changes button[title^="${title}"], .edit-bar button[title^="${title}"]').click()`);
  const chosen = async () => (await evaluate<string>(target, `getSelection().toString()`)).replace(/\s+/g, ' ').trim();
  const press1 = async (key: string, code: number) => {
    for (const type of ['keyDown', 'keyUp']) await command(target, 'Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code });
  };
  const save = async () => {
    await until('저장 단추', async () => (await evaluate<boolean>(target, `!document.querySelector('.edit-top [title^="원본"]').disabled`)) || undefined);
    await press(target, '저장');
    await until('저장', async () => (await evaluate<string>(target, `document.querySelector('.edit-status').textContent`)).includes('저장했습니다') || undefined);
  };
  const first = ['바꿈:30일:60일', '넣음:새 문단 하나 새 문단 둘', '글자 모양:굵은 앞', '글자 모양:굵은 뒤'];
  await wait('여러 문단은 한 줄로, 떨어진 것은 사이의 글 없이 따로 보임', first);
  // 처음에는 커서가 문서 맨 앞에 있다.
  const went: string[] = [];
  for (const way of ['뒤에', '뒤에', '뒤에', '뒤에', '뒤에', '앞에', '앞에']) {
    await tap(`${way} 있는`);
    await sleep(200);
    went.push(await chosen());
  }
  const all = ['30일60일', '새 문단 하나 새 문단 둘', '굵은 앞', '굵은 뒤'];
  check(isDeepStrictEqual(went, [...all, all[0], all[3], all[2]]), '[다음]과 [이전]으로 수정내역을 잇달아 오감', went);

  // 남이 넣은 글을 지운 것도 파일에 남아야 한다. 부품은 이것을 빠뜨린다.
  await tap('켜면 지금부터');
  await tap('앞에 있는');
  await press1('Delete', 46);
  await wait('남이 넣은 글을 지운 것이 목록에 보임', [first[0], '지움:새 문단 하나 새 문단 둘', '문단 나눔:(문단 사이의 줄 바꿈)', first[2], first[3]]);
  // 커서가 지운 글의 끝에 있어, 첫 번째는 그 글로 간다.
  for (let i = 0; i < 2; i++) {
    await tap('앞에 있는');
    await sleep(200);
  }
  await command(target, 'Input.insertText', { text: '90일' });
  await wait('바꿔 쓴 것이 목록에 보임', ['지움:30일', '바꿈:60일:90일', '지움:새 문단 하나 새 문단 둘', '문단 나눔:(문단 사이의 줄 바꿈)', first[2], first[3]]);
  await save();
  const saved = await bodyOf();
  const mine = '<w:del [^>]*w:author="N-Vkit 사용자"[^>]*>';
  const struck = (author: string, text: string) => `<w:ins [^>]*w:author="${author}"[^>]*>${mine}<w:r>(?:<w:rPr>.{0,200}?</w:rPr>)?<w:delText[^>]*>${text}</w:delText></w:r></w:del></w:ins>`;
  check(new RegExp(struck('김영희', '새 문단 하나')).test(saved) && new RegExp(struck('김영희', '새 문단 둘')).test(saved), '남이 넣은 글을 지운 것을 "넣은 글을 지움"으로 저장', saved.match(/<w:p>(?:(?!<w:p>).)*새 문단 하나.*?<\/w:p>/s)?.[0]);
  check(new RegExp(`30일</w:delText></w:r></w:del>${struck('홍길동', '60일')}<w:ins [^>]*w:author="N-Vkit 사용자"[^>]*><w:r>(?:<w:rPr>.{0,200}?</w:rPr>)?<w:t[^>]*>90일</w:t></w:r></w:ins>`).test(saved), '고른 자리에 바꿔 쓴 글이 저장한 파일에서도 그 자리에 있음', saved.match(/30일.{0,900}/s)?.[0]);
  await evaluate(target, `(() => { const who = document.querySelector('.edit-changes select[title^="이 사람"]'); who.value = 'N-Vkit 사용자'; who.dispatchEvent(new Event('change')); })()`);
  await tap('목록에 있는 수정을 모두 버');
  await evaluate(target, `(() => { const who = document.querySelector('.edit-changes select[title^="이 사람"]'); who.value = ''; who.dispatchEvent(new Event('change')); })()`);
  await wait('내가 고친 것만 버리면 남의 수정내역으로 돌아감', first);
  // Backspace 는 눌러 가며 앞으로 지우고, 되돌리기는 하나씩 된다.
  await evaluate(target, `document.querySelector('.change-card .change-what').click()`);
  for (let i = 0; i < 4; i++) await press1('ArrowRight', 39); // 고른 "60일"의 뒤에서 " 안에" 의 뒤로
  await command(target, 'Input.insertText', { text: '가나' });
  for (let i = 0; i < 4; i++) await press1('Backspace', 8);
  await wait('기록하며 Backspace 를 잇달아 누르면 그만큼 지워짐', [first[0], '지움:안에', ...first.slice(1)]);
  // 한글은 조합하는 동안 글자가 바뀐다. 친 글만 기록되고, 남이 넣은 글 안에서 쳐도 그 표시가 남아야 한다.
  const compose = async (...syllables: string[][]) => {
    for (const steps of syllables) {
      for (const text of steps) await command(target, 'Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
      await command(target, 'Input.insertText', { text: steps.at(-1) });
    }
  };
  await compose(['ㅎ', '하', '한'], ['ㄱ', '그', '글']);
  await wait('기록하며 한글을 치면 친 글만 기록됨', [first[0], '바꿈:안에:한글', ...first.slice(1)]);
  await evaluate(target, `document.querySelector('.change-card:nth-child(3) .change-what').click()`);
  await press1('ArrowLeft', 37);
  await press1('ArrowRight', 39);
  await compose(['ㅅ', '새']);
  await wait('남이 넣은 글 안에서 한글을 쳐도 앞뒤는 그 사람의 것으로 남음', [first[0], '바꿈:안에:한글', '넣음:새', '넣음:새', '넣음: 문단 하나 새 문단 둘'.replace(': ', ':'), ...first.slice(2)]);
  // "있"은 조합하는 중에 Shift 를 누른다. 조합이 끝나자마자 이어 친 빈칸과 Enter 도 친 만큼만 기록된다.
  await command(target, 'Input.imeSetComposition', { text: '이', selectionStart: 1, selectionEnd: 1 });
  await press1('Shift', 16);
  await compose(['있'], ['ㄷ', '다']);
  await compose(['ㄷ', '도']);
  await command(target, 'Input.insertText', { text: ' ' });
  await compose(['ㅁ', '모', '목']);
  await press1('Enter', 13);
  await compose(['ㄱ', '가']);
  await wait('조합 중에 Shift 를 누르고, 한글을 치고 바로 빈칸이나 Enter 를 눌러도 친 글만 기록됨', [first[0], '바꿈:안에:한글', '넣음:새', '넣음:새있다도 목 가', '넣음:문단 하나 새 문단 둘', ...first.slice(2)]);
  await save();
  await closeTab(own);
}

/** 발표 자료를 고쳐 원본에 저장하고, 새 발표 자료를 만드는지 본다. */
async function editSlide(home: Target): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'slide-'));
  const own = '고칠 발표.pptx';
  const file = join(folder, own);
  // 구역이 둘인 문서로 만든다.
  const deck = await JSZip.loadAsync(readFileSync('tests/fixtures/elements.pptx'));
  const main = 'ppt/presentation.xml';
  const part = (name: string, id: number) => `<p14:section name="${name}" id="{0000000${id % 10}-1111-2222-3333-444444444444}"><p14:sldIdLst><p14:sldId id="${id}"/></p14:sldIdLst></p14:section>`;
  deck.file(main, (await deck.file(main)!.async('string')).replace('</p:presentation>', `<p:extLst><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}"><p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main">${part('앞', 256)}${part('뒤', 257)}</p14:sectionLst></p:ext></p:extLst></p:presentation>`));
  // 부품이 고치지 못하는 화면 전환과 애니메이션을 넣어 둔다.
  await addMoves(deck);
  const moves = await movesOf(deck);
  writeFileSync(file, await deck.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
  const state = (target: Target, wanted: string) => until(`${target.title} ${wanted}`, async () => (await evaluate<string>(target, 'document.body.dataset.state')) === wanted || undefined);
  /** 슬라이드에서 몇째 것을 두 번 눌러 그 끝에 쓴다. 비어 있는 자리는 한 번만 눌러도 된다. */
  const write = async (target: Target, order: number, text: string, clicks = [1, 2]) => {
    const at = await until(`${order + 1}째 칸`, () =>
      evaluate<{ x: number; y: number } | undefined>(
        target,
        `(() => { const boxes = [...document.querySelector('.edit-paper').shadowRoot.querySelectorAll('[data-element-id]')].map((each) => each.getBoundingClientRect()).filter(({ x, width }) => x > 200 && width > 50);
          const box = boxes[${order}]; return box && { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`,
      ),
    );
    for (const clickCount of clicks) for (const type of ['mousePressed', 'mouseReleased']) await command(target, 'Input.dispatchMouseEvent', { type, ...at, button: 'left', buttons: 1, clickCount });
    await until('글 쓰는 칸', async () => (await evaluate<boolean>(target, `!!document.querySelector('.edit-paper').shadowRoot.activeElement?.isContentEditable`)) || undefined);
    for (const type of ['keyDown', 'keyUp']) await command(target, 'Input.dispatchKeyEvent', { type, key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
    await command(target, 'Input.insertText', { text });
  };
  const tool = (target: Target, title: string) => evaluate(target, `document.querySelector('.edit-bar button[title^="${title}"]').click()`);
  const save = async (target: Target) => {
    await until('저장 단추', async () => (await evaluate<boolean>(target, `!document.querySelector('.edit-top [title^="원본"]').disabled`)) || undefined);
    await press(target, '저장');
    await until('저장', async () => (await evaluate<string>(target, `document.querySelector('.edit-status').textContent`)).includes('저장했습니다') || undefined);
  };
  const partsOf = async (path: string) => {
    const zip = await JSZip.loadAsync(readFileSync(path));
    const slides = Object.keys(zip.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
    return { names: Object.keys(zip.files).filter((name) => /charts\/chart|media\/|notesSlide\d/.test(name)), slides: await Promise.all(slides.map((name) => zip.file(name)!.async('string'))) };
  };
  run([file]);
  const target = await windowOf(own);
  await state(target, 'complete');
  await evaluate(target, `document.getElementById('edit-open').click()`);
  await state(target, 'editing');
  await write(target, 0, ' 고친글자');
  await tool(target, '굵게');
  await until('굵게', async () => (await evaluate<boolean>(target, `document.querySelector('.edit-bar [title^="굵게"]').ariaPressed === 'true'`)) || undefined);
  await evaluate(target, `(() => { const font = document.getElementById('font-name'); font.focus(); font.value = '나눔고딕'; font.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true })); })()`);
  await evaluate(target, `document.querySelector('.edit-shapes button[title="별"]').click()`);
  // 화살표를 골라 슬라이드에서 끌어 긋고, 끝을 옮긴다. 선에는 상자가 아니라 양 끝의 점만 있어야 한다.
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const mouse = (type: string, at: object, buttons: number) => command(target, 'Input.dispatchMouseEvent', { type, ...at, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons, clickCount: 1 });
    await mouse('mouseMoved', from, 0);
    await mouse('mousePressed', from, 1);
    for (const part of [0.3, 0.6, 1]) await mouse('mouseMoved', { x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part }, 1);
    await mouse('mouseReleased', to, 0);
  };
  const spots = await evaluate<{ x: number; y: number }[]>(target, `(() => { const { x, y, width, height } = document.querySelector('.edit-paper').shadowRoot.querySelector('.pptxv-stage-wrap').getBoundingClientRect(); return [[.1, .06], [.5, .06], [.7, .12]].map(([a, b]) => ({ x: x + width * a, y: y + height * b })); })()`);
  /** 고른 선의 두 끝, 보이는 상자 */
  const held = () => evaluate<{ ends: { x: number; y: number }[]; box: boolean }>(target, `(() => { const root = document.querySelector('.edit-paper').shadowRoot; const box = root.querySelector('.pptxv-sel-box'); return { ends: [...root.querySelectorAll('.nv-end')].map((each) => { const { x, y, width, height } = each.getBoundingClientRect(); return { x: x + width / 2, y: y + height / 2 }; }), box: !box.hidden && getComputedStyle(box).visibility === 'visible' }; })()`);
  // 앞에서 별을 넣어 부품의 상자가 떠 있다. 도구 줄을 실제로 눌러야 그리기로 들어간다.
  const center = (selector: string) => evaluate<{ x: number; y: number }>(target, `(() => { const { x, y, width, height } = document.querySelector('${selector}').getBoundingClientRect(); return { x: x + width / 2, y: y + height / 2 }; })()`);
  for (const selector of ['.edit-bar button[title="도형 넣기"]', '.edit-shapes button[title="화살표"]']) {
    const at = await center(selector);
    for (const type of ['mousePressed', 'mouseReleased']) await command(target, 'Input.dispatchMouseEvent', { type, ...at, button: 'left', buttons: 1, clickCount: 1 });
    await sleep(300);
  }
  await drag(spots[0], spots[1]);
  const drawn = await until('그은 선의 두 끝', async () => ((found) => (found.ends.length === 2 ? found : undefined))(await held()));
  check(!drawn.box, '선을 고르면 상자 없이 양 끝의 점만 보임', drawn);
  await drag(drawn.ends[1], spots[2]);
  const pulled = await until('옮긴 끝', async () => ((found) => (found.ends.length === 2 && Math.hypot(found.ends[1].x - spots[2].x, found.ends[1].y - spots[2].y) < 20 ? found : undefined))(await held()));
  check(Math.hypot(pulled.ends[0].x - drawn.ends[0].x, pulled.ends[0].y - drawn.ends[0].y) < 3, '선의 한쪽 끝을 끌면 다른 끝은 그대로임', [drawn, pulled]);
  // Windows 의 "애니메이션 효과"를 끄면 부품이 모양을 천천히 바꾸어 상자가 한순간 보였다. 고르는 동안 화면이 바뀔 때마다, 그리고 그릴 때마다 본다.
  const clickAt = async (at: { x: number; y: number }) => {
    for (const type of ['mousePressed', 'mouseReleased']) await command(target, 'Input.dispatchMouseEvent', { type, ...at, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
  };
  const star = await evaluate<{ x: number; y: number }>(target, `(() => { const { x, y, width, height } = document.querySelector('.edit-paper').shadowRoot.querySelector('.pptxv-stage-wrap').getBoundingClientRect(); return { x: x + width / 2, y: y + height / 2 }; })()`);
  for (const motion of ['reduce', 'no-preference']) {
    await command(target, 'Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: motion }] });
    // 상자가 보이는 별을 골랐다가 선을 고른다. 아무것도 고르지 않았던 때에는 드러나지 않는다.
    await clickAt(star);
    await until('고른 별', async () => ((now) => (now.box && !now.ends.length) || undefined)(await held()));
    await evaluate(target, `(() => { const root = document.querySelector('.edit-paper').shadowRoot; const seen = (window.seen = { lines: 0, boxes: 0 }); const look = () => { const box = root.querySelector('.pptxv-sel-box'); if (root.querySelector('.nv-end')) { seen.lines++; if (box && !box.hidden && getComputedStyle(box).visibility === 'visible') seen.boxes++; } }; seen.watch = new MutationObserver(look); seen.watch.observe(root, { subtree: true, childList: true, attributes: true }); const each = () => { if (window.seen !== seen) return; look(); requestAnimationFrame(each); }; each(); })()`);
    const middle = { x: (pulled.ends[0].x + pulled.ends[1].x) / 2, y: (pulled.ends[0].y + pulled.ends[1].y) / 2 };
    await clickAt(middle);
    await until('다시 고른 선', async () => (await held()).ends.length === 2 || undefined);
    await sleep(500);
    const seen = await evaluate<{ lines: number; boxes: number }>(target, `(() => { const { seen } = window; delete window.seen; seen.watch.disconnect(); return { lines: seen.lines, boxes: seen.boxes }; })()`);
    check(seen.lines > 0 && !seen.boxes, '선을 고르는 동안 상자가 한순간도 보이지 않음', motion, seen);
  }
  const shown = await shownOn(target);
  check(shown.includes('찾아 바꾸기') && !/Microsoft|Office|OneDrive|Copilot|검토|디자인/.test(shown), '발표 자료를 고치는 화면에 N-Vkit 의 도구만 보임');
  await shoot(target, 'edit-slide');
  await save(target);
  const [before, after] = [await partsOf('tests/fixtures/elements.pptx'), await partsOf(file)];
  const written = after.slides.find((xml) => xml.includes('고친글자')) ?? '';
  check(/ b="1"/.test(written) && written.includes('prst="star5"') && /<a:ea typeface="나눔고딕"/.test(written), '발표 자료의 글과 모양을 고치고 도형을 넣어 원본에 저장');
  check(/<p:cxnSp>.*?prst="straightConnector1".*?<a:tailEnd type="triangle"/s.test(written), '그은 화살표를 이어지는 선으로 저장', written.match(/<p:cxnSp>.*?<\/p:cxnSp>/s)?.[0]);
  check(after.slides.length === before.slides.length && after.names.length === before.names.length, '고치지 않은 슬라이드와 차트, 노트가 남음', after.names);
  const kept = await movesOf(await JSZip.loadAsync(readFileSync(file)));
  check(Object.values(moves).every((lines) => lines.length > 80) && isDeepStrictEqual(kept, moves), '화면 전환의 효과와 시간, 애니메이션의 순서와 대상 도형이 그대로임', [moves, kept]);
  check(readdirSync(folder).length === 1, '발표 자료를 저장하며 쓴 임시 파일이 남지 않음', readdirSync(folder));
  // 크기를 바꾸었다가 되돌리고, 슬라이드를 하나 더 넣는다.
  const inside = `document.querySelector('.edit-paper').shadowRoot`;
  const click = (selector: string, text: string) => until(text, () => evaluate<boolean | undefined>(target, `(() => { const found = [...${inside}.querySelectorAll('${selector}')].find((each) => each.textContent.trim() === '${text}'); found?.click(); return found && true; })()`));
  await tool(target, '속성 창');
  await click('.pptxv-inspector button', '세로');
  await click('.pptxv-slide-size-rescale:not([hidden]) button', '모두 들어가게');
  await save(target);
  const mainOf = async () => (await JSZip.loadAsync(readFileSync(file))).file(main)!.async('string');
  const upright = await mainOf();
  await press(target, '되돌리기');
  await evaluate(target, `[...document.querySelectorAll('.edit-bar [popover] button')].find((each) => each.textContent === '똑같이 하나 더').click()`);
  await save(target);
  const again = await mainOf();
  // 글을 쓴 다음 너비만 고치고 한 번 되돌리면 너비만 돌아온다.
  await write(target, 0, ' 뒤에쓴글자');
  await evaluate(target, `(() => { ${inside}.activeElement.blur(); const [wide] = [...${inside}.querySelectorAll('.pptxv-inspector input[type=number]')].filter((each) => each.value === '960'); wide.value = '1000'; for (const kind of ['input', 'change']) wide.dispatchEvent(new Event(kind, { bubbles: true })); })()`);
  await save(target);
  const wider = await mainOf();
  await press(target, '되돌리기');
  await save(target);
  check(/<p:sldSz cx="9525000"/.test(wider) && /<p:sldSz cx="9144000"/.test(await mainOf()) && (await partsOf(file)).slides.some((xml) => xml.includes('뒤에쓴글자')), '너비만 고친 것을 되돌려도 앞서 쓴 글은 남음', wider.match(/<p:sldSz[^>]*>/)?.[0]);
  check(/<p:sldSz cx="6858000" cy="9144000"/.test(upright) && /<p:sldSz cx="9144000" cy="6858000"/.test(again), '슬라이드 크기를 바꾸고 되돌림', again.match(/<p:sldSz[^>]*>/)?.[0]);
  const groups = [...again.matchAll(/<p14:section .*?<\/p14:section>/gs)].map(([group]) => group.match(/<p14:sldId /g)?.length);
  check(groups.join() === '2,1', '새 슬라이드가 앞 슬라이드의 구역에 듦', groups);
  const place = await evaluate<string>(target, `document.querySelector('.edit-place').textContent`);
  await press(target, '수정 끝내기');
  await sleep(1000);
  const back = await windowOf(own);
  await state(back, 'complete');
  const page = await until('고치던 페이지', async () => (await evaluate<string>(back, `document.getElementById('page').value`)) || undefined);
  check(Number(page) === parseInt(place), '고치기를 끝내면 고치던 페이지로 돌아옴', { place, page });
  await closeTab(own);

  await press(home, '새 PPT 문서');
  await acceptPlace('새 PPT 문서를 저장할 곳');
  const made = await windowOf('새 문서.pptx');
  await state(made, 'editing');
  await write(made, 0, '새로 쓴 제목', [1]);
  // 쓰던 채로 다른 빈 자리를 한 번 눌러 이어 쓴다.
  await write(made, 1, '이어 쓴 부제목', [1]);
  await save(made);
  await press(made, '수정 끝내기');
  await sleep(1000);
  const read = await windowOf('새 문서.pptx');
  await state(read, 'complete');
  check((await evaluate<string>(read, `document.getElementById('pages').textContent`)).includes('새로 쓴 제목') && (await evaluate<string>(read, `document.getElementById('pages').textContent`)).includes('이어 쓴 부제목'), '새 발표 자료를 만들어 쓰고 저장');
  await closeTab('새 문서.pptx');
}

/** 글자가 없는 그림 PDF 에도 펜으로 그은 대로 칠해지고, 닫았다 열어도 남고, PDF 로 저장되는지 본다. */
async function lightScan(): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'light-scan-'));
  const own = '그림 문서.pdf';
  const file = join(folder, own);
  cpSync('tests/fixtures/scan.pdf', file);
  const original = readFileSync(file);
  const open = async () => {
    run([file]);
    const target = await windowOf(own);
    await until(`${own} 열기`, async () => (await evaluate<string>(target, 'document.body.dataset.state')) === 'complete' || undefined);
    return target;
  };
  let target = await open();
  const inked = () =>
    evaluate<[number, number, number][]>(
      target,
      `(() => { const page = document.querySelector('#pages > .page').getBoundingClientRect();
         return [...document.querySelectorAll('.mark')].filter((each) => each.style.background.includes('166, 220, 255')).map((each) => { const box = each.getBoundingClientRect(); return [(box.x - page.x) / page.width, (box.y + box.height / 2 - page.y) / page.height, box.width / page.width]; }); })()`,
    );
  await evaluate(target, `document.getElementById('pen').click(); document.querySelector('#pen-bar [title="형광펜 파랑"]').click()`);
  for (const y of [0.2, 0.3]) {
    await evaluate(
      target,
      `(async () => {
         const page = document.querySelector('#pages > .page');
         const box = page.getBoundingClientRect();
         const send = (kind, along, shake) => page.dispatchEvent(new PointerEvent(kind, { bubbles: true, button: 0, buttons: 1, pointerType: 'mouse', clientX: box.x + box.width * along, clientY: box.y + box.height * ${y} + shake }));
         send('pointerdown', 0.2, 0);
         for (let i = 1; i <= 6; i++) { await new Promise((done) => setTimeout(done, 30)); send('pointermove', 0.2 + i / 10, i % 2 ? 12 : -12); }
         send('pointerup', 0.8, 12);
       })()`,
    );
    await sleep(500);
  }
  const straight = (marks: [number, number, number][]) => marks.every(([x, , w]) => Math.abs(x - 0.2) < 0.01 && Math.abs(w - 0.6) < 0.01);
  const drawn = await inked();
  await shoot(target, 'pen-scan');
  check(drawn.length === 2 && straight(drawn) && Math.abs(drawn[0][1] - 0.2) < 0.01, '그림 PDF 에 펜으로 그은 대로 곧게 칠함', drawn);
  await evaluate(target, `document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }))`);
  await until('칠한 것 되돌리기', async () => (await inked()).length === 1 || undefined);
  await sleep(1500);
  await closeTab(own);
  await until(`${own} 닫기`, async () => (await targets()).every(({ title }) => !title.startsWith(own)) || undefined);
  target = await open();
  const kept = await until('남은 표시', async () => ((await inked()).length === 1 && (await inked())) || undefined);
  check(straight(kept), '닫았다 열어도 그림 PDF 의 형광펜이 남음', kept);
  await evaluate(target, `document.getElementById('side').hidden && document.getElementById('side-toggle').click(); [...document.querySelectorAll('.side-tabs button')].find((each) => each.textContent === '표시').click()`);
  await until('저장 단추', async () => (await evaluate<boolean>(target, `!!document.querySelector('.light-save button')`)) || undefined);
  await press(target, '표시를 넣어 PDF로 저장');
  await until(`${own} 저장`, async () => (await evaluate<string>(target, `document.querySelector('#pdf-tools .tool-result').textContent`)).includes('저장했습니다') || undefined, 90_000);
  const made = readdirSync(folder).find((each) => each !== own)!;
  const doc = await getDocument({ data: new Uint8Array(readFileSync(join(folder, made))) }).promise;
  const notes = (await (await doc.getPage(1)).getAnnotations()).filter(({ subtype }) => subtype === 'Highlight');
  check(notes.length === 1 && readFileSync(file).equals(original), '그림 PDF 의 형광펜을 새 PDF 에 저장하고 원본은 그대로', notes.length);
  await doc.loadingTask.destroy();
}

/** 글을 끌어 고르고, 복사하고, 형광펜과 메모를 남기고, 닫았다 열어도 그대로인지 본 뒤 PDF 로 저장한다. */
async function lightPages(): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'light-'));
  const flat = [[0.05, 0.05, 0.6, 0.3], [0.05, 0.32, 0.6, 0.4]] as const;
  // 파일에 회전값이 든 PDF. 글이 위에서 아래로 흐른다.
  const upright = [[0.95, 0.05, 0.75, 0.6], [0.65, 0.05, 0.6, 0.6]] as const;
  const turned = await PDFDocument.load(readFileSync('tests/fixtures/elements.pdf'));
  for (const page of turned.getPages()) page.setRotation(degrees(90));
  for (const [name, data, [first, second]] of [
    ['elements.pdf', readFileSync('tests/fixtures/elements.pdf'), flat],
    ['turned.pdf', Buffer.from(await turned.save()), upright],
    ['elements.hwp', readFileSync('tests/fixtures/elements.hwp'), flat],
    ['elements.docx', readFileSync('tests/fixtures/elements.docx'), flat],
    ['elements.xlsx', readFileSync('tests/fixtures/elements.xlsx'), flat],
    // 권한만 막아 암호 없이 열리는 PDF
    ['owner.pdf', readFileSync('tests/fixtures/makers/owner.pdf'), [[0.05, 0.05, 0.9, 0.4], [0.05, 0.1, 0.3, 0.1]]],
  ] as const) {
    const own = `표시 ${name}`;
    const file = join(folder, own);
    const original = Buffer.from(data);
    writeFileSync(file, original);
    const open = async () => {
      run([file]);
      const target = await windowOf(own);
      await until(`${own} 열기`, async () => (await evaluate<string>(target, 'document.body.dataset.state')) === 'complete' || undefined);
      return target;
    };
    let target = await open();
    /** 첫 페이지에서 비율로 적은 자리를 끈다. */
    const pull = async ([x1, y1, x2, y2]: readonly [number, number, number, number]) => {
      await evaluate(
        target,
        `(async () => {
           const page = document.querySelector('#pages > .page');
           const box = page.getBoundingClientRect();
           const send = (kind, x, y) => page.dispatchEvent(new PointerEvent(kind, { bubbles: true, button: 0, buttons: 1, pointerType: 'mouse', clientX: box.x + box.width * x, clientY: box.y + box.height * y }));
           send('pointerdown', ${x1}, ${y1});
           for (let i = 1; i <= 4; i++) { await new Promise((done) => setTimeout(done, 40)); send('pointermove', ${x1} + (${x2} - ${x1}) * i / 4, ${y1} + (${y2} - ${y1}) * i / 4); }
           send('pointerup', ${x2}, ${y2});
         })()`,
      );
      await until('고른 글의 단추', async () => (await evaluate<boolean>(target, `!!document.querySelector('.pick-bar:not([hidden])')`)) || undefined);
    };
    await pull(first);
    if (await evaluate<boolean>(target, 'document.hasFocus()')) {
      await press(target, '복사');
      await until('끌어서 복사', async () => (await evaluate<string>(target, `document.querySelector('.pick-bar').textContent`)).includes('복사했습니다') || undefined);
      const copied = execFileSync('pwsh', ['-NoProfile', '-Command', '[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-Clipboard -Raw']).toString();
      check(copied.trim().length > 10, '끌어서 고른 글을 복사', name, copied.slice(0, 60));
      await pull(first);
    } else console.log('끌어서 복사: 앞에 있는 창이 아니라 건너뜀', name);
    await evaluate(target, `document.querySelector('.pick-bar [title="형광펜 초록"]').click()`);
    await sleep(500);
    // 펜을 들고, 칠한 줄을 따라 손을 떨며 그은 뒤 되돌린다.
    const inked = () => evaluate<number>(target, `[...document.querySelectorAll('.mark')].filter((each) => each.style.background.includes('166, 220, 255')).length`);
    await evaluate(target, `document.getElementById('pen').click(); document.querySelector('#pen-bar [title="형광펜 파랑"]').click()`);
    await evaluate(
      target,
      `(async () => {
         const box = document.querySelector('.mark').getBoundingClientRect();
         const page = document.querySelector('#pages > .page');
         const wide = box.width > box.height;
         const send = (kind, along, shake) => page.dispatchEvent(new PointerEvent(kind, { bubbles: true, button: 0, buttons: 1, pointerType: 'mouse', clientX: box.x + (wide ? box.width * along : box.width / 2 + shake), clientY: box.y + (wide ? box.height / 2 + shake : box.height * along) }));
         send('pointerdown', 0.1, 0);
         for (let i = 1; i <= 8; i++) { await new Promise((done) => setTimeout(done, 30)); send('pointermove', 0.1 + i / 10, i % 2 ? 12 : -12); }
         send('pointerup', 0.9, 12);
       })()`,
    );
    const drawn = await until('펜으로 칠하기', async () => (await inked()) || undefined);
    await shoot(target, `pen-${name.replace('.', '-')}`);
    await sleep(300);
    await evaluate(target, `document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }))`);
    await until('칠한 것 되돌리기', async () => (await inked()) === 0 || undefined);
    await evaluate(target, `document.getElementById('pen').click()`);
    check(drawn < 4, '펜으로 그은 줄만 칠하고 되돌림', name, drawn);
    await pull(second);
    await press(target, '메모');
    await until('메모 칸', async () => (await evaluate<boolean>(target, `!!document.querySelector('.pick-bar textarea')`)) || undefined);
    await evaluate(target, `const area = document.querySelector('.pick-bar textarea'); area.value = '다시 볼 곳'; area.dispatchEvent(new Event('input'))`);
    await sleep(1500);
    await shoot(target, `light-${name.replace('.', '-')}`);
    await closeTab(own);
    await until(`${own} 닫기`, async () => ((await targets()).every(({ title }) => !title.startsWith(own))) || undefined);
    if (name === 'owner.pdf') {
      const saved = join(process.env.LOCALAPPDATA!, 'kr.n-office.viewer', 'notes');
      const written = readdirSync(saved).map((each) => readFileSync(join(saved, each), 'utf8')).filter((text) => text.includes('다시 볼 곳'));
      check(written.length > 0 && !written.some((text) => /홍길동|900101|계약 당사자/.test(text)), '암호화된 문서의 글을 기록에 남기지 않음', written.length);
      // 편집을 막아 둔 문서로는 새 PDF 를 만들지 않는다.
      const before = readdirSync(folder);
      target = await open();
      await evaluate(target, `document.getElementById('side').hidden && document.getElementById('side-toggle').click(); [...document.querySelectorAll('.side-tabs button')].find((each) => each.textContent === '표시').click()`);
      await until('남은 표시', async () => (await evaluate<number>(target, `document.querySelectorAll('.light-item').length`)) === 2 || undefined);
      await press(target, '표시를 넣어 PDF로 저장');
      await until('제한된 PDF 안내', async () => (await evaluate<string>(target, `document.getElementById('pdf-tools').textContent`)).includes('편집이 제한된 PDF라 다루지 않음') || undefined);
      check(readdirSync(folder).join() === before.join() && readFileSync(file).equals(original), '편집을 막아 둔 PDF는 새 파일로 만들지 않음', name);
      continue;
    }
    target = await open();
    await evaluate(target, `document.getElementById('side').hidden && document.getElementById('side-toggle').click(); [...document.querySelectorAll('.side-tabs button')].find((each) => each.textContent === '표시').click()`);
    const kept = await until('남은 표시', async () => {
      const rows = await evaluate<string[]>(target, `[...document.querySelectorAll('.light-item')].map((each) => each.querySelector('.light-quote').textContent + '|' + (each.querySelector('.light-memo')?.textContent ?? ''))`);
      return rows.length === 2 ? rows : undefined;
    });
    check(kept.every((row) => row.split('|')[0].length > 1) && kept.filter((row) => row.endsWith('|다시 볼 곳')).length === 1, '닫았다 열어도 형광펜과 메모가 남음', name, kept);
    const before = readdirSync(folder);
    await press(target, '표시를 넣어 PDF로 저장');
    await until(`${own} 저장`, async () => (await evaluate<string>(target, `document.querySelector('#pdf-tools .tool-result').textContent`)).includes('저장했습니다') || undefined, 90_000);
    const made = readdirSync(folder).find((each) => !before.includes(each))!;
    const doc = await getDocument({ data: new Uint8Array(readFileSync(join(folder, made))) }).promise;
    const notes = (await (await doc.getPage(1)).getAnnotations()).filter(({ subtype }) => subtype === 'Highlight');
    check(notes.length > 1 && notes.some(({ contentsObj }) => contentsObj?.str === '다시 볼 곳'), '표시와 메모를 넣은 PDF', name, notes.length);
    // 돌린 페이지에서도 글을 따라 그어야 한다. PDF 안의 자리는 돌리기 전의 것이라 언제나 옆으로 길다.
    const long = notes.filter(({ rect: [left, bottom, right, top] }) => right - left > top - bottom);
    check(long.length * 2 > notes.length, '표시가 글이 흐르는 쪽으로 그어짐', name, `${long.length}/${notes.length}`);
    await doc.loadingTask.destroy();
    rmSync(join(folder, made));
    check(readFileSync(file).equals(original), '원본은 그대로', name);
  }
}

/** 한쇼 파일의 슬라이드를 뒤집고, 나누고, PDF 도구로 넘긴다. */
async function deckTools(): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'deck-'));
  const original = readFileSync('tests/fixtures/elements.pptx');
  const file = join(folder, '발표 시험.show');
  writeFileSync(file, original);
  run([file]);
  const target = await windowOf('발표 시험.show');
  await until('한쇼 문서 열기', async () => (await evaluate<string>(target, 'document.body.dataset.state')) === 'complete' || undefined);
  await openTool(target, '슬라이드 정리');
  await until('슬라이드 담기', async () => (await evaluate<number>(target, `document.querySelectorAll('#deck-tools .card').length`)) === 2 || undefined);
  await until('슬라이드의 작은 그림', async () => (await evaluate<number>(target, `document.querySelectorAll('#deck-tools .deck-slide').length`)) === 2 || undefined);
  const pick = (at: number) => evaluate(target, `document.querySelectorAll('#deck-tools .card')[${at}].click()`);
  const save = async (name: string) => {
    await until(`${name} 준비`, async () => (await evaluate<boolean>(target, `!document.querySelector('#deck-tools .tool-save').disabled`)) || undefined);
    await evaluate(target, `document.querySelector('#deck-tools .tool-save').click()`);
    const said = await until(`${name} 저장`, async () => /^.*저장(?:했|하지 않았)습니다.*$/.exec(await evaluate<string>(target, `document.querySelector('#deck-tools .tool-result').textContent`))?.[0]);
    check(existsSync(join(folder, name)), '한쇼 도구가 만든 파일', name, said);
  };
  await pick(1);
  await press(target, '앞으로');
  await save('발표 시험_정리.show');
  await shoot(target, 'deck-tools');
  const made = await JSZip.loadAsync(readFileSync(join(folder, '발표 시험_정리.show')));
  const order = [...(await made.file('ppt/presentation.xml')!.async('string')).matchAll(/<p:sldId id="(\d+)"/g)].map(([, id]) => id);
  check(order.length === 2 && Number(order[0]) > Number(order[1]), '슬라이드 순서가 바뀜', order);
  await evaluate(target, `document.querySelector('#deck-tools [data-tool=split]').click()`);
  await save('발표 시험_고른슬라이드.show');
  await press(target, 'PDF로 바꾸기');
  await until('발표 파일을 PDF 도구에 담기', async () => (await evaluate<boolean>(target, `document.body.dataset.part === 'pdf-tools' && !document.querySelector('#pdf-tools .tool-save').disabled`)) || undefined);
  await evaluate(target, `document.querySelector('#pdf-tools .tool-back').click()`);
  check((await evaluate<string>(target, 'document.body.dataset.part')) === 'deck-tools', '한쇼 도구로 돌아옴');
  check(readFileSync(file).equals(original), '한쇼 도구가 원본을 그대로 둠');
  // 만든 파일을 다시 연다.
  run([join(folder, '발표 시험_정리.show')]);
  const again = await windowOf('발표 시험_정리.show');
  await until('만든 한쇼 문서 열기', async () => (await evaluate<string>(again, 'document.body.dataset.state')) === 'complete' || undefined);
}

/** 페이지 위에 글을 얹고, 한 페이지를 가리고, 암호를 건다. */
async function onPages(target: Target, folder: string, before: string[]): Promise<void> {
  const made = async (tab: string, name: string, act: () => Promise<unknown>) => {
    await press(target, tab);
    await act();
    await evaluate(target, `document.querySelector('#pdf-tools .tool-result').textContent = ''; document.querySelector('#pdf-tools .tool-save').click()`);
    await until(`${name} 저장`, async () => (await evaluate<string>(target, `document.querySelector('#pdf-tools .tool-result').textContent`)).includes('저장했습니다') || undefined);
    return join(folder, name);
  };
  const drawn = () => until('크게 펼친 페이지', async () => (await evaluate<boolean>(target, `!!document.querySelector('.leaf canvas')`)) || undefined);
  const written = await made('표시', '페이지 시험_표시.pdf', async () => {
    await drawn();
    await drawArea(target, '.leaf-page');
    await until('형광펜', async () => (await evaluate<boolean>(target, `!!document.querySelector('.on-sheet')`)) || undefined);
    await press(target, '글');
    const { x, y } = await evaluate<{ x: number; y: number }>(target, `document.querySelector('.leaf-page').getBoundingClientRect().toJSON()`);
    for (const type of ['mousePressed', 'mouseReleased']) await command(target, 'Input.dispatchMouseEvent', { type, x: x + 60, y: y + 60, button: 'left', buttons: 1, clickCount: 1 });
    await until('글 상자', async () => (await evaluate<boolean>(target, `document.activeElement.className === 'mark-text'`)) || undefined);
    await command(target, 'Input.insertText', { text: '검토함 金' });
    await evaluate(target, `document.activeElement.blur()`);
    await shoot(target, 'pdf-write');
  });
  check((await textOf(written))[0].includes('검토함 金'), '페이지 위에 글을 얹음');
  const hidden = await made('가리기', '페이지 시험_가림.pdf', async () => {
    await drawn();
    await drawArea(target, '.leaf-page');
    await shoot(target, 'pdf-hide');
  });
  const left = await textOf(hidden);
  check(before[0].length > 0 && left[0] === '' && left.slice(1).join() === before.slice(1).join(), '가린 페이지의 글은 새 파일에 남지 않음');
  const locked = await made('암호', '페이지 시험_암호.pdf', () =>
    evaluate(target, `for (const input of document.querySelectorAll('.tool-options input[type=password]')) { input.value = '비밀 1234'; input.dispatchEvent(new Event('input')); }`),
  );
  const open = (password?: string) => getDocument({ data: new Uint8Array(readFileSync(locked)), password }).promise.then(({ numPages }) => numPages, () => 0);
  check((await open()) === 0 && (await open('비밀 1234')) === 5, '암호를 넣어야 열림');
}

/** 형식이 다른 파일을 묶어 한 PDF 로 만들고, 이어서 보고, 두 화면으로 발표한다. */
async function bundle(start: Target, folder: string): Promise<void> {
  const names = Object.keys(BUNDLE);
  const originals = names.map((name) => readFileSync(join(folder, name)));
  const text = (selector: string) => evaluate<string>(start, `document.querySelector('${selector}').textContent`);
  const saved = (what: string) => until(what, async () => (await text('#pdf-tools .tool-result')).includes('저장했습니다') || undefined);
  await shoot(start, 'home-lists');
  await evaluate(start, `document.querySelector('#bundles [aria-label="고치기"]').click()`);
  await until('묶음 열기', async () => (await evaluate<number>(start, `document.querySelectorAll('.bundle-card').length`)) === names.length || undefined);
  await shoot(start, 'bundle');

  await press(start, '한 PDF로 묶기');
  await until('PDF로 바꾸기', async () => (await text('#pdf-tools .tool-caption')) === '26페이지를 저장합니다.' || undefined);
  await evaluate(start, `document.querySelector('#pdf-tools .tool-save').click()`);
  await saved('묶은 PDF 저장');
  const merged = await textOf(join(folder, '한글_합치기.pdf'));
  check(merged.length === 26 && merged[25].includes('색조') && merged[5].includes('발표 자료 시험'), '한글, PPT, 사진, Word, PDF, 엑셀을 한 PDF로', merged.length);
  await press(start, '문서를 PDF로');
  await shoot(start, 'to-pdf');
  await evaluate(start, `document.querySelector('#pdf-tools .tool-result').textContent = ''; document.querySelector('#pdf-tools .tool-save').click()`);
  await saved('문서마다 PDF 저장');
  for (const [name, count] of Object.entries({ 한글: 5, 발표: 2, 워드: 6, 엑셀: 6 })) {
    const file = join(folder, `${name}.pdf`);
    const pages = await textOf(file);
    check(pages.length === count && pages.join('').includes('시험'), '문서를 PDF로', name, pages.length, `${statSync(file).size}바이트`);
    cpSync(file, join('smoke-out', `${name}.pdf`));
  }
  // 굵은 글자는 테두리를 덧그려 나타내므로, 그대로 두면 글이 두 번씩 들어간다.
  const [first] = await textOf(join(folder, '한글.pdf'));
  check(!/(.)\1(.)\2(.)\3/u.test(first.replace(/[\s.\-·]/g, '')), '굵은 글자가 겹쳐 들어가지 않음', first.slice(0, 80));

  await press(start, 'Word·PPT로');
  for (const [target, kind, part, names] of [['Word', 'docx', 'word/document.xml', ['한글', '발표']], ['PPT', 'pptx', 'ppt/slides/slide2.xml', ['한글']]] as const) {
    await press(start, target);
    await evaluate(start, `document.querySelector('#pdf-tools .tool-result').textContent = ''; document.querySelector('#pdf-tools .tool-save').click()`);
    await saved(`${target}로 저장`);
    await shoot(start, `to-${kind}`);
    for (const name of names) {
      const file = join(folder, `${name}.${kind}`);
      const zip = await JSZip.loadAsync(readFileSync(file));
      const inside = await zip.file(part)!.async('string');
      // 그림으로 만든 PPT 에는 글이 하나도 남지 않아야 한다.
      const whole = kind === 'pptx' ? zip.file(/slides\/slide\d+\.xml$/).length === 5 && zip.file(/media\/page\d+\.jpg$/).length === 5 && inside.includes('<p:pic>') && !inside.includes('시험') : inside.includes('시험') && (inside.includes('<w:tbl>') || name === '발표');
      check(whole, `${target}로 바꾸기`, name, `${statSync(file).size}바이트`);
      cpSync(file, join('smoke-out', `${name}.${kind}`));
    }
  }
  await press(start, 'Markdown');
  await evaluate(start, `document.querySelector('#pdf-tools .tool-result').textContent = ''; document.querySelector('#pdf-tools .tool-save').click()`);
  await saved('Markdown으로 저장');
  await shoot(start, 'to-md');
  for (const name of ['한글', '발표', '워드']) {
    const text = readFileSync(join(folder, `${name}.md`), 'utf8');
    check(text.includes('시험') && (name === '발표' || text.includes('| --- |')), 'Markdown으로 바꾸기', name, `${text.length}자`);
  }
  await evaluate(start, `document.querySelector('#pdf-tools .tool-back').click()`);

  // 발표.pptx 는 다른 창에 먼저 열어, 노트를 두 곳에서 고치지 못하는지 본다.
  run([join(folder, '발표.pptx')]);
  const other = await windowOf('발표.pptx ');
  await until('문서 열기', async () => (await evaluate<boolean>(other, `document.body.dataset.state === 'complete' && !document.querySelector('#notes textarea').disabled`)) || undefined);
  await press(start, '이어서 보기');
  // 묶음을 고치는 동안에는 홈의 제목도 묶음 이름이다.
  await until('홈으로 돌아감', async () => (await evaluate<string>(start, 'document.title')) === 'N-Vkit' || undefined);
  const view = await windowOf('회의 ');
  await until('이어서 보기', async () => (await evaluate<string>(view, 'document.body.dataset.state')) === 'complete' || undefined);
  const textIn = (selector: string) => evaluate<string>(view, `document.querySelector('${selector}').textContent`);
  check(await evaluate<boolean>(start, `!document.getElementById('start').hidden`), '묶음은 새 탭에 열리고 홈은 그대로임');
  check((await textIn('#page-count')) === '26', '묶음을 이어서 보기', await textIn('#status b'));
  const go = (page: number) => evaluate(view, `document.getElementById('page').value = '${page}'; document.getElementById('page').dispatchEvent(new Event('change'))`);
  await evaluate(view, `document.getElementById('notes').hidden && document.getElementById('notes-toggle').click()`);
  await go(6);
  await until('잠긴 노트', async () => (await evaluate<string>(view, `document.querySelector('#notes textarea').placeholder`)).includes('다른 탭') || undefined);
  await go(5);
  await until('노트 칸', async () => (await evaluate<boolean>(view, `!document.querySelector('#notes textarea').disabled`)) || undefined);
  check(true, '다른 창에 열린 문서의 노트만 잠금');
  await shoot(view, 'bundle-view');

  await pretendTwoScreens(view);
  await evaluate(view, `document.getElementById('show-start').click()`);
  await until('발표 시작 창', async () => (await evaluate<boolean>(view, `!!document.querySelector('.screen-map .chosen')`)) || undefined);
  await press(view, '지금 페이지부터 (5페이지)');
  const audience = await windowOf('N-Vkit 청중 화면');
  const shown = () => evaluate<string>(audience, `[...document.querySelectorAll('.sheet')].filter((s) => s.style.visibility === 'visible').map((s) => s.textContent || 'canvas').join()`);
  await until('청중 화면의 한글', async () => (await shown()) === 'canvas' || undefined);
  check((await textIn('.presenter h3')).includes('발표.pptx 2페이지'), '다음 문서를 시작 페이지부터 미리 보여 줌', await textIn('.presenter h3'));
  await shoot(view, 'bundle-presenter');
  await evaluate(audience, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', code: 'PageDown' }))`);
  await until('청중 화면의 다음 문서', async () => (await shown()).includes('표와 차트') || undefined);
  check(true, '발표가 다음 문서로 이어짐');
  await press(view, '발표 끝내기');
  await until('청중 화면 닫힘', async () => ((await targets()).some((t) => t.title.includes('청중')) ? undefined : true));
  check(names.every((name, i) => readFileSync(join(folder, name)).equals(originals[i])), '묶음의 원본은 그대로임');

  await evaluate(view, `document.getElementById('bundle-edit').click()`);
  await until('묶음 고치기', async () => (await evaluate<boolean>(view, `!document.getElementById('bundle').hidden && document.querySelectorAll('.bundle-card').length === ${names.length}`)) || undefined);
  // 고친 뒤에는 창을 닫으려 해도 먼저 묻는다.
  await evaluate(view, `const page = document.querySelector('.bundle-start input'); page.value = '2'; page.dispatchEvent(new Event('change'))`);
  await sleep(300);
  await closeTab('회의');
  await until('저장할지 물음', async () => (await evaluate<boolean>(view, `!!document.querySelector('.ask')`)) || undefined);
  await press(view, '취소');
  await evaluate(view, `document.querySelector('#bundle .tool-back').click()`);
  await press(view, '저장 안 함');
  await until('묶음 탭 닫힘', async () => ((await targets()).some(({ title }) => title.startsWith('회의')) ? undefined : true));
  // 목록에서 바로 연다. 두 번 눌러도, 이미 열려 있어도 창은 하나다.
  for (const clicks of [2, 1]) {
    await evaluate(start, `for (let i = 0; i < ${clicks}; i++) document.querySelector('#bundles .recent-open').click()`);
    await windowOf('회의 ');
    await sleep(2000);
  }
  check((await targets()).filter(({ title }) => title.startsWith('회의')).length === 1, '묶음 목록에서 다시 열고, 탭은 하나');
  await closeTab('회의');
  await until('묶음 탭 닫힘', async () => ((await targets()).some(({ title }) => title.startsWith('회의')) ? undefined : true));
}

/** 파일을 고르는 창은 자동으로 누를 수 없어, 저장해 둔 묶음의 파일을 비교 화면에 넘긴다. */
async function versus(start: Target, folder: string): Promise<void> {
  await evaluate(start, `document.getElementById('compare-big').click()`);
  await sleep(500);
  await evaluate(
    start,
    `(async () => {
       const tauri = window.__TAURI_INTERNALS__;
       const { files } = await tauri.invoke('open_bundle', { id: 2 });
       const listeners = Object.getOwnPropertyNames(window).map((name) => window[name]).find((value) => value && typeof value === 'object' && Object.hasOwn(value, 'images-added'))['images-added'];
       for (const id of Object.getOwnPropertyNames(listeners)) tauri.runCallback(listeners[id].handlerId, { event: 'images-added', id: Number(id), payload: files.map(({ file }) => file) });
     })()`,
  );
  const found = await until('두 문서 비교', async () => (await evaluate<string>(start, `[...document.querySelectorAll('.versus-index button')].map((b) => b.textContent).join('|')`)) || undefined);
  check(found === '신설제2조(정의)|변경제2조(보관) → 제3조(보관)|번호만 바뀜제3조(열람) → 제4조(열람)|번호만 바뀜제4조(보고) → 제5조(보고)|삭제제5조(수수료)|변경부칙 제1조(시행일)', '바뀐 조문을 모두 찾음', found);
  await shoot(start, 'versus');
  await evaluate(start, `document.querySelectorAll('.versus-open')[1].click()`);
  await until('원본 페이지', async () => (await evaluate<number>(start, `document.querySelectorAll('.versus-pages .mark').length`)) >= 6 || undefined);
  await shoot(start, 'versus-pages');
  await press(start, '닫기');
  // 클립보드는 앞에 보이는 탭에서만 쓸 수 있다. 프로그램을 다시 켜면 홈 탭이 앞에 나온다.
  run([]);
  await until('홈 탭의 입력', async () => (await evaluate<boolean>(start, 'document.hasFocus()')) || undefined);
  await press(start, '대비표 복사');
  await until('대비표 복사', async () => (await evaluate<string>(start, `document.querySelector('#versus .tool-result').textContent`)).includes('복사했습니다') || undefined);
  check(true, '대비표를 복사함');
  const rules = ['rule-before.docx', 'rule-after.docx'].map((name) => join(folder, name));
  const originals = rules.map((path) => readFileSync(path));
  for (const kind of ['docx', 'pdf']) {
    const had = readdirSync(folder);
    await press(start, kind === 'docx' ? 'Word로 저장' : 'PDF로 저장');
    const said = await until(`마크업 ${kind}`, async () => /\S+\.(docx|pdf)로 저장했습니다\.[^.]*/.exec(await evaluate<string>(start, `document.getElementById('versus').textContent`))?.[0].includes(`.${kind}로`) || undefined);
    const made = readdirSync(folder).filter((name) => !had.includes(name));
    check(said && made.length === 1 && made[0].endsWith(`.${kind}`), '마크업 버전 저장', made);
    if (kind === 'docx') {
      const body = await (await JSZip.loadAsync(readFileSync(join(folder, made[0])))).file('word/document.xml')!.async('string');
      check(body.includes('<w:ins ') && body.includes('<w:del '), 'Word 마크업에 변경 내용이 적힘');
    }
  }
  await shoot(start, 'versus-markup');
  check(rules.every((path, i) => readFileSync(path).equals(originals[i])), '비교한 원본은 그대로임');
  await evaluate(start, `document.querySelector('#versus .tool-back').click()`);
  await until('시작 화면', async () => (await evaluate<boolean>(start, `!document.getElementById('start').hidden`)) || undefined);
}

/** 사진을 넘겨 보고, 도구로 새 파일을 만든다. 원본이 그대로인지도 본다. */
async function photos(): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'photos-'));
  cpSync('tests/fixtures/photos', folder, { recursive: true });
  const before = readdirSync(folder);
  const contents = () => before.map((name) => readFileSync(join(folder, name)).toString('base64')).join();
  const original = contents();
  run(before.filter((name) => /^[1-4]/.test(name)).map((name) => join(folder, name)));
  const first = await windowOf(before.find((name) => name === '1.jpg')!);
  const shown = `document.querySelector('#photo img, #photo canvas') ? document.title + '|' + document.getElementById('status').textContent : undefined`;
  await until('사진 열기', async () => (await evaluate<string | undefined>(first, shown))?.includes('1200 × 800') || undefined);
  check((await targets()).filter((t) => /\.(jpg|png|webp|bmp) - /.test(t.title)).length === 1, '한 폴더의 사진 여러 장은 탭 하나로 열림');
  await shoot(first, 'photo');
  // 이름 순서대로 끝까지 넘긴다. 읽지 못하는 사진이 있어도 다음으로 간다.
  const seen: string[] = [];
  for (let i = 1; i < before.length; i++) {
    const last = await evaluate<string>(first, 'document.title');
    await evaluate(first, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))`);
    await until('다음 사진', async () => (await evaluate<string>(first, 'document.title')) !== last || undefined);
    await sleep(700);
    seen.push(await evaluate<string>(first, `document.title.split(' - ')[0] + (document.querySelector('.photo-error') ? ' 못 읽음' : '')`));
  }
  check(seen.join() === '2 세로.jpg,3.webp,4.bmp,5.tif,6.gif,7.svg,8.avif,9 손상.jpg 못 읽음,10 투명.png', '사진 넘겨 보기', seen);

  await evaluate(first, `document.getElementById('photo-full').click()`);
  await until('사진 전체 화면', async () => (await evaluate<boolean>(first, 'innerHeight === screen.height')) || undefined);
  await evaluate(first, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  await until('전체 화면 끝', async () => (await evaluate<boolean>(first, 'innerHeight < screen.height')) || undefined);

  await evaluate(first, `document.getElementById('page').value = '1'; document.getElementById('page').dispatchEvent(new Event('change'))`);
  await until('첫 사진', async () => (await evaluate<string>(first, 'document.title')).startsWith('1.jpg') || undefined);
  await openTool(first, '크기 조절');
  for (const [tab, setUp, made] of [
    ['크기 조절', '', '1_크기조절.jpg'],
    ['압축', '', '1_압축.jpg'],
    ['형식 변환', `[...document.querySelectorAll('.tool-options button')].find((b) => b.textContent === 'WebP').click()`, '1_변환.webp'],
    ['워터마크', `const mark = document.querySelector('.tool-options input[type=text]'); mark.value = '대외비'; mark.dispatchEvent(new Event('input'))`, '1_워터마크.jpg'],
    ['자르기', `[...document.querySelectorAll('.tool-options button')].find((b) => b.textContent === '1:1').click()`, '1_자르기.jpg'],
    ['돌리기', `[...document.querySelectorAll('.tool-options button')].find((b) => b.textContent === '오른쪽으로 90도').click()`, '1_돌리기.jpg'],
    ['사진 보정', `const bright = document.querySelector('.tool-options input[type=range]'); bright.value = '150'; bright.dispatchEvent(new Event('input'))`, '1_보정.jpg'],
    ['가리기', '', '1_가림.jpg'],
    ['여백 넣기', `document.querySelector('.tool-options input[type=checkbox]').click()`, '1_여백.jpg'],
    // 앞에서 고른 값대로 크기 조절, 여백, 압축을 이어서 한다.
    ['여러 단계', `for (const n of [3, 5, 8]) document.querySelector('.steps li:nth-child(' + n + ') input').click()`, '1_처리.jpg'],
  ]) {
    await evaluate(first, `[...document.querySelectorAll('.tool-tabs button')].find((b) => b.textContent === '${tab}').click(); document.querySelector('.tool-caption').textContent = ''; ${setUp}`);
    if (tab === '가리기') await drawArea(first);
    await until(`${tab} 미리보기`, async () => /→|남길 크기|가릴 곳 1곳/.test(await evaluate<string>(first, `document.querySelector('.tool-caption').textContent`)) || undefined);
    if (tab === '워터마크') await shoot(first, 'photo-tools');
    await evaluate(first, `document.querySelector('.tool-save').click()`);
    await until(`${tab} 저장`, async () => existsSync(join(folder, made)) || undefined);
    await until(`${tab} 끝`, async () => (await evaluate<string>(first, `document.querySelector('.tool-result').textContent`)).startsWith('1장을') || undefined);
    check(true, '사진 도구', made, `${readFileSync(join(folder, made)).length}바이트`);
  }
  await press(first, '폴더에서 보기');
  await until('탐색기', async () =>
    execFileSync('pwsh', ['-NoProfile', '-Command', '(New-Object -ComObject Shell.Application).Windows() | ForEach-Object LocationURL']).toString().includes(basename(folder)) || undefined);
  check(true, '저장한 폴더를 탐색기로 보여 줌');

  // 모델을 돌리는 도구. 설치된 프로그램이 모델을 읽고 끝까지 해내는지 본다.
  const settled = (tab: string, pattern: string) =>
    until(tab, async () => (await evaluate<boolean>(first, `/${pattern}/.test(document.querySelector('.tool-result').textContent)`)) || undefined, 300_000);
  for (const [tab, option, made] of [
    ['배경 제거', '꼼꼼하게', '1_배경제거.png'],
    ['배경 제거', '빠르게', '1_배경제거 (2).png'],
    ['확대', '2배', '1_확대.jpg'],
  ]) {
    const began = Date.now();
    await evaluate(first, `[...document.querySelectorAll('.tool-tabs button')].find((b) => b.textContent === '${tab}').click()`);
    await press(first, option);
    await evaluate(first, `document.querySelector('.tool-save').click()`);
    await settled(tab, '저장했습니다|저장하지 않았습니다|저장한 사진이 없습니다');
    if (tab === '배경 제거') await shoot(first, 'photo-cut');
    check(existsSync(join(folder, made)), tab, option, made, `${Math.round((Date.now() - began) / 1000)}초`, await evaluate(first, `document.querySelector('.tool-files li').innerText`));
  }
  await evaluate(first, `[...document.querySelectorAll('.tool-tabs button')].find((b) => b.textContent === '가리기').click()`);
  await press(first, '사진에서 얼굴 찾기');
  await settled('얼굴 찾기', '새로 찾은 얼굴이 없습니다|네모를 그렸습니다');
  check(!(await evaluate<string>(first, `document.querySelector('.tool-result').textContent`)).includes('읽지 못했습니다'), '얼굴 찾기');

  const sizeOf = (name: string) =>
    evaluate<string>(first, `createImageBitmap(new Blob([Uint8Array.from(atob('${readFileSync(join(folder, name)).toString('base64')}'), (c) => c.charCodeAt(0))])).then((i) => i.width + 'x' + i.height)`);
  const sizes = [];
  for (const name of ['1_크기조절.jpg', '1_자르기.jpg', '1_돌리기.jpg', '1_보정.jpg', '1_가림.jpg', '1_여백.jpg', '1_처리.jpg', '1_배경제거.png', '1_확대.jpg']) sizes.push(await sizeOf(name));
  check(sizes.join() === '600x400,800x800,800x1200,1200x800,1200x800,1280x1280,640x640,1200x800,2400x1600', '저장한 사진의 크기', sizes);
  check(readFileSync(join(folder, '1_압축.jpg')).length < readFileSync(join(folder, '1.jpg')).length, '압축하면 작아짐');
  check(contents() === original, '사진 원본은 그대로임');

  // 1200×800 사진은 96dpi 로 900×600pt 다.
  await evaluate(first, `document.querySelector('#tools .tool-back').click()`);
  await openTool(first, '사진을 PDF로');
  await until('사진 담기', async () => (await evaluate<boolean>(first, `!!document.querySelector('#pdf-tools .card canvas')`)) || undefined);
  await press(first, '사진 크기대로');
  await press(first, '없음');
  await shoot(first, 'photo-pdf');
  await evaluate(first, `document.querySelector('#pdf-tools .tool-save').click()`);
  await until('사진 PDF 저장', async () => (await evaluate<string>(first, `document.querySelector('#pdf-tools .tool-result').textContent`)).includes('저장했습니다') || undefined);
  const [album] = (await PDFDocument.load(readFileSync(join(folder, '1_변환.pdf')))).getPages();
  check(album.getWidth() === 900 && album.getHeight() === 600, '사진을 PDF로', album.getWidth(), album.getHeight());
  await evaluate(first, `document.querySelector('#pdf-tools .tool-back').click()`);

  // 파일을 고르는 창은 자동으로 누를 수 없어, 보던 사진을 담고 다음 사진으로 넘어간 뒤 이름을 바꾼다.
  const call = <T>(command: string, args: object) => evaluate<T>(first, `window.__TAURI_INTERNALS__.invoke('${command}', ${JSON.stringify(args)})`);
  const [{ id, name }] = await call<{ id: number; name: string }[]>('open_bench', { kind: 'any', own: true });
  const refused = await evaluate<string>(first, `window.__TAURI_INTERNALS__.invoke('rename_files', { changes: [[${id}, '새 이름']] }).catch((error) => error)`);
  check(refused.includes('열려 있습니다') && existsSync(join(folder, name)), '보고 있는 파일의 이름은 바꾸지 않음', refused);
  await call('go_to_image', { index: 1 });
  const [{ modified }] = await call<{ modified: number }[]>('file_dates', { ids: [id] });
  check(Math.abs(modified - statSync(join(folder, name)).mtimeMs) < 2, '파일을 고친 때');
  type Renamed = { names: [number, string][]; count: number; behind: string[] };
  const old = join(folder, name);
  const fresh = join(folder, '새 이름.jpg');
  const renamed = await call<Renamed>('rename_files', { changes: [[id, '새 이름']] });
  check(renamed.names[0][1] === '새 이름.jpg' && !renamed.behind.length && existsSync(fresh) && !existsSync(old), '이름 바꾸기', renamed);
  // 지우고 같은 이름으로 만든 다른 파일은 되돌리지 않는다.
  const aside = join(folder, '비켜 둠');
  renameSync(fresh, aside);
  writeFileSync(fresh, '다른 파일');
  const other = await evaluate<string>(first, `window.__TAURI_INTERNALS__.invoke('undo_rename').catch((error) => error)`);
  check(typeof other === 'string' && other.includes('다른 파일로') && readFileSync(fresh, 'utf8') === '다른 파일', '이름을 넘겨받은 다른 파일은 되돌리지 않음', other);
  // 보여 준 뒤로 바뀐 내용은 저장하는 데 쓰지 않는다.
  const changed = await evaluate<string>(first, `(async () => {
    const read = (same) => window.__TAURI_INTERNALS__.invoke('read_image', { id: ${id}, same }).then(() => 'read', (error) => error);
    return [await read(false), await read(true)].join();
  })()`);
  writeFileSync(fresh, '바뀐 파일');
  const after = await evaluate<string>(first, `window.__TAURI_INTERNALS__.invoke('read_image', { id: ${id}, same: true }).then(() => 'read', (error) => error)`);
  check(changed === 'read,read' && after === 'changed', '미리 본 뒤에 바뀐 파일을 알아챔', changed, after);
  rmSync(fresh);
  renameSync(aside, fresh);
  await call('undo_rename', {});
  check(contents() === original, '이름 되돌리기');
}

mkdirSync('smoke-out', { recursive: true });
let app = run(files.slice(0, 1));
app.on('exit', (code) => console.log('프로그램 종료', code));
let failed = false;
const check = (ok: boolean, ...what: unknown[]) => {
  console.log(ok ? '통과' : '실패', ...what);
  failed ||= !ok;
};
try {
  await windowOf('elements.hwp ');
  run(files.slice(1)); // 두 번째 실행은 파일을 먼저 켜진 프로그램에 넘겨야 한다

  let copies = 0;
  for (const [name, pages] of Object.entries(EXPECTED)) {
    const target = await windowOf(`${name} `);
    const state = await until(`${name} 열기`, () =>
      evaluate<{ state: string; pages: string; status: string } | undefined>(
        target,
        `['complete', 'failed', 'partial'].includes(document.body.dataset.state) && document.querySelector('.page canvas, .page svg, .page section')
          ? { state: document.body.dataset.state, pages: document.getElementById('page-count').textContent, status: document.getElementById('status').textContent }
          : undefined`,
      ),
    );
    await evaluate(
      target,
      `document.getElementById('search-open').click();
       const input = document.querySelector('#side input');
       input.value = '시 험';
       input.dispatchEvent(new Event('input'))`,
    );
    const search = await until(`${name} 검색`, () =>
      evaluate<{ count: string; marks: number } | undefined>(
        target,
        `document.querySelector('.mark.strong')
          ? { count: document.querySelector('.search-count').textContent, marks: document.querySelectorAll('.mark').length }
          : undefined`,
      ),
    );
    check(search.marks > 0, name, '검색', search);
    // 클립보드는 앞에 있는 창에서만 쓸 수 있다.
    if (await evaluate<boolean>(target, 'document.hasFocus()')) {
      const copied = await evaluate<string>(
        target,
        `document.getElementById('copy').click();
         new Promise((done) => setTimeout(() => done(document.getElementById('copy').textContent), 1000))`,
      );
      if (copied !== '복사함') console.log('복사하지 못한 까닭', await evaluate<string>(target, `navigator.clipboard.writeText('시험').then(() => '다시 하니 됨', (error) => String(error)).then((why) => why + ' / 앞에 있음 ' + document.hasFocus())`));
      check(copied === '복사함', name, copied);
      copies++;
    }
    await shoot(target, name);
    check(state.state === 'complete' && state.pages === String(pages), name, state);
  }

  if (!copies) {
    for (const page of await pages()) console.log('입력', page.url, page.title, await evaluate(page, 'document.hasFocus()'));
    describeFocus();
  }
  check(copies > 0, `글 복사를 창 ${copies}개에서 확인`);

  await present();

  run(files.slice(0, 1));
  await sleep(3000);
  const count = (await targets()).length;
  check(count === files.length, `이미 열린 문서를 다시 열어도 탭은 ${count}개`);
  check((await strips()).length === 1, '문서는 모두 한 창의 탭으로 열림');
  await shoot((await strips())[0], 'tabs');

  // 보던 페이지는 프로그램을 껐다 켠 뒤에도 남아 있어야 한다.
  await evaluate(
    await windowOf('elements.pdf '),
    `document.getElementById('page').value = '4'; document.getElementById('page').dispatchEvent(new Event('change'))`,
  );
  await sleep(2000);
  app.kill();
  await until('프로그램 종료', async () => ((await targets()).length ? undefined : true));
  await sleep(2000);
  app = run([]);
  let start = await windowOf('N-Vkit');
  const recent = await until('최근 문서', async () => (await evaluate<number>(start, `document.querySelectorAll('#recent tbody tr').length`)) || undefined);
  check(recent === files.length, `껐다 켠 뒤 최근 문서 ${recent}개`);
  await shoot(start, 'start');
  // 색인을 켜면 열었던 문서를 뒤에서 읽고, 모두에서 찾아 그 페이지를 연다.
  await evaluate(start, `[...document.querySelectorAll('.consent button')].find((b) => b.textContent === '사용').click()`);
  await until('색인 켜짐', async () => (await evaluate<boolean>(start, `!!document.querySelector('.library-bar')`)) || undefined);
  await evaluate(
    start,
    `const wanted = document.querySelector('#library input'); wanted.value = '시 험'; wanted.dispatchEvent(new Event('input'))`,
  );
  const everywhere = await until('전체 검색', async () => {
    const found = await evaluate<number>(start, `document.querySelectorAll('.found-document').length`);
    return found === files.length ? found : undefined;
  });
  check(true, `전체 검색으로 문서 ${everywhere}개에서 찾음`);
  await shoot(start, 'library');
  await evaluate(
    start,
    `[...document.querySelectorAll('.found-document')].find((d) => d.querySelector('header b').textContent === 'elements.docx').querySelectorAll('.found')[2].click()`,
  );
  let opened = await windowOf('elements.docx ');
  await until('찾은 자리', async () => (await evaluate<boolean>(opened, `!!document.querySelector('.mark.strong')`)) || undefined);
  check((await evaluate<string>(opened, `document.getElementById('page').value`)) === '3', '전체 검색 결과에서 그 페이지가 열림');
  await evaluate(opened, `[...document.querySelectorAll('.side-tabs button')].find((b) => b.textContent === '요약').click()`);
  await until('요약', async () => (await evaluate<boolean>(opened, `!!document.querySelector('.summary .found')`)) || undefined);
  await shoot(opened, 'summary');
  await evaluate(start, `wanted.value = ''; wanted.dispatchEvent(new Event('input'))`);

  await evaluate(start, `[...document.querySelectorAll('.recent-open')].find((b) => b.title.endsWith('elements.pdf')).click()`);
  const page = await until('보던 페이지', async () => {
    const at = await evaluate<string>(await windowOf('elements.pdf '), `document.getElementById('page').value`);
    return at === '4' ? at : undefined;
  });
  check(true, `최근 문서에서 열면 보던 ${page}페이지부터 보임`);
  check(await evaluate<boolean>(start, `!document.getElementById('start').hidden && document.getElementById('home').hidden`), '문서는 새 탭에 열리고 홈은 그대로임');
  // 탭을 끌어내면 별도 창이 되고, 다른 창의 탭 줄에 놓으면 다시 합쳐진다. 문서를 다시 읽지 않고 보던 그대로 옮긴다.
  const homes = async () => (await targets()).filter(({ title }) => title === 'N-Vkit');
  const paper = await windowOf('elements.pdf ');
  await evaluate(paper, `window.kept = 1; document.getElementById('page').value = '2'; document.getElementById('page').dispatchEvent(new Event('change'))`);
  const fits = async () => {
    const { strip } = await tabOf('elements.pdf');
    const [line, body] = await Promise.all([strip, paper].map((each) => evaluate<number[]>(each, '[innerWidth, innerHeight, outerHeight]')));
    return line[0] === body[0] && line[1] === 40 && body[1] > 300;
  };
  /** 그 문서가 홈 없는 창에 혼자 있는가 */
  const alone = async () => {
    const { strip } = await tabOf('elements.pdf');
    return (await evaluate<number>(strip, `document.querySelectorAll('.tab').length`)) === 1;
  };
  await drag('elements.pdf', 'elements.pdf - N-Vkit', 300, 400);
  await until('빼낸 창', async () => ((await strips()).length === 2 && (await alone())) || undefined);
  await sleep(1000);
  const kept = `window.kept + '|' + document.getElementById('page').value`;
  check((await evaluate<string>(paper, kept)) === '1|2' && (await fits()), '끌어낸 탭이 별도 창이 되고 보던 그대로임');
  await shoot(paper, 'tab-out');
  await evaluate(paper, `document.getElementById('home').click()`);
  await sleep(1000);
  check((await homes()).length === 1 && (await strips()).length === 2 && (await evaluate<boolean>(start, 'document.hasFocus()')), '별도 창의 홈 단추는 이미 있는 홈을 보여 줌');
  // 가려진 창의 탭 줄 위에 놓으면 그 창에 합치지 않는다.
  await drag('elements.docx', 'elements.pdf - N-Vkit', 400, 20);
  await until('빼낸 둘째 창', async () => (await strips()).length === 3 || undefined);
  check(true, '다른 창에 가려진 탭 줄에는 합쳐지지 않음');
  await closeTab('elements.docx');
  await until('둘째 창 닫힘', async () => (await strips()).length === 2 || undefined);
  run([files[4]]);
  await sleep(1000);
  await drag('elements.pdf', '', 500, 3);
  await sleep(1000);
  const top = topOf('elements.pdf - N-Vkit');
  check(top >= 0 && top < 20, '화면 맨 위에 놓아도 제목 줄이 화면 안에 있음', top);
  await drag('elements.pdf', 'elements.pdf - N-Vkit', 300, 500);
  await sleep(1000);
  await drag('elements.pdf', 'N-Vkit', 600, 20);
  await until('합친 창', async () => (await strips()).length === 1 || undefined);
  await sleep(1000);
  check((await evaluate<string>(paper, kept)) === '1|2' && (await fits()), '다른 창의 탭 줄에 놓으면 합쳐짐');
  // 홈이 있는 창을 닫아도 빼낸 창은 남고, 거기서 홈을 다시 부를 수 있다.
  await drag('elements.pdf', 'elements.pdf - N-Vkit', 300, 400);
  await until('빼낸 창', async () => (await strips()).length === 2 || undefined);
  await evaluate(paper, `document.getElementById('home').click()`);
  await sleep(1000);
  const sizeOf = (target: Target) => evaluate<string>(target, '[innerWidth, innerHeight].join()');
  const size = await sizeOf(start);
  askToClose('N-Vkit');
  await until('홈이 있는 창 닫힘', async () => ((await strips()).length === 1 && !(await homes()).length) || undefined);
  check((await targets()).length === 1 && (await evaluate<string>(paper, kept)) === '1|2', '창을 닫으면 그 창의 탭만 닫힘');
  await evaluate(paper, `document.getElementById('home').click()`);
  start = await windowOf('N-Vkit');
  await until('다시 연 홈', async () => (await evaluate<number>(start, `document.querySelectorAll('#recent tbody tr').length`)) === files.length || undefined);
  await evaluate(paper, `document.getElementById('home').click()`);
  run([]);
  await sleep(2000);
  check((await homes()).length === 1 && (await strips()).length === 1, '홈은 하나만 열리고, 부른 창의 첫 탭임');
  const { strip } = await tabOf('elements.pdf');
  check((await evaluate<string>(strip, `document.querySelector('.tab-face').title + document.querySelector('.tab.active .tab-face').title`)) === '홈홈', '홈이 첫 탭이고 지금 보임');
  await evaluate(start, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true }))`);
  await until('다음 탭', async () => (await evaluate<string>(strip, `document.querySelector('.tab.active .tab-face').title`)).startsWith('elements.pdf') || undefined);
  check(true, 'Ctrl+Tab 으로 다음 탭');
  run([files[3]]);
  opened = await windowOf('elements.docx ');
  await until('다시 연 문서', async () => (await evaluate<string>(opened, 'document.body.dataset.state')) === 'complete' || undefined);

  run([files[2]]);
  const slides = await windowOf('elements.pptx ');
  // 칸을 열어 둔 설정은 곧바로 껐을 때 남지 않을 수 있어, 닫혀 있으면 연다.
  await until('문서 열기', async () => (await evaluate<boolean>(slides, `document.body.dataset.state === 'complete'`)) || undefined);
  await evaluate(slides, `document.getElementById('notes').hidden && document.getElementById('notes-toggle').click()`);
  const note = await until('남은 노트', async () => {
    await evaluate(slides, `document.getElementById('page').value = '1'; document.getElementById('page').dispatchEvent(new Event('change'))`);
    return (await evaluate<string>(slides, `document.querySelector('#notes textarea').value`)) || undefined;
  });
  check(note === NOTE, '껐다 켠 뒤 노트', note);

  // 모니터가 하나일 때의 발표와, 발표 중 닫기
  await evaluate(slides, `document.getElementById('show-start').click()`);
  await until('발표 시작 창', async () => (await evaluate<boolean>(slides, `!!document.querySelector('.show-start')`)) || undefined);
  await press(slides, '처음부터');
  await until('전체 화면', async () => (await evaluate<boolean>(slides, `innerHeight === screen.height && !!document.querySelector('.sheet')`)) || undefined);
  // 같은 창에 이미 열린 문서를 다시 열어도 발표를 가리지 않고, 새 문서는 마지막에 닫은 창의 크기로 새 창에 열린다.
  run([files[3]]);
  await sleep(2000);
  check((await evaluate<boolean>(slides, 'innerHeight === screen.height')) && (await evaluate<string>((await tabOf('elements.pptx')).strip, `document.querySelector('.tab.active .tab-face').title`)).startsWith('elements.pptx'), '발표 중에 다른 탭의 문서를 열어도 발표가 그대로임');
  run([files[0]]);
  const aside = await windowOf(`${basename(files[0])} `);
  check((await strips()).length === 2, '발표 중에 여는 새 문서는 새 창에 열림');
  await sleep(1000);
  const again = await sizeOf(aside);
  check(again === size, `다시 연 창의 크기 ${again}`, size);
  await closeTab(basename(files[0]));
  await until('새 창 닫힘', async () => (await strips()).length === 1 || undefined);
  askToClose('elements.pptx - N-Vkit');
  await until('닫기 전 물음', async () => (await evaluate<boolean>(slides, `!!document.querySelector('.ask')`)) || undefined);
  await shoot(slides, 'show-close');
  await press(slides, '끝내고 닫기');
  await until('탭 닫힘', async () => ((await targets()).some((t) => t.title.startsWith('elements.pptx')) ? undefined : true));
  check(true, '발표 중에 닫으려 하면 먼저 묻고, 답하면 닫힘');

  // 도움말, 정보, 설정은 따로 뜨는 창이다.
  await evaluate(start, `document.getElementById('help').click()`);
  const help = await windowOf('N-Vkit 도움말');
  await shoot(help, 'help');
  check((await evaluate<string>(help, `document.querySelector('.extensions').textContent`)) === 'HWPHWPX', '지원하는 확장자 목록');
  await evaluate(start, `document.getElementById('help').click()`);
  await sleep(1000);
  check((await targets()).filter(({ title }) => title === 'N-Vkit 도움말').length === 1, '도움말을 또 눌러도 창은 하나');
  askToClose('N-Vkit 도움말');
  await until('도움말 창 닫힘', async () => ((await targets()).some(({ title }) => title === 'N-Vkit 도움말') ? undefined : true));
  await evaluate(start, `document.getElementById('about').click()`);
  const about = await windowOf('N-Vkit 정보');
  await press(about, '오픈소스 고지 보기');
  await until('오픈소스 고지', async () => (await evaluate<boolean>(about, `document.querySelector('.about pre').textContent.includes('MPL-2.0')`)) || undefined);
  await press(about, '오픈소스 고지 보기');
  // 사이트에 버전을 올리기 전에는 정식판이 없다고, 올린 뒤에는 있다고 나온다. 묻지 못하면 실패이다.
  const said = await until('새 버전 확인', async () => {
    const text = await evaluate<string>(about, `document.querySelector('.update').textContent`);
    return text.includes('확인하는 중') ? undefined : text;
  });
  check(!said.includes('확인하지 못했습니다'), `새 버전 확인: ${said}`);
  await shoot(about, 'about');
  check(await evaluate<boolean>(start, `!document.getElementById('about').classList.contains('newer')`), '새 정식판이 없으면 점도 없음');
  await evaluate(
    start,
    `(() => {
       const real = window.fetch;
       window.fetch = async (url, options) => {
         const reply = await real(url, options);
         return String(url).endsWith('/latest_version') ? new Response(JSON.stringify({ version: '9.0.0', newer: true }), { status: 200, headers: reply.headers }) : reply;
       };
       window.dispatchEvent(new Event('focus'));
     })()`,
  );
  await until('새 버전 점', async () => (await evaluate<boolean>(start, `document.getElementById('about').classList.contains('newer')`)) || undefined);
  await shoot(start, 'update-dot');
  check(true, '새 정식판이 나오면 정보 단추에 점');
  await evaluate(about, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`).catch(() => {});
  await until('정보 창 닫힘', async () => ((await targets()).some(({ title }) => title === 'N-Vkit 정보') ? undefined : true));

  await closeTab('elements.docx');
  await until('문서 탭 닫힘', async () => ((await targets()).some((t) => t.title.startsWith('elements.docx')) ? undefined : true));
  check((await homes()).length === 1, '탭을 닫아도 창과 다른 탭은 남음');

  // 노트를 쓰자마자, 아직 저장하는 중에 모든 기록을 지운다.
  run([files[2]]);
  const doomed = await windowOf('elements.pptx ');
  await until('문서 열기', async () => (await evaluate<boolean>(doomed, `document.body.dataset.state === 'complete' && !document.querySelector('#notes textarea').disabled`)) || undefined);
  await evaluate(doomed, `document.getElementById('settings').click()`);
  const settings = await windowOf('N-Vkit 설정');
  await until('환경 설정', async () => (await evaluate<boolean>(settings, `!!document.querySelector('.settings .buttons')`)) || undefined);
  await shoot(settings, 'settings');
  await evaluate(
    doomed,
    `(async () => {
       const area = document.querySelector('#notes textarea');
       area.value = '지울 노트';
       area.dispatchEvent(new Event('input'));
     })()`,
  );
  await evaluate(
    settings,
    `(async () => {
       await new Promise((done) => setTimeout(done, 480)); // 500ms 뒤의 자동 저장과 겹치게 한다
       const press = (label) => [...document.querySelectorAll('button')].findLast((b) => b.textContent === label).click();
       press('노트까지 모든 기록 지우기');
       press('모두 지우기');
     })()`,
  );
  await until('지웠다는 안내', async () => (await evaluate<string>(settings, `document.querySelector('.settings [role=status]').textContent`)) === '기록을 모두 지웠습니다.' || undefined);
  await sleep(2000);
  app.kill();
  await until('프로그램 종료', async () => ((await targets()).length ? undefined : true));
  await sleep(2000);
  // 파일을 고르는 창은 자동으로 누를 수 없어, 저장해 둔 묶음을 미리 만들어 둔다.
  const bundled = mkdtempSync(join(tmpdir(), 'bundle-'));
  for (const [name, { from }] of Object.entries(BUNDLE)) cpSync(join('tests/fixtures', from), join(bundled, name));
  const members = Object.entries(BUNDLE).map(([name, { start }]) => ({ path: join(bundled, name), start }));
  // 먼저 고친 것을 개정 전으로 보므로 고친 때를 정해 둔다.
  const rules = ['rule-before.docx', 'rule-after.docx'].map((name, i) => {
    const path = join(bundled, name);
    cpSync(join('tests/fixtures', name), path);
    utimesSync(path, new Date(2026, i), new Date(2026, i));
    return { path, start: 0 };
  });
  writeFileSync(
    join(process.env.LOCALAPPDATA!, 'kr.n-office.viewer', 'bundles.json'),
    JSON.stringify([{ id: 1, name: '회의', files: members }, { id: 2, name: '규정', files: rules }]),
  );
  app = run([]);
  let empty = await windowOf('N-Vkit');
  await until('시작 화면', async () => (await evaluate<boolean>(empty, `!!document.querySelector('.library-bar')`)) || undefined);
  check((await evaluate<number>(empty, `document.querySelectorAll('#recent tbody tr').length`)) === 0, '모두 지운 뒤 최근 문서 없음');
  await press(empty, '색인 관리');
  const left = await until('색인 관리', async () => /문서 (\d+)개 ·/.exec(await evaluate<string>(empty, `document.querySelector('#library').textContent`))?.[1]);
  check(left === '0', `모두 지운 뒤 색인한 문서 ${left}개`);
  empty = await dropFiles(empty);
  run([files[2]]);
  const reopened = await windowOf('elements.pptx ');
  await until('노트 칸', async () => (await evaluate<boolean>(reopened, `document.body.dataset.state === 'complete' && !document.querySelector('#notes textarea').disabled`)) || undefined);
  const revived = await evaluate<string>(reopened, `document.querySelector('#notes textarea').value`);
  check(revived !== '지울 노트' && revived !== NOTE, '모두 지운 뒤 노트가 되살아나지 않음', revived);
  await photos();
  await pdfTools();
  await readScan();
  await hideSecrets();
  await largePdf();
  await hwpTools();
  await deckTools();
  await turnPages();
  await lightPages();
  await lightScan();
  await editWord(empty);
  await reviewWord();
  await editSheet(empty);
  await editSlide(empty);
  await hostileWord();
  await brokenWord();
  await bundle(empty, bundled);
  await versus(empty, bundled);
  // 덮어 설치와 제거 시험에 쓸 노트를 남긴다.
  await evaluate(
    reopened,
    `document.getElementById('notes').hidden && document.getElementById('notes-toggle').click();
     const area = document.querySelector('#notes textarea');
     area.value = '${NOTE}';
     area.dispatchEvent(new Event('input'))`,
  );
  await until('노트 저장', async () => (await evaluate<string>(reopened, `document.querySelector('.note-state').textContent`)) === '저장됨' || undefined);
} catch (error) {
  describeFailure();
  throw error;
}
app.kill();
process.exit(failed ? 1 : 0);
