# ct-utils

Framework-free helpers for ChurchTools extensions: ChurchTools API access and the extension KV store, for browser and
Node.

## Project settings

- Issue tracker: GitHub issues
- Merge mode: pull request
- Pushing: only when the owner says so
- CI: GitHub Actions
- Review gates: security, test
- Security policy: SECURITY.md
- Protection: branches, tags

## Project rules

- The library's boundary is in [README.md](README.md) ("Boundary"): no UI, no Vue, no consumer names or defaults.
- The versioning, non-breaking and release rules are in [CONTRIBUTING.md](CONTRIBUTING.md). Release tags are named
  `vX.Y.Z`, with the `v`.
- `npm run check` runs lint, type check, unit tests and the tests of the privacy check. Run it before every review
  request. CI also runs the build, `npm audit` and gitleaks; run `npm run build` too when imports or exports change.
- Texts come from the caller: there is no i18n inside the library.
- The repository is public. Never bypass the pre-commit privacy check without the owner's word. Its hook is enabled once
  per clone: `git config core.hooksPath .githooks`.
- In a worktree the privacy check does not find the block list by itself: set `CT_PRIVATE_TERMS` to the absolute path of
  the list before committing. The hint "no block list found" means that nothing was checked: do not commit then.
