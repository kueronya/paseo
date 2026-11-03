import React, { act, useSyncExternalStore, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import {
  QueuedPromptList,
  type QueuedPromptAction,
  type QueuedPromptPresentation,
} from "./prompt-queue";

interface QueuePort {
  actions: QueuedPromptAction[];
  snapshot(): QueuedPromptPresentation[];
  subscribe(listener: () => void): () => void;
  mutate(action: QueuedPromptAction): Promise<void>;
}

function createQueuePort(initialMessages?: QueuedPromptPresentation[]): QueuePort {
  let messages: QueuedPromptPresentation[] = initialMessages ?? [
    { id: "first", text: "First guidance", status: "queued", error: null },
    { id: "second", text: "Second guidance", status: "queued", error: null },
  ];
  const listeners = new Set<() => void>();
  const actions: QueuedPromptAction[] = [];
  return {
    actions,
    snapshot: () => messages,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async mutate(action) {
      actions.push(action);
      const index = messages.findIndex((message) => message.id === action.messageId);
      if (index < 0) throw new Error("Message is no longer queued");
      const next = messages.slice();
      const message = next[index]!;
      if (action.kind === "send" || action.kind === "remove") next.splice(index, 1);
      if (action.kind === "edit") next[index] = { ...message, text: action.text };
      if (action.kind === "move") {
        const destination = index + (action.direction === "up" ? -1 : 1);
        if (destination >= 0 && destination < next.length) {
          next[index] = next[destination]!;
          next[destination] = message;
        }
      }
      messages = next;
      for (const listener of listeners) listener();
    },
  };
}

function QueueHarness({ port, isActive }: { port: QueuePort; isActive?: boolean }) {
  const messages = useSyncExternalStore(port.subscribe, port.snapshot);
  return (
    <I18nextProvider i18n={i18n}>
      <QueuedPromptList messages={messages} onAction={port.mutate} isActive={isActive} />
    </I18nextProvider>
  );
}

interface MountedQueue {
  root: Root;
  container: HTMLDivElement;
}
const mounted: MountedQueue[] = [];

beforeEach(async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("en");
});

function mount(node: ReactNode): HTMLDivElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(node));
  mounted.push({ root, container });
  return container;
}

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
  vi.unstubAllGlobals();
});

function queueRow(id: string): HTMLElement {
  const element = document.querySelector(`[data-testid="queued-message-${id}"]`);
  if (!(element instanceof HTMLElement)) throw new Error(`Missing queued row ${id}`);
  return element;
}

function actionByText(text: string, scope: ParentNode = document): HTMLElement {
  const candidates = scope.querySelectorAll('[role="button"], [role="menuitem"], button');
  const element = Array.from(candidates).find((candidate) => candidate.textContent === text);
  if (!(element instanceof HTMLElement)) throw new Error(`Missing action ${text}`);
  return element;
}

function actionByLabel(label: string, scope: ParentNode = document): HTMLElement {
  const element = scope.querySelector(`[aria-label="${label}"]`);
  if (!(element instanceof HTMLElement)) throw new Error(`Missing action ${label}`);
  return element;
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => element.click());
}

async function openActions(id: string): Promise<void> {
  const trigger = queueRow(id).querySelector('[aria-label="Queued message actions"]');
  if (!(trigger instanceof HTMLElement)) throw new Error("Missing queue actions menu");
  await click(trigger);
}

function typeText(input: HTMLTextAreaElement, text: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  if (!setter) throw new Error("Textarea value setter is unavailable");
  setter.call(input, text);
  input.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
}

describe("queued prompt controls in the browser", () => {
  it("dispatches explicit steer and interrupt intents from their respective controls", async () => {
    const port = createQueuePort();
    mount(<QueueHarness port={port} />);
    await click(actionByText(i18n.t("composer.queue.steerNow"), queueRow("first")));
    expect(port.actions).toEqual([{ kind: "send", messageId: "first", behavior: "steer" }]);
    expect(document.querySelector('[data-testid="queued-message-first"]')).toBeNull();
    await openActions("second");
    await click(actionByText("Interrupt and send"));
    expect(port.actions[1]).toEqual({ kind: "send", messageId: "second", behavior: "interrupt" });
    expect(port.snapshot()).toEqual([]);
  });

  it("edits in place, moves both ways and deletes from its direct row control", async () => {
    const port = createQueuePort();
    mount(<QueueHarness port={port} />);
    await openActions("second");
    await click(actionByText("Move up"));
    expect(port.snapshot().map((message) => message.id)).toEqual(["second", "first"]);
    await openActions("second");
    await click(actionByText("Move down"));
    expect(port.snapshot().map((message) => message.id)).toEqual(["first", "second"]);
    await openActions("first");
    await click(actionByText(i18n.t("composer.queue.edit")));
    const input = queueRow("first").querySelector("textarea");
    if (!(input instanceof HTMLTextAreaElement))
      throw new Error("Inline queue editor did not open");
    act(() => typeText(input, "Updated steering guidance"));
    await click(actionByText("Save", queueRow("first")));
    expect(port.snapshot()[0]?.text).toBe("Updated steering guidance");
    expect(queueRow("first").querySelector("textarea")).toBeNull();
    await click(actionByLabel(i18n.t("composer.queue.delete"), queueRow("first")));
    expect(port.snapshot().map((message) => message.id)).toEqual(["second"]);
    expect(port.actions.map((action) => action.kind)).toEqual(["move", "move", "edit", "remove"]);
  });

  it("keeps an edited message and visible error after a failed save, then allows retry", async () => {
    const port = createQueuePort();
    const mutate = port.mutate;
    let rejectSave: (error: Error) => void = () => {
      throw new Error("Save has not started");
    };
    const firstSave = new Promise<void>((_resolve, reject) => {
      rejectSave = reject;
    });
    let attempts = 0;
    port.mutate = async (action) => {
      attempts += 1;
      if (attempts === 1) await firstSave;
      await mutate(action);
    };
    mount(<QueueHarness port={port} />);
    await openActions("first");
    await click(actionByText(i18n.t("composer.queue.edit")));
    const input = queueRow("first").querySelector("textarea");
    if (!(input instanceof HTMLTextAreaElement)) throw new Error("Missing queue editor");
    act(() => typeText(input, "Keep this revision"));
    await click(actionByText("Save", queueRow("first")));
    expect(input.readOnly).toBe(true);
    expect(actionByText("Save", queueRow("first")).getAttribute("aria-disabled")).toBe("true");
    await click(actionByText("Save", queueRow("first")));
    expect(attempts).toBe(1);
    await act(async () => rejectSave(new Error("Host disconnected. Retry when connected.")));
    expect(queueRow("first").textContent).toContain("Host disconnected. Retry when connected.");
    expect(input.value).toBe("Keep this revision");
    expect(input.readOnly).toBe(false);
    await click(actionByText("Save", queueRow("first")));
    expect(attempts).toBe(2);
    expect(port.snapshot()[0]?.text).toBe("Keep this revision");
    expect(queueRow("first").textContent).not.toContain("Host disconnected");
  });

  it("locks dispatching messages and lets users remove failed delivery without resending", async () => {
    const port = createQueuePort([
      { id: "sending", text: "Already sending", status: "dispatching", error: null },
      {
        id: "failed",
        text: "Delivery uncertain",
        status: "failed",
        error: "Check the conversation before sending again.",
      },
    ]);
    mount(<QueueHarness port={port} />);
    for (const id of ["sending", "failed"]) {
      const steer = actionByText(i18n.t("composer.queue.steerNow"), queueRow(id));
      expect(steer.getAttribute("aria-disabled")).toBe("true");
      await click(steer);
    }
    const lockedDelete = actionByLabel(i18n.t("composer.queue.delete"), queueRow("sending"));
    expect(lockedDelete.getAttribute("aria-disabled")).toBe("true");
    await click(lockedDelete);
    expect(port.actions).toEqual([]);
    expect(queueRow("failed").textContent).toContain(
      "Check the conversation before sending again.",
    );
    await click(actionByLabel(i18n.t("composer.queue.delete"), queueRow("failed")));
    expect(port.actions).toEqual([{ kind: "remove", messageId: "failed" }]);
    expect(port.snapshot().map((message) => message.id)).toEqual(["sending"]);
  });

  it("keeps a full queue bounded and scrolls to its final message", async () => {
    const port = createQueuePort(
      Array.from({ length: 64 }, (_, index) => ({
        id: String(index),
        text: `Queued message ${index}`,
        status: "queued",
        error: null,
      })),
    );
    mount(<QueueHarness port={port} />);
    const list = document.querySelector('[data-testid="queued-message-list"]');
    if (!(list instanceof HTMLElement)) throw new Error("Missing queue list");
    expect(list.clientHeight).toBeLessThanOrEqual(160);
    expect(list.clientHeight).toBeGreaterThan(0);
    expect(list.scrollHeight).toBeGreaterThan(list.clientHeight);
    list.scrollTop = list.scrollHeight;
    expect(queueRow("63").getBoundingClientRect().bottom).toBeLessThanOrEqual(
      list.getBoundingClientRect().bottom,
    );
    await click(actionByLabel(i18n.t("composer.queue.delete"), queueRow("63")));
    expect(port.snapshot()).toHaveLength(63);
    expect(document.querySelector('[data-testid="queued-message-63"]')).toBeNull();
  });

  it("closes its menu when the composer becomes inactive and does not reopen on return", async () => {
    const port = createQueuePort();
    mount(<QueueHarness port={port} isActive />);
    await openActions("first");
    expect(document.querySelector('[role="menuitem"]')).not.toBeNull();
    const root = mounted.at(-1)!.root;
    act(() => root.render(<QueueHarness port={port} isActive={false} />));
    expect(document.querySelector('[role="menuitem"]')).toBeNull();
    act(() => root.render(<QueueHarness port={port} isActive />));
    expect(document.querySelector('[role="menuitem"]')).toBeNull();
    await openActions("first");
    expect(document.querySelector('[role="menuitem"]')).not.toBeNull();
  });
});
