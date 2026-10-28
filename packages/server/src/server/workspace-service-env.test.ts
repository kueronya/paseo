import { describe, expect, it } from "vitest";

import { buildWorkspaceServiceEnv, normalizeServiceEnvName } from "./workspace-service-env.js";

describe("normalizeServiceEnvName", () => {
  it("normalizes punctuation and spaces to stable env names", () => {
    expect(normalizeServiceEnvName("app-server")).toBe("APP_SERVER");
    expect(normalizeServiceEnvName("app.server")).toBe("APP_SERVER");
    expect(normalizeServiceEnvName("app server")).toBe("APP_SERVER");
  });

  it("trims leading and trailing separators", () => {
    expect(normalizeServiceEnvName("  app server  ")).toBe("APP_SERVER");
  });
});

describe("buildWorkspaceServiceEnv", () => {
  it("uses workspace identity for public self and peer URLs", () => {
    const env = buildWorkspaceServiceEnv({
      workspaceId: "wks_243456e606a599cf",
      scriptName: "payload",
      projectSlug: "secret-santa",
      daemonPort: 6767,
      daemonListenHost: "100.112.133.32",
      serviceProxyPublicBaseUrl: "http://100-112-133-32.sslip.io:6768",
      peers: [
        { scriptName: "payload", port: 43681 },
        { scriptName: "worker", port: 43682 },
      ],
    });

    expect(env.PASEO_URL).toBe(
      "http://payload--wks-243456e606a599cf--secret-santa.100-112-133-32.sslip.io:6768",
    );
    expect(env.PASEO_SERVICE_PAYLOAD_URL).toBe(env.PASEO_URL);
    expect(env.PASEO_SERVICE_WORKER_URL).toBe(
      "http://worker--wks-243456e606a599cf--secret-santa.100-112-133-32.sslip.io:6768",
    );
  });

  it("uses loopback host binding when daemon listen host is loopback or absent", () => {
    expect(
      buildWorkspaceServiceEnv({
        scriptName: "daemon",
        projectSlug: "paseo",
        workspaceId: "workspace-a",
        daemonPort: 6767,
        daemonListenHost: null,
        peers: [{ scriptName: "daemon", port: 5173 }],
      }).HOST,
    ).toBe("127.0.0.1");

    expect(
      buildWorkspaceServiceEnv({
        scriptName: "daemon",
        projectSlug: "paseo",
        workspaceId: "workspace-a",
        daemonPort: 6767,
        daemonListenHost: "localhost",
        peers: [{ scriptName: "daemon", port: 5173 }],
      }).HOST,
    ).toBe("127.0.0.1");
  });

  it("uses network host binding when daemon listen host is non-loopback", () => {
    expect(
      buildWorkspaceServiceEnv({
        scriptName: "daemon",
        projectSlug: "paseo",
        workspaceId: "workspace-a",
        daemonPort: 6767,
        daemonListenHost: "100.64.0.20",
        peers: [{ scriptName: "daemon", port: 5173 }],
      }).HOST,
    ).toBe("0.0.0.0");
  });

  it("builds workspace self and service URLs", () => {
    expect(
      buildWorkspaceServiceEnv({
        scriptName: "daemon",
        projectSlug: "paseo",
        workspaceId: "workspace-a",
        daemonPort: 6767,
        daemonListenHost: null,
        peers: [{ scriptName: "daemon", port: 5173 }],
      }),
    ).toEqual({
      HOST: "127.0.0.1",
      PASEO_PORT: "5173",
      PASEO_URL: "http://daemon--workspace-a--paseo.localhost:6767",
      PASEO_SERVICE_DAEMON_PORT: "5173",
      PASEO_SERVICE_DAEMON_URL: "http://daemon--workspace-a--paseo.localhost:6767",
    });
  });

  it("isolates service URLs for a different workspace", () => {
    expect(
      buildWorkspaceServiceEnv({
        scriptName: "daemon",
        projectSlug: "paseo",
        workspaceId: "workspace-b",
        daemonPort: 6767,
        daemonListenHost: null,
        peers: [{ scriptName: "daemon", port: 5173 }],
      }),
    ).toEqual({
      HOST: "127.0.0.1",
      PASEO_PORT: "5173",
      PASEO_URL: "http://daemon--workspace-b--paseo.localhost:6767",
      PASEO_SERVICE_DAEMON_PORT: "5173",
      PASEO_SERVICE_DAEMON_URL: "http://daemon--workspace-b--paseo.localhost:6767",
    });
  });

  it("omits PORT while keeping PASEO_PORT", () => {
    const env = buildWorkspaceServiceEnv({
      scriptName: "daemon",
      projectSlug: "paseo",
      workspaceId: "workspace-a",
      daemonPort: 6767,
      daemonListenHost: null,
      peers: [{ scriptName: "daemon", port: 5173 }],
    });

    expect(env.PASEO_PORT).toBe("5173");
    expect(env).not.toHaveProperty("PORT");
  });

  it("omits URL variables when daemon port is absent while keeping port aliases", () => {
    expect(
      buildWorkspaceServiceEnv({
        scriptName: "daemon",
        projectSlug: "paseo",
        workspaceId: "workspace-a",
        daemonPort: null,
        daemonListenHost: null,
        peers: [{ scriptName: "daemon", port: 5173 }],
      }),
    ).toEqual({
      HOST: "127.0.0.1",
      PASEO_PORT: "5173",
      PASEO_SERVICE_DAEMON_PORT: "5173",
    });
  });

  it("adds peer service ports and URLs", () => {
    expect(
      buildWorkspaceServiceEnv({
        scriptName: "web",
        projectSlug: "paseo",
        workspaceId: "workspace-b",
        daemonPort: 6767,
        daemonListenHost: null,
        peers: [
          { scriptName: "api", port: 4000 },
          { scriptName: "web", port: 5173 },
        ],
      }),
    ).toEqual({
      HOST: "127.0.0.1",
      PASEO_PORT: "5173",
      PASEO_URL: "http://web--workspace-b--paseo.localhost:6767",
      PASEO_SERVICE_API_PORT: "4000",
      PASEO_SERVICE_API_URL: "http://api--workspace-b--paseo.localhost:6767",
      PASEO_SERVICE_WEB_PORT: "5173",
      PASEO_SERVICE_WEB_URL: "http://web--workspace-b--paseo.localhost:6767",
    });
  });

  it("uses public service URLs when a public base URL is configured", () => {
    expect(
      buildWorkspaceServiceEnv({
        scriptName: "web",
        projectSlug: "paseo",
        workspaceId: "workspace-b",
        daemonPort: 6767,
        daemonListenHost: null,
        serviceProxyPublicBaseUrl: "https://services.example.com",
        peers: [
          { scriptName: "api", port: 4000 },
          { scriptName: "web", port: 5173 },
        ],
      }),
    ).toMatchObject({
      PASEO_URL: "https://web--workspace-b--paseo.services.example.com",
      PASEO_SERVICE_API_URL: "https://api--workspace-b--paseo.services.example.com",
      PASEO_SERVICE_WEB_URL: "https://web--workspace-b--paseo.services.example.com",
    });
  });

  it("throws when normalized peer env names collide", () => {
    expect(() =>
      buildWorkspaceServiceEnv({
        scriptName: "app-server",
        projectSlug: "paseo",
        workspaceId: "workspace-a",
        daemonPort: 6767,
        daemonListenHost: null,
        peers: [
          { scriptName: "app-server", port: 5173 },
          { scriptName: "app.server", port: 4000 },
        ],
      }),
    ).toThrow("Service env name collision for APP_SERVER: app-server, app.server");
  });
});
