# Changelog

Sections: Added / Changed / Fixed / Removed. Breaking changes are marked. Versions follow semver; in 0.x a minor bump
is breaking and a patch is not.

## 0.1.3 (not released)

### Added

- `.`: rights changes: `withRightsRetry` (waits out ChurchTools' rights cache), `chunked`, `MAX_PERMISSION_CHANGES`,
  `mergeGrants`, `applyAllPermissions`, and `safeRevoke`, which takes away exactly one selected ID, reads it back and
  grants back whatever vanished with it (`AlreadyChangedError`, `RevokeUnverifiedError`, `RevokedMoreError`).
- `.`: groups: `ensureGroup` (create a group with its members, or use an existing one), `groupRoleIds`,
  `GroupWithoutRolesError`. The group type of a new group is a required option.
- `.`: `RevisionedValue`, one JSON value per category with a `schema` and a `revision`, conflict-checked on save
  (`RevisionConflictError`, `InvalidNewValueError`). The check is a function, so any validation library works.

## 0.1.2 (2026-12-25)

### Fixed

- `./testing`, `./fake`: `setPersonPassword` with the person's first name in the password (in any case) is refused
  (`CtPasswordNotSetError`, `answer: 'fail'`), as ChurchTools 3.140.2 does. The contract case expected the old answer
  and failed against a current instance. `createCtApi` is unchanged.
- Development dependency axios 1.22.0 (GHSA-26pv-57r2-4g6r); nothing changes for a consumer.

## 0.1.1 (2026-11-27)

### Fixed

- `createClient`: a rejected request no longer carries what it sent. Before, only `Authorization` and the request
  objects were removed, and only with a `loginToken`. Now, with or without one, the error loses the request body
  (`config.data`: passwords, settings), the `Authorization`, `CSRF-Token` and `Cookie` headers, `request`, `cause` and
  `event`. `cause` mattered from `@churchtools/churchtools-client` 1.7.4 on: it wraps a timeout in a new error and keeps
  the original, with the login token in its config and request, as `cause`. The status, the answer and the message
  stay, so `mapCtError` and callers that decide on them behave as before.

### Changed

- Development and tests use `@churchtools/churchtools-client` ^1.7.4 (the peer range stays `>=1.7.1`).
- Development dependencies: `cross-spawn` 7.1.2 and `minimatch` 11.0.10 (security advisories; not part of the
  published package).

## 0.1.0 (2026-11-16)

### Added

- Package skeleton with the entries `ct-utils` (`.`), `ct-utils/testing` (`./testing`) and `ct-utils/fake`
  (`./fake`), CI, and the pre-commit privacy check. The `.` entry never imports `./testing` or `./fake`.
- `.`: `createClient(options)` with the options `baseUrl` (default: the instance the page runs on), `loginToken`
  (Node; never part of an error) and `timeoutMs`; the ChurchTools errors (`CtHttpError`, `CtForbiddenError`, …).
- `.`: `createCtApi(client, moduleKey)`, the typed ChurchTools API. **The module key is a required parameter**; there
  is no default key.
- `.`: `CtPerson` (`{ id, name, detail? }`), the person type of `groupMembers`, `person` and `searchPersons`.
- `.`: the generic KV store `KvBackend` with `ChurchToolsKv` (custom module categories) and `MemoryKv`, and
  `CategoryMissingError`.
- `vitest` (>= 5.1.0) as an optional peer dependency: only `./testing` imports it.
- `./testing`: `createFakeChurchTools(seed)`, an in-memory ChurchTools for tests and demos, with `FakeCtSeed`.
- `./fake`: the same fake (`createFakeChurchTools`, `FakeCtSeed`, `FAKE_MARKER`) without the contract cases, so it
  never imports `vitest`. Dev and demo code import `ct-utils/fake`; tests import `ct-utils/testing`, which re-exports
  the same names.
- `./testing`: `FAKE_MARKER` (`'__CT_UTILS_FAKE__'`): every object the fake creates carries it in its code, so a
  consumer's dist check can refuse a production build that contains the fake.
- `./testing`: the contract cases `defineKvContract(name, make)` for any `KvBackend` and `defineCtContract(name, make)`
  for any `CtApi` (the fake or a real instance). The subject names a required `tempName` (first name of the persons
  the cases create) and an optional `rights.statusCategoryIds` (the categories the status case may grant a view right
  on).
- `./testing`: the contract helpers for a consumer's own contract cases: `eventuallyCt` (retries a check while
  ChurchTools' rights cache catches up), `throwawayPerson`, `requireUnassigned`, `secondCategory`, `expectSaveAdds`, and
  `tempLabel(moduleKey)` (`'<moduleKey> extension contract test'`, the name of every person, group and category the
  cases create, so leftovers can be found).

### Removed

- The earlier `lib/` and `types/` directories.
