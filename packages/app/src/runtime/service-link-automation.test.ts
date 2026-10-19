import { describe, expect, it } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createServiceLinkAutomation } from "./service-link-automation";

function setup() {
  type PendingLink = Awaited<ReturnType<DaemonClient["getPendingServiceLinks"]>>["links"][number];
  const link: PendingLink = {
    workspaceId: "workspace",
    key: "admin",
    label: "Admin",
    path: "/admin",
    script: {
      scriptName: "web",
      type: "service",
      hostname: "web.localhost",
      port: 3000,
      proxyUrl: "http://web.localhost",
      lifecycle: "running",
      health: "healthy",
      exitCode: null,
      terminalId: "terminal",
    },
  };
  const actions: string[] = [];
  const errors: unknown[] = [];
  const opened: string[] = [];
  let fail = false;
  let claimAccepted = true;
  let completed = false;
  const client: Pick<DaemonClient, "getPendingServiceLinks" | "updateServiceLink"> = {
    getPendingServiceLinks: async () => ({
      requestId: "list",
      links: completed ? [] : [link],
      error: null,
    }),
    updateServiceLink: async (input) => {
      actions.push(input.action);
      if (input.action === "complete") completed = true;
      return { requestId: "update", accepted: claimAccepted, error: null };
    },
  };
  const automation = createServiceLinkAutomation({
    client,
    resolveUrl: () => "http://web.localhost/admin",
    createToken: () => "token",
    open: async (_link, url) => {
      if (fail) throw new Error("Cannot open browser");
      opened.push(url);
    },
    onError: (error) => errors.push(error),
  });
  return {
    automation,
    actions,
    errors,
    opened,
    setFail: (value: boolean) => {
      fail = value;
    },
    rejectClaim: () => {
      claimAccepted = false;
    },
  };
}

describe("automatic service link delivery", () => {
  it("claims before opening and acknowledges only after successful delivery", async () => {
    const context = setup();
    await context.automation.run();
    await context.automation.run();
    expect(context.opened).toEqual(["http://web.localhost/admin"]);
    expect(context.actions).toEqual(["claim", "complete"]);
    expect(context.errors).toEqual([]);
  });

  it("releases a failed open and delivers it on the next attempt", async () => {
    const context = setup();
    context.setFail(true);
    await context.automation.run();
    expect(context.opened).toEqual([]);
    expect(context.actions).toEqual(["claim", "release"]);
    expect(context.errors).toEqual([new Error("Cannot open browser")]);
    context.setFail(false);
    await context.automation.run();
    expect(context.opened).toEqual(["http://web.localhost/admin"]);
    expect(context.actions).toEqual(["claim", "release", "claim", "complete"]);
  });

  it("does not open a link claimed by another client", async () => {
    const context = setup();
    context.rejectClaim();
    await context.automation.run();
    expect(context.opened).toEqual([]);
    expect(context.actions).toEqual(["claim"]);
  });

  it("serializes concurrent checks and stops delivery when the client disconnects", async () => {
    const context = setup();
    await Promise.all([context.automation.run(), context.automation.run()]);
    expect(context.opened).toEqual(["http://web.localhost/admin"]);
    context.automation.stop();
    await context.automation.run();
    expect(context.actions).toEqual(["claim", "complete"]);
  });
});
