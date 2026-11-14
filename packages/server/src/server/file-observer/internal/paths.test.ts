import { win32 } from "node:path";
import { describe, expect, test } from "vitest";
import { createObserverPaths } from "./paths.js";

// m3 regression: plain lexicographic sort does not put a parent immediately
// before its descendants. A sibling whose name extends the parent's with a
// character that sorts below the separator (POSIX "/" = 0x2F, so "-" and "."
// qualify) lands between them, so the single backward look collapse()
// relies on misses the real parent and keeps a redundant descendant scope.
// This is this repo's own layout: packages/app, packages/app-web,
// packages/app/src.
describe("collapse", () => {
  test("drops a redundant descendant but keeps a sibling whose name extends the parent's", () => {
    const paths = createObserverPaths("linux");
    const parent = "/repo/packages/app";
    const sibling = "/repo/packages/app-web";
    const descendant = "/repo/packages/app/src";

    expect(paths.collapse([parent, sibling, descendant]).sort()).toEqual([parent, sibling].sort());
  });

  test("keeps unrelated roots and drops nested duplicates regardless of input order", () => {
    const paths = createObserverPaths("linux");
    const a = "/repo/a";
    const aChild = "/repo/a/child";
    const b = "/repo/b";

    expect(paths.collapse([aChild, b, a]).sort()).toEqual([a, b].sort());
  });

  // The selected path strategy supplies separators and case comparison, so
  // Windows paths can be checked on every CI host.
  test("collapses win32 paths case-insensitively even with mismatched casing", () => {
    const paths = createObserverPaths("win32");
    const sep = win32.sep;
    const parent = `C:${sep}repo${sep}packages${sep}app`;
    const sibling = `C:${sep}repo${sep}packages${sep}APP-web`;
    const descendant = `c:${sep}repo${sep}packages${sep}app${sep}src`;

    expect(paths.collapse([parent, sibling, descendant]).sort()).toEqual([parent, sibling].sort());
  });
});

describe("compileIgnoredRoots", () => {
  test("matches excluded roots and descendants without excluding sibling prefixes", () => {
    const paths = createObserverPaths("linux");
    const isIgnored = paths.compileIgnoredRoots(["/repo/out", "/repo/cache/nested"]);

    expect(
      [
        "/repo/out",
        "/repo/out/file.txt",
        "/repo/out/deep/file.txt",
        "/repo/outside/file.txt",
        "/repo/cache/file.txt",
        "/repo/cache/nested/file.txt",
        "/repo/OUT/file.txt",
        "/repo",
      ].map(isIgnored),
    ).toEqual([true, true, true, false, false, true, false, false]);
  });

  test("preserves Windows case and namespace containment", () => {
    const paths = createObserverPaths("win32");
    const roots = ["C:\\Repo\\Out", "\\\\server\\share\\cache", "\\\\?\\C:\\Repo\\generated"];
    const isIgnored = paths.compileIgnoredRoots(roots);

    expect(
      [
        "c:\\repo\\OUT\\deep\\file.txt",
        "C:\\REPO\\out",
        "C:\\Repo\\Outside\\file.txt",
        "D:\\Repo\\Out\\file.txt",
        "\\\\SERVER\\SHARE\\Cache\\file.txt",
        "\\\\server\\share\\cache-other\\file.txt",
        "\\\\?\\c:\\repo\\GENERATED\\file.txt",
        "C:\\Repo\\generated\\file.txt",
      ].map(isIgnored),
    ).toEqual([true, true, false, false, true, false, true, false]);
  });

  test.each(["linux", "darwin", "win32"] as const)(
    "agrees with lexical containment for a large %s exclusion set",
    (platform) => {
      const paths = createObserverPaths(platform);
      const separator = platform === "win32" ? "\\" : "/";
      const root = platform === "win32" ? "C:\\Repo" : "/repo";
      const excluded = Array.from(
        { length: 2_000 },
        (_, index) => `${root}${separator}output-${index}`,
      );
      const candidates = Array.from({ length: 200 }, (_, index) => [
        `${root}${separator}output-${index * 7}${separator}nested${separator}file.txt`,
        `${root}${separator}output-${index * 7}-other${separator}file.txt`,
        `${root}${separator}source${separator}file-${index}.txt`,
      ]).flat();
      const isIgnored = paths.compileIgnoredRoots(excluded);
      const expected: boolean[] = [];
      for (const candidate of candidates) {
        expected.push(excluded.some((path) => paths.isInside(path, candidate)));
      }

      expect(candidates.map(isIgnored)).toEqual(expected);
      expect(paths.compileIgnoredRoots([])(root)).toBe(false);
    },
  );
});
