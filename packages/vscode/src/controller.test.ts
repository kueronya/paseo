import { createServer } from "node:http";
import { expect, test } from "vitest";
import { PaseoController } from "./controller";
import { ViewStateStore } from "./view-state";

test("a window without a Paseo workspace opens the workspace overview", () => {
  const controller = new PaseoController(
    new ViewStateStore({ get: () => undefined, update: async () => {} }),
    {
      directory: () => null,
      rememberedWorkspace: () => null,
      rememberWorkspace: async () => {},
      changed: () => {},
      log: () => {},
      attention: () => {},
    },
  );
  expect(controller.snapshot().page).toBe("workspaces");
  controller.page = "new-workspace";
  expect(controller.snapshot().page).toBe("new-workspace");
});

test("a refused connection ends the pending action with an actionable error", async () => {
  const server = createServer((_request, response) => {
    response.writeHead(503);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP test server");
  const controller = new PaseoController(
    new ViewStateStore({ get: () => undefined, update: async () => {} }),
    {
      directory: () => null,
      rememberedWorkspace: () => null,
      rememberWorkspace: async () => {},
      changed: () => {},
      log: () => {},
      attention: () => {},
    },
  );
  try {
    await controller.perform("Connecting", () =>
      controller.connect({ url: `ws://127.0.0.1:${address.port}/ws`, version: "0.9.2" }),
    );
    expect(controller.snapshot().connection).toBe("disconnected");
    expect(controller.snapshot().pending).toBeNull();
    expect(controller.snapshot().error).toBe(
      "Could not connect to the Paseo daemon. Check its address and password, or start the service, then retry.",
    );
  } finally {
    await controller.disconnect();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }
}, 15_000);
