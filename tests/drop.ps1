# 파일 하나를 끌어 프로그램 창(여럿이면 제목이 Title 인 창)에 놓는다. 마우스를 실제로 움직이므로 CI 에서만 쓴다.
param([Parameter(Mandatory)][string]$File, [Parameter(Mandatory)][string]$Process, [string]$Title)
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Windows.Forms.Primitives, System.Drawing, System.Drawing.Primitives, System.ComponentModel.Primitives, System.Threading.Thread, System.Collections.Specialized, System.Private.Windows.Core, System.Runtime, System.Runtime.InteropServices -TypeDefinition @'
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
public static class Dragger {
  [StructLayout(LayoutKind.Sequential)] struct Box { public int L, T, R, B; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string kind, string title);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr w, out Box b);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr w, ref Point p);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr w, uint kind);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int x, int y, uint data, UIntPtr extra);
  public static string Run(string file, IntPtr window) {
    SetProcessDPIAware();
    // 창이 화면보다 크거나 삐져나와 있으면 보이는 곳의 한가운데에 놓는다.
    Box box; GetClientRect(window, out box);
    var corner = new Point(0, 0);
    ClientToScreen(window, ref corner);
    var seen = Rectangle.Intersect(new Rectangle(corner, new Size(box.R, box.B)), Screen.PrimaryScreen.WorkingArea);
    var to = new Point(seen.X + seen.Width / 2, seen.Y + seen.Height / 2);
    var there = GetAncestor(WindowFromPoint(to), 2);
    if (there != window) throw new Exception("놓을 자리(" + to + ")에 다른 창이 있음: " + there + ", 창의 보이는 곳 " + seen);
    var result = DragDropEffects.None;
    var form = new Form { FormBorderStyle = FormBorderStyle.None, StartPosition = FormStartPosition.Manual, Location = new Point(0, 0), Size = new Size(60, 60), TopMost = true, ShowInTaskbar = false };
    form.MouseDown += (s, e) => {
      var data = new DataObject(DataFormats.FileDrop, new[] { file });
      result = form.DoDragDrop(data, DragDropEffects.Copy | DragDropEffects.Move | DragDropEffects.Link);
      form.Close();
    };
    form.Shown += (s, e) => new Thread(() => {
      SetCursorPos(30, 30); Thread.Sleep(300);
      mouse_event(2, 0, 0, 0, UIntPtr.Zero); Thread.Sleep(300);
      for (var i = 1; i <= 30; i++) {
        SetCursorPos(30 + (to.X - 30) * i / 30, 30 + (to.Y - 30) * i / 30);
        mouse_event(1, 0, 0, 0, UIntPtr.Zero);
        Thread.Sleep(25);
      }
      Thread.Sleep(500);
      mouse_event(4, 0, 0, 0, UIntPtr.Zero);
    }) { IsBackground = true }.Start();
    Application.Run(form);
    return result.ToString();
  }
}
'@
$window = (Get-Process $Process | Where-Object MainWindowHandle -ne 0 | Select-Object -First 1).MainWindowHandle
if ($Title) { $window = [Dragger]::FindWindow([NullString]::Value, $Title) }
if (-not $window -or $window -eq [IntPtr]::Zero) { throw "창이 없음: $Process $Title" }
[Dragger]::Run((Resolve-Path -LiteralPath $File), $window)
