# V23 RC | t1w QA/DevOps and D1 Recovery

- Date: 2026-11-30. Candidate: `work/2026-11-30/v18-probe`; owned deliverable: this file only.
- Local Git: branch `rc/v23-release-candidate`, HEAD `72a2d3ca518c36581c608987b4eec10bac4ebe65`; final status snapshot shows nine tracked files modified plus untracked V18–V23 app/component/docs/lib/script/test/type trees; no staged changes. The tree changed during QA, so this is not an immutable or frozen release candidate.
- Public refs checked read-only with `git ls-remote`: `main`=`037bba2`, two `agent/p2-*` refs, `feat/asia-index-dashboard-20261130`=`27353ac`; GitHub API lists only open PR #1 for that feature. No public V23 branch or PR found.

## Verification

- PM build artifact (`pm-v23-build.log`) reports completion and includes `/risk`; not rebuilt per shared-build instruction. PM lint log records 4 ESLint errors; `pm-v23-tsc.log` is empty, so its exit/result is unverified.
- Windows PowerShell, Node.js `v24.15.0`: latest `node --test --test-concurrency=1 tests/*.test.mjs` — exit 1; **144 total, 127 passed, 17 failed**. The earlier Vite path failures in `holding-analysis.test.mjs` and `portfolio-analytics.test.mjs` no longer reproduce after concurrent edits; these files were not changed by t1w.
- Remaining test blockers: Windows subprocesses crash with `UV_HANDLE_CLOSING` (`3221226505`); a file-permission check reports mode `438` vs expected `384` (0600), and an OCR image case returns `skipped` instead of `planned`. Failures remain in the `sites-data-sync` area; assertions were not weakened and no unrelated files were changed.
- `node work\2026-11-30\t1w-v23-check.mjs` — passed against the existing dist: home plus `/market`, `/research`, `/exposure`, `/risk` return 200; MCP lists 12 read-only tools; synthetic ETF/risk/drawdown and empty-data cases pass; D1 counts remain `imports=1`, `positions=2`, `portfolio_snapshots=3` across reads.
- The integration runner applied existing migrations `0000`–`0004` to isolated Miniflare D1. A separate Node `node:sqlite` temp drill applied the same five migrations, inserted synthetic counts `1/1/1`, used `VACUUM INTO` for backup, mutated the source, copied/reopened the backup, and verified restored counts/data plus `positions.risk_reward_level`; passed and temp files were removed.
- No production D1/R2, private MCP, credentials, or real inventory was accessed. The browser report from the frontend owner records its separate synthetic check as `RC_BROWSER_OK`; this QA run independently checked routes and MCP through the integration runner.

## Release and rollback gates

- The only rollback actually exercised was restoring the isolated SQLite backup. No app cutover to an older candidate, formal D1 export/restore, deployment, or production rollback was performed or authorized.
- Before release, PM/operations must identify the immutable V23 artifact SHA and last known-good deployed SHA, and prove the older app is compatible with the restored D1 schema. Current candidate code is uncommitted, so it cannot serve as a rollback artifact.
- Obtain the authorized D1 backup location/retention, restore operator, RPO/RTO, and staging evidence for backup integrity, row-count reconciliation, migrations `0000`–`0004`, and app-plus-DB rollback. Do not run restore commands against production as part of this QA.
- Formal data/auth gates remain: authorized private MCP check of the 2026-11-27 inventory; written confirmation and staging test that Sites ingress replaces/strips client-supplied `oai-*` identity headers; source licensing/availability review. The backend audit notes `/mcp` relies on hosting-level authorization.
- Because the working tree kept changing during QA, freeze the candidate and rerun the full suite before acceptance; resolve the 17 observed failures and four lint errors, and provide a non-empty TypeScript check result before treating the full V23 gate as green.

## Re-run evidence and handoff

- From candidate root, prepend `C:\nvm4w\nodejs` to `PATH`, confirm `node -v` is `v24.15.0`, then run `node --test --test-concurrency=1 tests/*.test.mjs` (does not build).
- From project root, run `node work\2026-11-30\t1w-v23-check.mjs`; it consumes the existing dist and isolated Miniflare D1/R2.
- SQLite drill details: apply sorted `drizzle/0000*`–`0004*` statements split on `--> statement-breakpoint` to `DatabaseSync(':memory:')`; use only synthetic rows, `VACUUM INTO` a fresh OS temp path, mutate/close the source, copy the backup to a new file, reopen and assert counts/data/schema, then remove the temp directory.
- t1w changed only `docs/v23-qa-devops.md`; no Git write or deployment. Suggested commit: `docs(v23): record RC QA and isolated D1 rollback evidence`.