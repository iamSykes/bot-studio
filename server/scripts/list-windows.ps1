# Lists visible top-level windows as JSON. Read-only.
# With -Watch <process id> it prints a fresh list every 2 seconds until that process ends.
param([int]$Watch = 0)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -ReferencedAssemblies System.Drawing @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public class StudioWindows {
  public struct RECT { public int L, T, R, B; }
  public class Info { public string hwnd; public string title; public uint pid; public int x, y, w, h, monitor, mw, mh; public bool minimized; }
  delegate bool WinProc(IntPtr h, IntPtr p);
  delegate bool MonProc(IntPtr m, IntPtr dc, ref RECT r, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(WinProc f, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, MonProc f, IntPtr p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint f);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int n);
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmGetInt(IntPtr h, int a, out int v, int n);
  public static List<Info> All() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch {}
    var mons = new List<IntPtr>(); var rects = new List<RECT>();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate(IntPtr m, IntPtr dc, ref RECT r, IntPtr p) { mons.Add(m); rects.Add(r); return true; }, IntPtr.Zero);
    var list = new List<Info>();
    EnumWindows(delegate(IntPtr h, IntPtr p) {
      if (!IsWindowVisible(h)) return true;
      int cloaked; if (DwmGetInt(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
      var sb = new StringBuilder(512); GetWindowText(h, sb, 512);
      if (sb.Length == 0) return true;
      RECT r; if (DwmGetWindowAttribute(h, 9, out r, 16) != 0) return true;
      bool min = IsIconic(h);
      if (!min && (r.R - r.L < 120 || r.B - r.T < 90)) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      int mi = Math.Max(0, mons.IndexOf(MonitorFromWindow(h, 2)));
      list.Add(new Info { hwnd = h.ToInt64().ToString(), title = sb.ToString(), pid = pid, x = r.L - rects[mi].L, y = r.T - rects[mi].T, w = r.R - r.L, h = r.B - r.T, monitor = mi, mw = rects[mi].R - rects[mi].L, mh = rects[mi].B - rects[mi].T, minimized = min });
      return true;
    }, IntPtr.Zero);
    return list;
  }
}
'@
# Command lines tell which project a game belongs to. Only games and 3D tools are asked, once each.
$commands = @{}
function Read-Command($id, $name) {
  if ($name -notmatch '^(RobloxStudio|javaw?$|blender)') { return '' }
  if (-not $commands.ContainsKey($id)) {
    try { $commands[$id] = [string](Get-CimInstance Win32_Process -Filter "ProcessId=$id" -Property CommandLine).CommandLine } catch { $commands[$id] = '' }
  }
  return $commands[$id]
}
function Write-Windows {
$names = @{}
Get-Process | ForEach-Object { $names[[uint32]$_.Id] = $_.ProcessName }
foreach ($id in @($commands.Keys)) { if (-not $names.ContainsKey($id)) { $commands.Remove($id) } }
$out = @([StudioWindows]::All() | ForEach-Object {
  [pscustomobject]@{ command = [string](Read-Command $_.pid $names[$_.pid]); hwnd = $_.hwnd; title = $_.title; process = [string]$names[$_.pid]; x = $_.x; y = $_.y; width = $_.w; height = $_.h; monitor = $_.monitor; monitorWidth = $_.mw; monitorHeight = $_.mh; minimized = $_.minimized }
})
[Console]::Out.WriteLine((ConvertTo-Json -InputObject $out -Compress))
}
Write-Windows
while ($Watch -and (Get-Process -Id $Watch -ErrorAction SilentlyContinue)) { Start-Sleep -Seconds 2; Write-Windows }
