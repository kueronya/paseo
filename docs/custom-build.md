# Custom build

`custom-build` is a long-lived branch with local changes on top of upstream `main`. It is the
branch you build and run. Upstream pull requests are occasional.

## Remotes

| Remote   | Repository       | Use                                                          |
| -------- | ---------------- | ------------------------------------------------------------ |
| `origin` | `getpaseo/paseo` | Upstream. Paseo fetches it in the background.                |
| `fork`   | `kueronya/paseo` | Backup of `custom-build` and head branches for upstream PRs. |

Keep this layout. Paseo's Git actions (Create PR, first Push, background fetch, Merge into base)
work against `origin`. Making the fork `origin` only pays off if you want to review custom work as
PRs inside the fork.

`custom-build` has no upstream. New worktrees from it start at the local branch, unpushed commits
included, and Merge into base targets it directly. Don't set it to track `fork/custom-build`.

## Custom changes

1. Create a worktree from `custom-build`.
2. Commit, then run typecheck and lint.
3. Use **Merge into base**. The next app build includes the branch in **What's new → Custom branches**.
4. Back it up: `git push fork custom-build`.

In each clone, configure Git to keep a named merge even when it could fast-forward:

```bash
git config --local branch.custom-build.mergeOptions "--no-ff --log=1"
```

Git records the source branch even with a custom merge title. Paseo also records the branch
when you squash. From a terminal, use `git merge --squash --ff <source-branch>` and add a
`Custom-Branch: <source-branch>` trailer to the squash commit.

The log shows the merged tip's subject (or the squash commit's subject), the integration date
and the integration commit. Search by summary, branch,
date or commit. Later merges from the same branch get their own entries.

The app bundles the log from the checkout being built. Build on `custom-build`, or set
`EXPO_PUBLIC_PASEO_BUILD_LABEL=custom` for a detached build. Use full history to include
merges after the checked-in historical entries. Those entries also ship in custom-labeled
source archives.

## Syncing upstream

Merge `origin/main` into `custom-build`. Don't rebase: a rebase replays every conflict across
hundreds of custom commits and rewrites the history already on `fork`.

Enable rerere once so Git reapplies conflict resolutions it has seen before:

```bash
git config rerere.enabled true
```

1. Create a worktree from `custom-build`, named `sync/upstream-YYYY-MM-DD`.
2. Run `git fetch origin && git merge origin/main`. Resolve conflicts, then run typecheck and lint.
3. Use **Merge into base**.
4. Run `git push fork custom-build`.

A failed sync never touches `custom-build`; archive the worktree. Sync weekly or more often, since
small merges conflict less.

## Upstream pull requests

1. Create a worktree from `origin/main`, never from `custom-build`, or the PR carries custom
   commits.
2. Commit.
3. Push and open the PR from a terminal. Paseo's Create PR pushes to `origin`, which you can't
   write to.

   ```bash
   git push -u fork HEAD
   gh pr create --repo getpaseo/paseo --head kueronya:$(git branch --show-current) --base main
   ```

4. To use the change before upstream merges it, merge the branch into `custom-build`.

To upstream a commit that already lives on `custom-build`, cherry-pick it into a worktree from
`origin/main`.

## Keeping conflicts small

- Put custom code in new files where you can. A new file never conflicts.
- Keep each commit to one subject, so you can cherry-pick it upstream or drop it when upstream
  ships an equivalent.
- Don't link custom docs from the docs table in `CLAUDE.md`. Upstream edits that table constantly.
  Agents find this file by listing `docs/`.

## GitHub Actions in the fork

Actions are enabled on `kueronya/paseo`, and the workflows are upstream's. Pushing `custom-build`
triggers none of them. These do:

- A push to the fork's `main` runs `deploy-website`, `docker`, and the nix workflows. They fail
  without upstream's secrets or commit back to the fork. Don't push to the fork's `main`.
- A `v*` tag runs the release workflows. Tag custom builds `custom-<version>.<n>`.
- A PR inside the fork runs the full `ci.yml`.

Disable Actions in the fork settings if you don't need any of them.
