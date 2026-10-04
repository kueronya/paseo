import { describe, expect, it } from "vitest";
import { browserCredentialScopesEqual, resolveBrowserCredentialScope } from "./scope.js";

const project = { serverId: "host-1", projectId: "project-1" };
function resolveScope(url: string) {
  return resolveBrowserCredentialScope(url, project);
}

describe("browser credential scopes", () => {
  it("keeps live page scopes distinct across workspace service origins", () => {
    const first = resolveScope("http://dev--branch-a--project.localhost:4100/admin?next=%2F");
    const second = resolveScope("http://dev--branch-b--project.localhost:4200/admin#login");

    expect(first).toEqual({
      project,
      kind: "origin",
      key: "http://dev--branch-a--project.localhost:4100",
      label: "dev--branch-a--project.localhost:4100",
      path: "/admin",
    });
    expect(second).not.toBeNull();
    expect(first && second && browserCredentialScopesEqual(first, second)).toBe(false);
  });

  it("keeps different login paths separate", () => {
    const admin = resolveScope("http://dev--branch-a--project.localhost:4100/admin");
    const client = resolveScope("http://dev--branch-a--project.localhost:4100/client/login");

    expect(admin && client && browserCredentialScopesEqual(admin, client)).toBe(false);
  });

  it("normalizes trailing slashes but retains exact nested paths", () => {
    const trailing = resolveScope("https://example.com/admin///");
    const plain = resolveScope("https://example.com/admin");
    const nested = resolveScope("https://example.com/admin/users");

    expect(trailing && plain && browserCredentialScopesEqual(trailing, plain)).toBe(true);
    expect(plain && nested && browserCredentialScopesEqual(plain, nested)).toBe(false);
  });

  it("retains the actual page origin for fill validation", () => {
    expect(resolveScope("https://example.com/login")).toEqual({
      project,
      kind: "origin",
      key: "https://example.com",
      label: "example.com",
      path: "/login",
    });
    expect(resolveScope("http://example.com/login")?.key).toBe("http://example.com");
  });

  it("derives an ordinary origin scope exclusively from the page URL", () => {
    expect(resolveScope("https://attacker.example/login")).toEqual({
      project,
      kind: "origin",
      key: "https://attacker.example",
      label: "attacker.example",
      path: "/login",
    });
  });
});
