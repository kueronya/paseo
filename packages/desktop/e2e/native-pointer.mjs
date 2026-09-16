import { execFileSync } from "node:child_process";

/** OS input is required when the application reads screen.getCursorScreenPoint(). */
export function nativePointer(point, button, display) {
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
      Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class PaseoTestPointer {
        [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
        [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
        [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
      }';
      [void][PaseoTestPointer]::SetThreadDpiAwarenessContext([IntPtr]::new(-4));
      [void][PaseoTestPointer]::SetCursorPos(${x}, ${y});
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
