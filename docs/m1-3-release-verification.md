# M1.3 — `dsh-pilot-board@0.1.0` release verification

Roadmap task M1.3. This record is release evidence, not a feature contract.

## Release

| Item | Value |
|---|---|
| Package | `dsh-pilot-board` (renamed from `dsh-roadmap-board` before its first release) |
| Version | `0.1.0` |
| Built from | commit `3db238c` on the pre-rebase lineage of `task/m1-3-publish-package` — later `main` (M15, M16) is **not** 0.1.0 and needs a version bump to release. The PR (#5) replays those M1.3 commits onto `origin/main` `2bb6b9e`, whose tarball shasum differs (`eb695895…`) because GitHub `main` and local `main` diverged in M14-era content. |
| Registry tarball | `https://registry.npmjs.org/dsh-pilot-board/-/dsh-pilot-board-0.1.0.tgz` (the published artifact; repo screenshots were retaken after the rebase, so the shipped 0.1.0 tarball keeps the earlier captures) |
| `dist.shasum` | `9ffd1d3b1b86b69cc9ff6288e236c39fc7df9a01` — identical to `npm pack` at `3db238c` (120 files) |
| `dist.integrity` | `sha512-FMGHO/rtStt68UiXmlqjgHaSWp51hRc2EvNwh+M5qP6Cx5f+5lnsEX2/C+j9YooxtKmWWGJtWVqAC7kOWZXiFg==` |
| Owner | npm account `nolann-dev` (first publisher); published by hand with 2FA, no token |

## Install command

```bash
dsh plugin --profile web add dsh-pilot-board@0.1.0
```

## Smoke test — clean profile, exact registry version

Environment: DSH `0.2.3-alpha.3`, Node `v26.14.0`, pnpm `10.24.0`, a brand-new `DSH_HOME`
(no existing profile, never `~/.dsh`), a disposable git repository with a three-task
`ROADMAP.md`, the Web host on a random local port (not the live 3080 host), headless Edge.

| Check | Result |
|---|---|
| `dsh plugin --profile web add dsh-pilot-board@0.1.0` installs from the registry | PASS |
| Installed manifest is `dsh-pilot-board@0.1.0` | PASS |
| Package is a real directory copy, not a symlink to a checkout | PASS |
| Profile dependency is the registry spec `0.1.0`, not a path or tarball | PASS |
| `dsh-pilot-board` is in the profile's bundle layer stack | PASS |
| README screenshots are shipped in the package | PASS |
| Board API refuses an unauthenticated request (401, `Cache-Control: no-store`) | PASS |
| **Roadmap board** entry renders in the Web UI | PASS |
| The board opens on the disposable repository's roadmap | PASS |
| A project record is created for the repository | PASS |
| **Start** is offered on a claimable task (M1.2) | PASS |
| Start creates worktree `disposable-repo-worktrees/m1-2` on branch `task/m1-2-database-schema` | PASS |
| The task is claimed by the new session and stays `in_progress` | PASS |
| The card carries the claimant session in its agent tree | PASS |
| Zero console or page errors | PASS |

**Result: 15/15 checks passed.**

### Model credentials in the smoke test

A clean profile has no model credentials. Without any, Start still creates the worktree and
claims the task, but the agent's first turn fails (`no API key for provider route
"deepseek-official"`) and `autoReleaseOnError` returns the task to `todo` with a `system`
release recorded on its timeline — the documented behavior. The passing run gives the
profile a local mock model endpoint (`DEEPSEEK_BASE_URL` on `127.0.0.1`, a placeholder key,
no network) so the kickoff turn completes and the claim is kept.

## Upgrading an existing install

See README → *Upgrading from `dsh-roadmap-board`*: remove the old bundle, then add
`dsh-pilot-board@0.1.0`. Storage domain names are unchanged, so board data carries over.
