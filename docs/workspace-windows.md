# Workspace windows

Electron companion windows reuse numbered containers across workspaces. Keep their layouts keyed
by workspace, and their geometry keyed by container. Do not start another daemon or
restart an agent or terminal to move its tab. Each renderer connects to the same daemon sessions.

The primary window controls workspace selection. Companions show ordinary panes without the global
sidebar. The workspace header's New window button opens an empty companion tied to that workspace.
Closing a companion hides it; the pane menu can show it again. Activating a workspace raises its
windows from newest to oldest, with the main window last, so the first window on each screen stays
above the others. In Settings → General → Companion windows, you can enable raising companions
when Paseo gains focus. It defaults off, including for existing installations. When enabled,
refocusing the main window raises its visible companions in the same order, keeping keyboard
focus in the main window and leaving hidden or minimized companions alone.
Layout membership changes do not reorder already-visible windows. Raising the group uses inactive
window APIs; an explicit new window, tab move, or reveal focuses its destination.
Window placement and stacking remain subject to the desktop compositor, particularly on Wayland.

Build the initial companion route in the app with its canonical route helper. Workspace ids can
still have legacy path shapes; URL-encoding an id directly does not implement the router's encoding.

## Shared state

The layout tree owns each pane's window id. Its `workspace-windows` group is bookkeeping and does
not consume a user split level. Renderers project the tree for their window. Keep pane focus per
window, and keep menu/dialog focus-restoration tokens local to their renderer.

Layout, composer drafts, workspace attachments, and browser records synchronize through the Electron main process. The
broker accepts revisions atomically. Replay the whole synchronous store action after a conflict,
including reads before `set`; replaying only the final setter can overwrite another window's edit.
Do not put irreversible side effects inside those synchronous store actions.

Shared snapshots must compare independently of object property order. Schema parsing and layout
normalization produce different key orders for identical layouts; treating those as edits makes
renderers exchange revisions indefinitely and can hit React's maximum update depth.

The existing Zustand persistence owns durable snapshots, migrations, and temporary-tab stripping.
The broker starts from the first hydrated renderer and holds session state in memory. Additional
renderers receive that state after hydration. Do not add another durable copy in the main process.
Workspace attachments remain transient; connect them immediately so browser annotations and their
removal reach chats and browser markers in other windows.

## Moving content

Open the destination before removing a source tab. Flush staged composer text before publishing
the new layout. An editable file waits for writes already in flight, pauses further saves, and
supplies its latest buffer and disk baseline immediately before the move. Resume the source if the
move fails; the destination resumes autosave after adopting the buffer. A workspace change or
source-editor disposal cancels the handover.

Browser guests belong to their renderer's `<webview>`. Moving one reloads its URL in the shared
browser profile; page input and navigation history cannot be transferred. Ask before that reload
unless the user has confirmed a move with Don't ask again checked. Cancelling never remembers that
choice. Keep this opt-out until the browser surface can preserve a guest across host windows. A
modified plugin panel needs a transfer hook or must be saved before moving.

Dragging outside the source viewport detaches a tab. The main process uses the native cursor's
screen position for hit testing and placement so mixed-DPI monitors do not scale it twice. Convert
to the destination's content coordinates and zoom before asking that renderer for its tab or pane
insertion preview. Recheck on release; an earlier hover reply must never choose the final drop.
Keep hover state transient and outside the persisted layout broker.

A click-through window beside the cursor indicates a new window, a valid move, or an invalid drop.
Electron's native file-drag API cannot represent a workspace tab without publishing a file to the
desktop. The feedback window must not take focus or accept input. Destroy it and clear destination
previews on release, cancellation, source navigation, or workspace change. Moving a whole pane and
showing closed companion windows are also available from the pane menu.

## Verification

Use the existing desktop browser E2E runner with `PASEO_DESKTOP_WORKSPACE_WINDOWS_ONLY=1` for the
companion journey. It starts an isolated daemon and Electron profile and exercises three windows,
moving tabs and panes between them, insertion previews, desktop drag feedback and cancellation,
dragging a tab outside, workspace switching without stealing focus, refocusing the main window
above a covering window with the setting enabled and disabled, saving the preference across reload,
and reopening a hidden companion. Native-input checks need unobstructed desktop windows: CDP focus and screenshots can
succeed while another application covers the drag source. The runner temporarily raises its test
windows and checks the Windows hit target before pressing the mouse button. Inspect native window
visibility too; the debugger can report a hidden renderer's page as visible.

Layout and editor regressions live in their existing app suites; the shared-store test forces a
competing renderer write to verify that neither action is lost.
