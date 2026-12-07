# Repository Agent Notes

## Layout

- `frontend/` contains the SvelteKit dashboard; `rest-api/` is its optional local Python analysis backend.
- Repository-level automation, release entry points, CI, Docker packaging (`Dockerfile`, `docker/`), and project/governance metadata (`CITATION.cff`, `codemeta.json`, `.zenodo.json`, `CHANGELOG.md`, `CONTRIBUTING.md`, `SECURITY.md`, `GOVERNANCE.md`, `CODE_OF_CONDUCT.md`, `ROADMAP.md`) live at the root.
- Keep project-specific implementation guidance in `frontend/AGENTS.md`.

## Application Limits

- Do not impose arbitrary application caps on valid workloads: dataset size, voxel and sample counts, batch totals, runtime, or result size. This applies to the browser dashboard and the optional local Python backend. Let actual device and platform capabilities determine what can run.
- When working on a feature, replace existing arbitrary caps with streaming, chunking, or lazy allocation where appropriate. Chunk sizes may bound temporary memory, not the total work a user can request. Keep long jobs cancellable, show progress, and report actual resource failures without silently truncating data or results.
- Preserve format and scientific input validation, security and data-integrity controls, and genuine platform constraints. Any fixed limit that must remain for one of these reasons needs a documented rationale and a clear user-facing explanation; do not describe an application policy as a platform limit.

## Capability Catalog Maintenance

- Keep the `/packages` capability catalog current in the same change that adds, changes or removes scientific methods or dashboard functionality, upgrades OSIPY, or changes tracked roadmap status. This applies to frontend and backend work; follow the catalog guidance in `frontend/AGENTS.md`.

## Releases

Follow [docs/releases.md](docs/releases.md). Releases are intentional local operations. GitHub Actions validate changes and build and deploy every pushed `main` commit to Pages, but never publish a GitHub Release automatically.

Never run `make release` without explicit authorization to commit, tag, push, publish, and upload. Implementing or testing release tooling does not grant that authorization. Use `make release-dry-run` for a side-effect-free local preview.

`make release` performs this exact workflow:

1. Require full Git history, a clean, current `main`, a reachable stable `vX.Y.Z` baseline, matching remote tags, and local HEAD equal to live `OSIPI/dashboard` main.
2. Read Conventional Commits since the latest reachable `v*` tag. `fix`/`perf` selects patch, `feat` selects minor, and `!`, `BREAKING CHANGE:`, or `BREAKING-CHANGE:` selects major; the highest required bump wins.
3. Update every authoritative dashboard version in `frontend/package.json`, `CITATION.cff`, and `codemeta.json`, then prepend UTC-dated categorized notes to `CHANGELOG.md`.
4. Run frontend type checks, Bun tests, Python REST API tests, prepared-data verification, and the production build locally. This static web release has no platform signing or notarization step. Freeze the built archive and SHA-256 outside the disposable build directory.
5. Create only `chore(release): vX.Y.Z`, create an annotated `vX.Y.Z` tag bound to the source and archive checksum, then atomically push `main` and the tag.
6. Create or reconcile a draft GitHub Release, upload and read back the exact frozen archive and checksum, and publish only after verification. GitHub Release publication remains separate from the main-push Pages workflow, which checks out and builds the exact pushed commit.

Retries use the receipt under `.git`, preserve the frozen archive, reconcile remote state, and refuse unrelated edits, conflicting tags, duplicate releases, changed assets, force pushes, or clobbering. Rerun the same `make release` after resolving a failure; never delete the receipt or rebuild published bytes to bypass a mismatch.

Before changing release behavior, add or update tests in `frontend/scripts/release.test.ts`. Verify with `cd frontend && bun test scripts/release.test.ts`, `make release-dry-run`, and `git diff --check`. Never use a real release as a test.
