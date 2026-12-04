const { spawnSync } = require("node:child_process");
const history = require("./src/changelog/custom-build-history.json");

function git(cwd, args, input) {
  const result = spawnSync("git", args, { cwd, input, encoding: "utf8", windowsHide: true });
  return result.status === 0 ? result.stdout : null;
}

function mergeSources(subject, body, trailer, isMerge) {
  if (trailer) return trailer.split("\n");
  // --log=1 records this header even when -m replaces Git's generated title.
  if (isMerge) {
    const shortlog = [...body.matchAll(/^\* (.+?):(?: \(\d+ commits?\))?\r?$/gm)];
    if (shortlog.length) return shortlog.map((match) => match[1]);
  }
  const squash = /^Squash merge (\S+) into custom-build$/.exec(subject);
  if (squash) return [squash[1]];

  // Git can call a fully qualified local ref a "commit" in its merge message.
  const named =
    /^Merge (?:branch|branches|commit|remote-tracking branch) (.+?)(?: into custom-build)?$/.exec(
      subject,
    );
  if (named && !named[1].includes(" into ")) {
    return [...named[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
  }
  return [];
}

function isUpstream(branch) {
  return /^(?:(?:origin\/)?(?:main|master)|(?:sync|merge|integration)\/upstream(?:[-/].*)?)$/.test(
    branch,
  );
}

function readCustomBuildLog(cwd, buildLabel, baseline = history) {
  if (
    buildLabel !== "custom" &&
    git(cwd, ["branch", "--show-current"])?.trim() !== "custom-build"
  ) {
    return undefined;
  }

  // The checked-in entries preserve branch names from before we retained named
  // merges. Walk only integrations present in the revision being packaged.
  const log = git(cwd, [
    "log",
    "--first-parent",
    "-z",
    "--format=%H%x00%cs%x00%P%x00%s%x00%b%x00%(trailers:key=Custom-Branch,valueonly)",
    `${baseline[0].commit}..HEAD`,
  ]);
  if (!log) return baseline;
  const fields = log.split("\0");
  const entries = [];
  for (let i = 0; i + 5 < fields.length; i += 6) {
    const [commit, date, parents, subject, body, trailer] = fields.slice(i, i + 6);
    const tips = parents.split(" ").slice(1);
    const sources = mergeSources(subject, body, trailer.trim(), tips.length > 0);
    if (!sources.length) {
      if (!tips.length || !/\binto custom-build\b/.test(subject) || /\bupstream\b/i.test(subject))
        continue;
      entries.push({ commit, date, branch: null, summary: subject });
      continue;
    }
    for (const [index, source] of sources.entries()) {
      const ref = source.replace(/^refs\/(?:heads|remotes)\//, "");
      if (isUpstream(ref)) continue;
      const branch = /^[a-f0-9]{7,64}$/i.test(ref) ? null : ref;
      entries.push({ commit, date, branch, summary: subject, tip: tips[index] });
    }
  }

  // Read actual feature subjects in one Git process, even for an octopus merge.
  const tips = entries.flatMap((entry) => (entry.tip ? [entry.tip] : []));
  const subjects = new Map();
  if (tips.length) {
    const lines = git(
      cwd,
      ["log", "--no-walk=unsorted", "--format=%H%x09%s", "--stdin"],
      tips.join("\n") + "\n",
    );
    for (const line of (lines ?? "").trimEnd().split("\n")) {
      const tab = line.indexOf("\t");
      if (tab > 0) subjects.set(line.slice(0, tab), line.slice(tab + 1));
    }
  }
  return [
    ...entries.map(({ commit, date, branch, tip, summary }) => ({
      commit,
      date,
      branch,
      summary: subjects.get(tip) ?? summary,
    })),
    ...baseline,
  ];
}

module.exports = { readCustomBuildLog };
