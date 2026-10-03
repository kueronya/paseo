import { describe, expect, it } from "vitest";
import { browserCredentialScopesEqual, resolveBrowserCredentialScope } from "./scope.js";

describe("browser credential scopes", () => {
  it("keeps live page scopes distinct across workspace service origins", () => {
    const first = resolveBrowserCredentialScope(
      "http://dev--branch-a--project.localhost:4100/admin?next=%2F",
    );
    const second = resolveBrowserCredentialScope(
      "http://dev--branch-b--project.localhost:4200/admin#login",
    );

    expect(first).toEqual({
      kind: "origin",
      key: "http://dev--branch-a--project.localhost:4100",
      label: "dev--branch-a--project.localhost:4100",
      path: "/admin",
    });
    expect(second).not.toBeNull();
    expect(first && second && browserCredentialScopesEqual(first, second)).toBe(false);
  });

  it("keeps different login paths separate", () => {
    const admin = resolveBrowserCredentialScope(
      "http://dev--branch-a--project.localhost:4100/admin",
    );
    const client = resolveBrowserCredentialScope(
      "http://dev--branch-a--project.localhost:4100/client/login",
    );

    expect(admin && client && browserCredentialScopesEqual(admin, client)).toBe(false);
  });

  it("normalizes trailing slashes but retains exact nested paths", () => {
    const trailing = resolveBrowserCredentialScope("https://example.com/admin///");
    const plain = resolveBrowserCredentialScope("https://example.com/admin");
    const nested = resolveBrowserCredentialScope("https://example.com/admin/users");

    expect(trailing && plain && browserCredentialScopesEqual(trailing, plain)).toBe(true);
    expect(plain && nested && browserCredentialScopesEqual(plain, nested)).toBe(false);
  });

  it("retains the actual page origin for fill validation", () => {
    expect(resolveBrowserCredentialScope("https://example.com/login")).toEqual({
      kind: "origin",
      key: "https://example.com",
      label: "example.com",
      path: "/login",
    });
    expect(resolveBrowserCredentialScope("http://example.com/login")?.key).toBe(
      "http://example.com",
    );
  });

  it("derives an ordinary origin scope exclusively from the page URL", () => {
    expect(resolveBrowserCredentialScope("https://attacker.example/login")).toEqual({
      kind: "origin",
      key: "https://attacker.example",
      label: "attacker.example",
      path: "/login",
    });
  });
});
