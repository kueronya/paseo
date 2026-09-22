import { execFileSync } from "node:child_process";

/** Native Z-order, front to back. Used by the Windows workspace activation regression. */
export function nativeWindowOrder() {
  const output = execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `
    Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class PaseoTestWindowStack {
      [DllImport("user32.dll")] public static extern IntPtr GetTopWindow(IntPtr parent);
      [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr window, uint command);
    }';
    $ordered = @();
    for ($window = [PaseoTestWindowStack]::GetTopWindow([IntPtr]::Zero); $window -ne [IntPtr]::Zero; $window = [PaseoTestWindowStack]::GetWindow($window, 2)) {
      $ordered += $window.ToInt64().ToString();
    }
    ConvertTo-Json -InputObject $ordered -Compress;
  `,
    ],
    { windowsHide: true, encoding: "utf8" },
  );
  return JSON.parse(output);
}

/** OS input is required when the application reads screen.getCursorScreenPoint(). */
export function nativePointer(point, button, display, expectedWindowHandle) {
  const x = Math.round(point.x);
  const y = Math.round(point.y);
  if (process.platform === "win32") {
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `
      $ErrorActionPreference = 'Stop';
      Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class PaseoTestPointer {
        [StructLayout(LayoutKind.Sequential)] public struct POINT { public int x; public int y; }
        [DllImport("user32.dll", SetLastError=true)] public static extern bool SetCursorPos(int x, int y);
        [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT point);
        [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr window, uint flags);
        [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
        [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
      }';
      [void][PaseoTestPointer]::SetThreadDpiAwarenessContext([IntPtr]::new(-4));
      if (-not [PaseoTestPointer]::SetCursorPos(${x}, ${y})) {
        throw "Native pointer movement failed (Win32 error $([Runtime.InteropServices.Marshal]::GetLastWin32Error())). Check that the desktop is unlocked.";
      }
      ${
        button === "down"
          ? `
      $point = [PaseoTestPointer+POINT]::new();
      $point.x = ${x}; $point.y = ${y};
      $hit = [PaseoTestPointer]::GetAncestor([PaseoTestPointer]::WindowFromPoint($point), 2);
      if ($hit.ToInt64() -ne ${BigInt(expectedWindowHandle)}) {
        throw "Native drag source is covered by another window. Expected HWND ${BigInt(expectedWindowHandle)}, found $($hit.ToInt64()).";
      }
      `
          : ""
      }
      ${button ? `[PaseoTestPointer]::mouse_event(${button === "down" ? 2 : 4}, 0, 0, 0, [UIntPtr]::Zero);` : ""}
    `,
      ],
      { windowsHide: true, stdio: "pipe", encoding: "utf8" },
    );
    return;
  }
  if (process.platform === "darwin") {
    const eventType =
      { down: "$.kCGEventLeftMouseDown", up: "$.kCGEventLeftMouseUp" }[button] ??
      "($.CGEventSourceButtonState(0, 0) ? $.kCGEventLeftMouseDragged : $.kCGEventMouseMoved)";
    execFileSync("osascript", [
      "-l",
      "JavaScript",
      "-e",
      `
      ObjC.import('CoreGraphics');
      const type = ${eventType};
      $.CGEventPost(0, $.CGEventCreateMouseEvent(null, type, { x: ${x}, y: ${y} }, 0));
    `,
    ]);
    return;
  }
  execFileSync(
    "xdotool",
    ["mousemove", "--sync", String(x), String(y), ...(button ? [`mouse${button}`, "1"] : [])],
    { env: { ...process.env, DISPLAY: display } },
  );
}
