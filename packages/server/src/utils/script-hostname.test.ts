import { describe, expect, it } from "vitest";
import {
  buildPublicScriptHostname,
  buildPublicScriptProxyUrl,
  buildScriptHostname,
} from "./script-hostname.js";

describe("buildScriptHostname", () => {
  it("builds hostnames from script, workspace, and project identity", () => {
    expect(
      buildScriptHostname({
        projectSlug: "paseo",
        workspaceId: "workspace-a",
        scriptName: "web",
      }),
    ).toBe("web--workspace-a--paseo.localhost");
  });

  it("isolates workspace services sharing the same script and project", () => {
    const input = { projectSlug: "paseo", scriptName: "web" };
    expect(buildScriptHostname({ ...input, workspaceId: "workspace-a" })).toBe(
      "web--workspace-a--paseo.localhost",
    );
    expect(buildScriptHostname({ ...input, workspaceId: "workspace-b" })).toBe(
      "web--workspace-b--paseo.localhost",
    );
  });

  it("normalizes script, workspace, and project labels", () => {
    expect(
      buildScriptHostname({
        projectSlug: "Paseo App",
        workspaceId: "Workspace_ID",
        scriptName: "Web/API @ Dev",
      }),
    ).toBe("web-api-dev--workspace-id--paseo-app.localhost");
  });

  it("accepts already slugified labels because slugify is idempotent", () => {
    expect(
      buildScriptHostname({
        projectSlug: "paseo-app",
        workspaceId: "workspace-id",
        scriptName: "web-api-dev",
      }),
    ).toBe("web-api-dev--workspace-id--paseo-app.localhost");
  });

  it("uses untitled as the hostname-label fallback when labels collapse to empty", () => {
    expect(
      buildScriptHostname({
        projectSlug: "日本語",
        workspaceId: "workspace-a",
        scriptName: "---",
      }),
    ).toBe("untitled--workspace-a--untitled.localhost");
  });
});

describe("buildPublicScriptHostname", () => {
  it("uses one combined service label under the configured public base host", () => {
    expect(
      buildPublicScriptHostname({
        publicBaseUrl: "https://services.example.com",
        projectSlug: "paseo",
        workspaceId: "workspace-a",
        scriptName: "web",
      }),
    ).toBe("web--workspace-a--paseo.services.example.com");
  });

  it("caps the public service label to the DNS label length limit", () => {
    const hostname = buildPublicScriptHostname({
      publicBaseUrl: "https://services.example.com",
      projectSlug: "project-".repeat(10),
      workspaceId: "workspace-a",
      scriptName: "script-".repeat(10),
    });
    const [serviceLabel] = hostname.split(".");

    expect(serviceLabel.length).toBeLessThanOrEqual(63);
    expect(serviceLabel).toMatch(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/);
    expect(hostname).toBe(`${serviceLabel}.services.example.com`);
  });
});

describe("buildPublicScriptProxyUrl", () => {
  it("preserves the configured public base protocol and port", () => {
    expect(
      buildPublicScriptProxyUrl({
        publicBaseUrl: "https://services.example.com:8443/base-is-ignored",
        projectSlug: "paseo",
        workspaceId: "workspace-a",
        scriptName: "web",
      }),
    ).toBe("https://web--workspace-a--paseo.services.example.com:8443");
  });

  it("preserves sslip public routes with a stable workspace prefix", () => {
    expect(
      buildPublicScriptProxyUrl({
        publicBaseUrl: "http://100-112-133-32.sslip.io:6768",
        projectSlug: "secret-santa-app",
        workspaceId: "wks_243456e606a599cf",
        scriptName: "payload",
      }),
    ).toBe("http://payload--wks-243456e606a599cf--secret-santa-app.100-112-133-32.sslip.io:6768");
  });
});
