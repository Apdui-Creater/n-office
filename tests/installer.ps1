# 설치 창을 사람처럼 넘기며 기본 앱으로 쓸 파일을 고르는 화면을 확인한다. 설치된 Windows 에서만 돈다.
param([string]$Setup)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class Win {
  delegate bool Each(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Each each, IntPtr data);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr window);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassNameW(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeoutW(IntPtr window, int message, IntPtr size, StringBuilder text, int flags, int wait, out IntPtr result);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeoutW(IntPtr window, int message, IntPtr a, IntPtr b, int flags, int wait, out IntPtr result);
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr window, int message, IntPtr a, IntPtr b);
  public static string Text(IntPtr window) { var text = new StringBuilder(1024); IntPtr r; SendMessageTimeoutW(window, 0x0D, (IntPtr)1024, text, 2, 2000, out r); return text.ToString(); }
  public static bool Checked(IntPtr window) { IntPtr r; SendMessageTimeoutW(window, 0xF0, IntPtr.Zero, IntPtr.Zero, 2, 2000, out r); return r == (IntPtr)1; }
  // BM_CLICK 은 창이 앞에 있지 않으면 듣지 않을 때가 있어, 눌렀다는 알림을 창에 바로 보낸다.
  public static void Press(IntPtr dialog, IntPtr button) { PostMessageW(dialog, 0x111, (IntPtr)GetDlgCtrlID(button), button); }
  public static void Check(IntPtr window, bool on) { IntPtr r; SendMessageTimeoutW(window, 0xF1, (IntPtr)(on ? 1 : 0), IntPtr.Zero, 2, 2000, out r); }
  public static IntPtr[] Dialogs() { var found = new List<IntPtr>(); EnumWindows((w, d) => { var name = new StringBuilder(64); GetClassNameW(w, name, 64); if (name.ToString() == "#32770" && IsWindowVisible(w) && Text(w).StartsWith("N-Vkit")) found.Add(w); return true; }, IntPtr.Zero); return found.ToArray(); }
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr window, out int process);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, [Out] int[] sides);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(int what, int x, int y, int data, IntPtr extra);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr FindWindowExW(IntPtr parent, IntPtr after, string name, string title);
  // Windows 의 "앱 선택" 창 자리(왼쪽, 위, 오른쪽, 아래). 특별한 층에 뜨는 창이라 EnumWindows 에는 나오지 않는다.
  public static int[] Chooser() { var w = IntPtr.Zero; for (int i = 0; i < 10000 && (w = FindWindowExW(IntPtr.Zero, w, null, null)) != IntPtr.Zero; i++) { int id; GetWindowThreadProcessId(w, out id); var r = new int[4]; if (IsWindowVisible(w) && GetWindowRect(w, r) && r[3] - r[1] > 300) { try { if (System.Diagnostics.Process.GetProcessById(id).ProcessName == "OpenWith") return r; } catch (ArgumentException) { } } } return null; }
  public static void Tap(int x, int y) { SetCursorPos(x, y); System.Threading.Thread.Sleep(300); mouse_event(2, 0, 0, 0, IntPtr.Zero); mouse_event(4, 0, 0, 0, IntPtr.Zero); System.Threading.Thread.Sleep(1200); }
  public static IntPtr[] Children(IntPtr parent) { var found = new List<IntPtr>(); EnumChildWindows(parent, (w, d) => { if (IsWindowVisible(w)) found.Add(w); return true; }, IntPtr.Zero); return found.ToArray(); }
}
'@
New-Item smoke-out -ItemType Directory -Force | Out-Null

function Save-Screen($name) {
  $size = [Windows.Forms.Screen]::PrimaryScreen.Bounds
  $image = [Drawing.Bitmap]::new($size.Width, $size.Height)
  [Drawing.Graphics]::FromImage($image).CopyFromScreen(0, 0, 0, 0, $image.Size)
  $image.Save("$PWD/smoke-out/$name.png")
  # 앱 선택 창은 자리를 눈으로 보아야 하므로 기록에 그림째 남긴다.
  if ($name -notmatch 'chooser') { Write-Host "$name screen: smoke-out/$name.png"; return }
  $memory = [IO.MemoryStream]::new()
  $image.Save($memory, [Drawing.Imaging.ImageFormat]::Jpeg)
  Write-Host "$name picture: $([Convert]::ToBase64String($memory.ToArray()))"
}

# 설치를 끝까지 넘긴다. 고르는 화면에서 미리 골라져 있던 것을 확인하고 $flip 을 뒤집는다.
function Install($name, $expected, $flip) {
  $process = Start-Process $Setup -PassThru
  $script:seen = $false; $script:asked = ''; $script:chosen = 0
  $until = (Get-Date).AddMinutes(3)
  $last = ''
  while (-not $process.HasExited) {
    if ((Get-Date) -gt $until) { Save-Screen "$name-stuck"; Stop-Process $process; throw "$name 설치 창이 끝나지 않음" }
    Start-Sleep -Milliseconds 700
    $chooser = [Win]::Chooser()
    if ($chooser) {
      # 사람처럼 지금 앱 바로 아래에 새 앱으로 나온 N-Vkit 를 고르고 왼쪽 아래의 [항상]을 누른다.
      Start-Sleep 2
      # 떠오르기 전에는 화면 밖의 자리를 알려 준다. 다시 읽어도 밖이면, 창이 서는 자리인 화면 한가운데로 셈한다.
      $chooser = [Win]::Chooser()
      if (-not $chooser) { continue }
      $screen = [Windows.Forms.Screen]::PrimaryScreen.Bounds
      $width, $height = ($chooser[2] - $chooser[0]), ($chooser[3] - $chooser[1])
      $left, $top = $chooser[0], $chooser[1]
      if ($chooser[3] -gt $screen.Height) { $left, $top = [int](($screen.Width - $width) / 2), [int](($screen.Height - $height) / 2) }
      $bottom = $top + $height
      "$name 앱 선택 창: $chooser → $left $top"
      [Win]::Tap($left + 65, $top + 225)
      Save-Screen "$name-chooser"
      [Win]::Tap($left + 120, $bottom - 30)
      $script:chosen++
      Start-Sleep 2
      continue
    }
    foreach ($dialog in [Win]::Dialogs()) {
      $children = [Win]::Children($dialog)
      $shown = ($children | ForEach-Object { [Win]::Text($_) } | Where-Object { $_ }) -join ' / '
      if ($shown -ne $last) { Write-Host "$name 화면: $($shown.Substring(0, [Math]::Min(160, $shown.Length)) -replace '\s+', ' ')"; $last = $shown }
      $no = $children | Where-Object { [Win]::GetDlgCtrlID($_) -eq 7 }
      $next = $children | Where-Object { [Win]::GetDlgCtrlID($_) -eq 1 -and [Win]::IsWindowEnabled($_) }
      $boxes = @($children | Where-Object { [Win]::Text($_) -match '^(PDF|한글|한쇼|PowerPoint|Word|Excel|사진) \(' })
      if ($no) {
        $script:asked = ($children | ForEach-Object { [Win]::Text($_) }) -join ' '
        Save-Screen "$name-ask"
        [Win]::Press($dialog, $no)
      } elseif ($boxes.Count -and -not $script:seen) {
        if ($boxes.Count -ne 7) { throw "고를 종류가 $($boxes.Count)개" }
        $picked = @($boxes | Where-Object { [Win]::Checked($_) } | ForEach-Object { [Win]::Text($_).Split(' ')[0] }) -join ' '
        $script:labels = ($boxes | ForEach-Object { [Win]::Text($_) }) -join ' / '
        "$name 미리 고른 것: $picked"
        [Win]::SetForegroundWindow($dialog) | Out-Null
        Start-Sleep 1
        Save-Screen "$name-kinds"
        if ($picked -ne $expected) { throw "미리 고른 것이 다름: $picked" }
        $boxes | Where-Object { $flip -contains [Win]::Text($_).Split(' ')[0] } | ForEach-Object { [Win]::Check($_, -not [Win]::Checked($_)) }
        $script:seen = $true
        [Win]::Press($dialog, $next)
        Start-Sleep 2
      } elseif ($boxes.Count) {
        continue # 고른 것을 적용하는 중
      } elseif ($next) {
        # 마지막 화면에서 프로그램을 켜지 않는다.
        $children | Where-Object { [Win]::GetDlgCtrlID($_) -eq 1203 -and [Win]::Checked($_) } | ForEach-Object { [Win]::Check($_, $false) }
        [Win]::Press($dialog, $next)
      }
    }
  }
  if (-not $script:seen) { throw "$name 파일 종류를 고르는 화면이 나오지 않음" }
}

function Get-Default($type) { $key = Get-Item "HKCU:/Software/Classes/$type" -ErrorAction Ignore; if ($key) { $key.GetValue('') } }
function Assert-Defaults($name, $wanted) {
  foreach ($type in $wanted.Keys) {
    $now = Get-Default $type
    "$name $type → $now"
    if ("$now" -ne $wanted[$type]) { throw "$name 뒤 $type 가 $now (기대: $($wanted[$type]))" }
  }
}

$choices = 'HKCU:/Software/Microsoft/Windows/CurrentVersion/Explorer/FileExts'
foreach ($type in '.pdf', '.hwp', '.show', '.pptx', '.docx', '.jpg') { "$type 처음: $((Get-ItemProperty "$choices/$type/UserChoice" -ErrorAction Ignore).ProgId)" }
# 원래 다른 프로그램에 이어져 있던 형식과, 사용자가 기본 앱을 골라 둔 형식
New-Item 'HKCU:/Software/Classes/Other.Show/shell/open/command' -Value 'notepad.exe "%1"' -Force | Out-Null
Set-Item 'HKCU:/Software/Classes/.show' 'Other.Show'
New-Item "$choices/.pptx/UserChoice" -Force | Out-Null
Set-ItemProperty "$choices/.pptx/UserChoice" ProgId 'Other.Pptx'

# Windows 가 이미 알린 형식은 창이 다시 뜨지 않으므로 설정 화면으로 안내해야 한다.
$told = 'HKCU:/Software/Microsoft/Windows/CurrentVersion/ApplicationAssociationToasts'
if (-not (Test-Path $told)) { New-Item $told -Force | Out-Null }
New-ItemProperty $told 'NVkit.pptx_.pptx' -Value 0 -PropertyType DWord -Force | Out-Null

Install '1-first' 'PDF 한글 한쇼' @('PowerPoint')
Assert-Defaults '첫 설치' @{ '.pdf' = 'NVkit.pdf'; '.hwp' = 'NVkit.hwp'; '.hwpx' = 'NVkit.hwpx'; '.show' = 'NVkit.show'; '.docx' = ''; '.xlsx' = ''; '.jpg' = '' }
"물은 것: $asked"
if ($labels -notmatch 'PDF \(\.pdf\) - Windows가 한 번 더 물음' -or $labels -notmatch 'PowerPoint \(\.pptx\) - Windows 설정에서') { throw "막힌 종류의 안내가 다름: $labels" }
if ($asked -notmatch 'PowerPoint') { throw '이미 기본 앱이 있는 형식을 알리지 않음' }
$pdf = (Get-ItemProperty "$choices/.pdf/UserChoice" -ErrorAction Ignore).ProgId
"앱 선택 창 $($chosen)번, PDF 기본 앱 $pdf"
if ($chosen -ne 1 -or $pdf -ne 'NVkit.pdf' -or $asked -match 'PDF') { throw '설치하는 자리에서 PDF 의 기본 앱을 정하지 못함' }
if ($asked -match '한글|한쇼') { throw '바로 정한 형식도 Windows 설정에서 고르라고 함' }
if ((Get-ItemProperty "$choices/.pptx/UserChoice").ProgId -ne 'Other.Pptx') { throw '사용자가 고른 기본 앱을 건드림' }
Remove-Item "$choices/.pptx/UserChoice" -Recurse

# 옛 판이 있으면 설치 프로그램이 그것을 먼저 지운다. 그래도 전에 고른 것이 남아야 한다.
Set-ItemProperty 'HKCU:/Software/Microsoft/Windows/CurrentVersion/Uninstall/N-Vkit' DisplayVersion '0.1.0'
Install '2-update' 'PDF 한글 한쇼 PowerPoint' @('한쇼', 'PowerPoint')
Assert-Defaults '다시 설치' @{ '.pdf' = 'NVkit.pdf'; '.hwp' = 'NVkit.hwp'; '.show' = 'Other.Show'; '.pptx' = '' }
if ((Get-ItemProperty 'HKCU:/Software/N-Vkit').DefaultKinds -ne 'pdf hwp') { throw '고른 것을 기억하지 않음' }

# 다른 프로그램이 가져간 종류는 말없이 되찾지 않는다. /P 는 고르는 화면 없이 진행 상황만 보이는 설치다.
Set-Item 'HKCU:/Software/Classes/.hwp' 'Other.Show'
$process = Start-Process $Setup -ArgumentList '/P' -PassThru
if (-not $process.WaitForExit(180000)) {
  Save-Screen '3-auto-stuck'
  Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -eq $process.Id -or $_.ParentProcessId -eq $process.Id -or $_.Name -match 'n-vkit|setup|OpenWith' } | ForEach-Object { "남은 프로세스: $($_.ProcessId) ← $($_.ParentProcessId) $($_.CommandLine)" }
  Stop-Process $process
  throw '자동 업데이트가 3분 안에 끝나지 않음'
}
Assert-Defaults '자동 업데이트' @{ '.pdf' = 'NVkit.pdf'; '.hwp' = 'Other.Show'; '.show' = 'Other.Show' }
Set-Item 'HKCU:/Software/Classes/.hwp' 'NVkit.hwp'
