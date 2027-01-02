# Changelog

## Unreleased

### Security

- Use a patched glob in the coverage tool ([pm-web-glob-15](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-glob-15.toon))

## 2027.1.2 - 2027-01-02

### Fixed

- Require pm 2026.11.23, because with older versions a command started through the SDK can wait forever ([pm-web-minimum-pm](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-minimum-pm.toon))

## 2027.1.1 - 2027-01-01

### Fixed

- Tests expect a version of the year 2026 ([pm-web-year-rollover-tests](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-year-rollover-tests.toon))
- Importing a GitHub issue twice creates two pm items ([pm-web-587f](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-587f.toon))
- The decision inbox records local-user although the project has a default author ([pm-web-inbox-project-author](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-inbox-project-author.toon))
- The README installs a version from October ([pm-web-readme-current-version](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-readme-current-version.toon))

### Removed

- Remove the second publish check that pm-ops covers itself ([pm-web-attestation-second-layer](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-attestation-second-layer.toon))

### Dependencies

- Bump jscpd ([#513](https://github.com/unbraind/pm-web/pull/513))

## 2026.12.31 - 2026-12-31

### Fixed

- The next dates of the calendar leave out work that is due today ([pm-web-calendar-today](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-calendar-today.toon))
- Tell the owner which items keep a board from loading ([pm-web-incomplete-board-reason](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-incomplete-board-reason.toon))

### Dependencies

- Bump pm-graph from 2026.12.26 to 2026.12.30 in the pm-toolchain group ([#503](https://github.com/unbraind/pm-web/pull/503))

## 2026.12.30 - 2026-12-30

### Fixed

- A starting server can deadlock with requests ([pm-web-schema-locks](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-schema-locks.toon))
- Two advisories block the release of pm-web ([pm-web-pm-2026-12-30](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-pm-2026-12-30.toon))
- Finished work in a status of the project's own is shown and exported as open ([pm-web-own-finished-status](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-own-finished-status.toon))

### Closed

- Closed: Node 22 CI Deep fails the function coverage gate after the local board merge ([pm-web-github-ec206b5ea075-482](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-github-ec206b5ea075-482.toon))
- Closed: Daily gated issue sync is failing ([pm-web-github-ec206b5ea075-369](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-github-ec206b5ea075-369.toon)) (recorded late, declared release v2026.12.12)

### Dependencies

- Bump the pm-toolchain group with 4 updates ([#497](https://github.com/unbraind/pm-web/pull/497))

## 2026.12.29 - 2026-12-29

### Fixed

- Gated sync refuses the importer-reserved issue-355 item because the hand-made occupant lacks GitHub provenance ([pm-web-2c8w](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-2c8w.toon)) (recorded late, declared release v2026.11.24)
- Launch the emitted server from the source extension ([pm-web-deps-runtime-1117](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-deps-runtime-1117.toon)) (recorded late, declared release v2026.12.09)
- No-Git verification rejects a plain TMPDIR at a filesystem mount boundary ([pm-web-github-ec206b5ea075-355](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-github-ec206b5ea075-355.toon)) (recorded late, declared release v2026.11.23)

### Security

- Remediate development-only cross-spawn and minimatch advisories ([pm-web-w5ud](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-w5ud.toon)) (recorded late, declared release v2026.12.07)
- Restore the production audit after the transitive tar advisories ([pm-web-cfxd](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-cfxd.toon)) (recorded late, declared release v2026.12.03)
- Review the c8 development dependency chain for the glob cancellation advisory ([pm-web-c8-glob-advisory](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-c8-glob-advisory.toon)) (recorded late, declared release v2026.12.07)

### Other

- Adopt the released reusable Daily Release caller ([pm-web-release-caller-rollout](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-release-caller-rollout.toon)) (recorded late, declared release v2026.11.15)
- Apply Fleet CI v2 and bound coverage test harnesses ([pm-web-qdhx](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-qdhx.toon)) (recorded late, declared release v2026.11.15)
- Build frontend before the documentation CI evidence test imports browser modules ([pm-web-cpr0](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-cpr0.toon)) (recorded late, declared release v2026.11.15)
- Credit the maker and unbrained in the public application footer ([pm-web-maker-links](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-maker-links.toon)) (recorded late, declared release v2026.11.15)
- Keep published dependency updates in the generated changelog ([pm-web-kpje](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-kpje.toon)) (recorded late, declared release v2026.11.24)
- Let Dependabot pm-github workflow bumps pass without a hand-edited version input ([pm-web-qg8v](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-qg8v.toon)) (recorded late, declared release v2026.11.10)
- Use the unbrained commit identity ([pm-web-identity-unbrained](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-identity-unbrained.toon)) (recorded late, declared release v2026.11.15)

### Dependencies

- Bump the pm-toolchain group with 4 updates ([#493](https://github.com/unbraind/pm-web/pull/493))

## 2026.12.28 - 2026-12-28

### Added

- pm web local opens a board for the current tracker without a database ([pm-web-local-board](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-local-board.toon))

### Fixed

- Nine pages show empty or wrong data, and a damaged tracker looks healthy ([pm-web-report-answers](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-report-answers.toon))

### Other

- Describe the declarations that the docstring check did not see ([pm-web-docstrings-after-interfaces](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-docstrings-after-interfaces.toon))
- Keep the labels of the graph apart in small projects ([pm-web-graph-labels](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-graph-labels.toon))

### Closed

- Closed: After a release the worker can serve program files of two versions together ([pm-web-worker-mixed-versions](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-worker-mixed-versions.toon))
- Closed: The release gate misses its coverage limit on Node 22 ([pm-web-plan-route-tests](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-plan-route-tests.toon))
- Closed: Cards on the board cut off the type and the priority ([pm-web-board-cards](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-board-cards.toon))
- Closed: Exported items come back from the import unchanged ([pm-web-yaml-round-trip](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-yaml-round-trip.toon))
- Closed: Export, calendar and live updates get the fields they need ([pm-web-list-fields](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-list-fields.toon))
- Closed: The filters of the item list work ([pm-web-item-filters](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-item-filters.toon))
- Closed: A reload keeps the open view ([pm-web-reload-keeps-view](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-reload-keeps-view.toon))
- Closed: Lists, search and activity show every row ([pm-web-complete-lists](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-complete-lists.toon))
- Closed: The storage notice can be closed on a phone ([pm-web-phone-notice-button](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-phone-notice-button.toon))
- Closed: Page addresses work when pm-web is installed as a pm package ([pm-web-page-address-404](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-page-address-404.toon))

### Dependencies

- Bump the pm-toolchain group with 4 updates ([#488](https://github.com/unbraind/pm-web/pull/488))

## 2026.12.27 - 2026-12-27

### Other

- Name the HTML pages that the lint policy may keep ([pm-web-lint-html-pages](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-lint-html-pages.toon))
- Raise the coverage floor to what the tests reach ([pm-web-raise-coverage-floor](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-raise-coverage-floor.toon))

### Dependencies

- Bump the pm-github-workflows group with 2 updates ([#478](https://github.com/unbraind/pm-web/pull/478))

## 2026.12.26 - 2026-12-26

### Fixed

- Pushing items to GitHub again creates duplicate issues ([pm-web-pbp3](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-pbp3.toon))
- Graph neighbors GET activates extension code for view-only collaborators ([pm-web-24fc](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-24fc.toon))
- Project graph fails for projects with a custom item type ([pm-web-graph-custom-types](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-graph-custom-types.toon))

## 2026.12.25 - 2026-12-25

### Dependencies

- Bump the pm-toolchain group with 2 updates ([#471](https://github.com/unbraind/pm-web/pull/471))

## 2026.12.24 - 2026-12-24

### Fixed

- Authenticate CI release lookups and continue merged releases from their tag ([pm-web-ci-token-continuation](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-ci-token-continuation.toon))
- Run the container image on Node 22.24.0 and keep it current ([pm-web-node-22-24](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-node-22-24.toon))

### Dependencies

- Bump @unbrained/pm-cli ([#468](https://github.com/unbraind/pm-web/pull/468))
- Bump unbraind/pm-ops/.github/workflows/daily-release.yml ([#465](https://github.com/unbraind/pm-web/pull/465))
- Bump pm-changelog ([#466](https://github.com/unbraind/pm-web/pull/466))
- Bump the pm-github-workflows group with 2 updates ([#464](https://github.com/unbraind/pm-web/pull/464))
- Bump the dependencies group across 1 directory with 5 updates ([#457](https://github.com/unbraind/pm-web/pull/457))

## 2026.12.23 - 2026-12-23

### Dependencies

- Bump the pm-toolchain group with 3 updates ([#461](https://github.com/unbraind/pm-web/pull/461))

## 2026.12.22 - 2026-12-22

### Dependencies

- Bump the pm-toolchain group with 3 updates ([#459](https://github.com/unbraind/pm-web/pull/459))

## 2026.12.21 - 2026-12-21

### Dependencies

- Bump the pm-toolchain group with 4 updates ([#456](https://github.com/unbraind/pm-web/pull/456))

## 2026.12.20 - 2026-12-20

### Dependencies

- Bump the pm-github-workflows group with 2 updates ([#453](https://github.com/unbraind/pm-web/pull/453))
- Bump the codeql-action group with 2 updates ([#452](https://github.com/unbraind/pm-web/pull/452))
- Bump unbraind/pm-ops/.github/workflows/daily-release.yml ([#454](https://github.com/unbraind/pm-web/pull/454))

## 2026.12.18 - 2026-12-18

### Dependencies

- Bump the pm-toolchain group with 2 updates ([#449](https://github.com/unbraind/pm-web/pull/449))

## 2026.12.17 - 2026-12-17

### Fixed

- Use incremental c8 coverage merging in the remaining package gates ([pm-web-github-db3225403a4b-492](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-github-db3225403a4b-492.toon))

### Closed

- Closed: Reconcile 2026.12.16: npm artifact is live but the GitHub tag and release are missing ([pm-web-github-ec206b5ea075-442](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-github-ec206b5ea075-442.toon))

### Dependencies

- Bump the pm-toolchain group with 2 updates ([#443](https://github.com/unbraind/pm-web/pull/443))
- Bump tsx ([#444](https://github.com/unbraind/pm-web/pull/444))
- Bump tsx ([#444](https://github.com/unbraind/pm-web/pull/444))

## 2026.12.16 - 2026-12-16

### Fixed

- Gated issue sync rewrites the published 2026.11.29 changelog section ([pm-web-github-ec206b5ea075-386](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-github-ec206b5ea075-386.toon))
- Migrate to pm-ops/release-changelog-date: the exported verifier refuses mktemp command substitution in ci-deep.yml ([pm-web-github-ec206b5ea075-414](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-github-ec206b5ea075-414.toon))

## 2026.12.15 - 2026-12-15

### Dependencies

- Bump the dependencies group with 3 updates ([#434](https://github.com/unbraind/pm-web/pull/434))

## 2026.12.14 - 2026-12-14

### Dependencies

- Bump the dependencies group with 4 updates ([#431](https://github.com/unbraind/pm-web/pull/431))

## 2026.12.13 - 2026-12-13

### Dependencies

- Bump the codeql-action group with 2 updates ([#427](https://github.com/unbraind/pm-web/pull/427))
- Bump the pm-github-workflows group with 2 updates ([#428](https://github.com/unbraind/pm-web/pull/428))
- Bump unbraind/pm-ops/.github/workflows/daily-release.yml ([#429](https://github.com/unbraind/pm-web/pull/429))

## 2026.12.12 - 2026-12-12

### Fixed

- Restore the seeded decision inbox browser capture ([pm-web-80bu](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-80bu.toon))
- Resolve shorthand item IDs before Agent Context resume ([pm-web-ztql](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-ztql.toon))
- Wait for the independent writer in the realtime close-announcement test ([pm-web-github-ec206b5ea075-384](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-github-ec206b5ea075-384.toon))
- Bind remaining project reads and graph projections to native SDK providers ([pm-web-github-ec206b5ea075-380](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-github-ec206b5ea075-380.toon))

### Closed

- Closed: Forced-offline attestation test assumes the pinned release tag is absent from the bundled snapshot ([pm-web-github-ec206b5ea075-418](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-github-ec206b5ea075-418.toon))
- Closed: Replay-access fixture teardown fails in both Node CI jobs with a nonempty PM locks directory ([pm-web-github-ec206b5ea075-410](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-github-ec206b5ea075-410.toon))

### Dependencies

- Bump the pm-toolchain group across 1 directory with 4 updates ([#403](https://github.com/unbraind/pm-web/pull/403))

## 2026.12.11 - 2026-12-11

### Fixed

- Prove offline attestation outcomes with fixture release callers ([pm-web-offline-attestation-418](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-offline-attestation-418.toon))

## 2026.12.10 - 2026-12-10

### Fixed

- Isolate the idempotency retention fixture from concurrent app sweeps ([pm-web-rmzu](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-rmzu.toon))
- Settle detached project work before shutdown and fixture teardown ([pm-web-h9o1](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-h9o1.toon))

## 2026.12.9 - 2026-12-09

### Dependencies

- Bump the codeql-action group across 1 directory with 2 updates ([#366](https://github.com/unbraind/pm-web/pull/366))

## 2026.12.7 - 2026-12-07

### Dependencies

- Bump the dependencies group across 1 directory with 5 updates ([#404](https://github.com/unbraind/pm-web/pull/404))

## 2026.12.6 - 2026-12-06

### Dependencies

- Bump actions/setup-node from 7.1.0 to 7.2.0 ([#398](https://github.com/unbraind/pm-web/pull/398))
- Bump the pm-github-workflows group with 2 updates ([#397](https://github.com/unbraind/pm-web/pull/397))
- Bump unbraind/pm-ops/.github/workflows/daily-release.yml ([#399](https://github.com/unbraind/pm-web/pull/399))

## 2026.12.5 - 2026-12-05

No changes.

## 2026.12.4 - 2026-12-04

### Dependencies

- Bump pm-changelog ([#393](https://github.com/unbraind/pm-web/pull/393))

## 2026.12.3 - 2026-12-03

### Dependencies

- Bump the pm-toolchain group with 3 updates ([#390](https://github.com/unbraind/pm-web/pull/390))

### Published corrections

- Closed: Daily gated issue sync is failing ([pm-web-github-ec206b5ea075-369](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-github-ec206b5ea075-369.toon))

## 2026.11.29 - 2026-11-29

### Fixed

- Bind project initialization follow-ups, failed-init cleanup and reads to the admission storage pin ([pm-web-github-ec206b5ea075-326](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-github-ec206b5ea075-326.toon))
- Follow-up to \#305: Markdown edge cases in the published document link audit ([pm-web-github-ec206b5ea075-320](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-github-ec206b5ea075-320.toon))
- Test harness hangs instead of failing under a single command slot, symlinked tmpdir or mid-acquisition teardown ([pm-web-github-ec206b5ea075-323](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-github-ec206b5ea075-323.toon))
- Gated sync refuses duplicate GH278 provenance across two delivered PM records ([pm-web-kiqa](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-kiqa.toon))

### Dependencies

- Bump @types/node from 26.6.6 to 26.6.11 in the dependencies group ([#377](https://github.com/unbraind/pm-web/pull/377))
- Bump unbraind/pm-ops/.github/workflows/daily-release.yml from 2026.11.22 to 2026.11.24 ([#371](https://github.com/unbraind/pm-web/pull/371))

## 2026.11.26 - 2026-11-26

### Closed

- Closed: Release timeout asks for workflow approval after automatic approval succeeded ([pm-web-github-ec206b5ea075-298](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-github-ec206b5ea075-298.toon))

### Dependencies

- Bump unbraind/pm-ops/.github/workflows/daily-release.yml from 2026.11.18 to 2026.11.22 ([#367](https://github.com/unbraind/pm-web/pull/367))

## 2026.11.24 - 2026-11-24

### Dependencies

- Bump the dependencies group with 2 updates ([#363](https://github.com/unbraind/pm-web/pull/363))

## 2026.11.23 - 2026-11-23

### Dependencies

- Bump express-rate-limit ([#357](https://github.com/unbraind/pm-web/pull/357))
- Bump the pm-toolchain group with 3 updates ([#356](https://github.com/unbraind/pm-web/pull/356))
- Bump the dependencies group across 1 directory with 6 updates ([#343](https://github.com/unbraind/pm-web/pull/343))
- Bump unbraind/pm-github/.github/workflows/pm-github-closeout.yml ([#351](https://github.com/unbraind/pm-web/pull/351))
- Bump unbraind/pm-ops/.github/workflows/daily-release.yml ([#352](https://github.com/unbraind/pm-web/pull/352))
- Bump unbraind/pm-github/.github/workflows/pm-github-sync.yml ([#353](https://github.com/unbraind/pm-web/pull/353))

## 2026.11.15 - 2026-11-15

### Dependencies

- Bump the pm-toolchain group across 1 directory with 4 updates ([#349](https://github.com/unbraind/pm-web/pull/349))
- Bump the pm-toolchain group with 2 updates ([#342](https://github.com/unbraind/pm-web/pull/342))
- Bump the pm-toolchain group with 3 updates ([#338](https://github.com/unbraind/pm-web/pull/338))
- Bump unbraind/pm-github/.github/workflows/pm-github-closeout.yml ([#334](https://github.com/unbraind/pm-web/pull/334))
- Bump unbraind/pm-github/.github/workflows/pm-github-sync.yml ([#333](https://github.com/unbraind/pm-web/pull/333))

## 2026.11.14 - 2026-11-14

### Dependencies

- Bump actions/upload-artifact from 4.6.2 to 7.0.2 ([#256](https://github.com/unbraind/pm-web/pull/256))

## 2026.11.13 - 2026-11-13

### Dependencies

- Bump @unbrained/pm-cli ([#324](https://github.com/unbraind/pm-web/pull/324))
- Bump express-rate-limit ([#325](https://github.com/unbraind/pm-web/pull/325))

## 2026.11.12 - 2026-11-12

### Dependencies

- Bump jscpd ([#319](https://github.com/unbraind/pm-web/pull/319))
- Bump @unbrained/pm-cli ([#318](https://github.com/unbraind/pm-web/pull/318))
- Bump the pm-toolchain group with 2 updates ([#315](https://github.com/unbraind/pm-web/pull/315))

## 2026.11.10 - 2026-11-10

### Other

- Let operators run their own consent manager: storage-notice switch, replay-private regions, sign-in analytics events ([pm-web-p0me](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-p0me.toon))

### Dependencies

- Bump the pm-toolchain group with 3 updates ([#313](https://github.com/unbraind/pm-web/pull/313))
- Bump playwright-core ([#310](https://github.com/unbraind/pm-web/pull/310))
- Bump the pm-toolchain group with 3 updates ([#309](https://github.com/unbraind/pm-web/pull/309))
- Bump the codeql-action group with 2 updates ([#307](https://github.com/unbraind/pm-web/pull/307))
- Bump the pm-toolchain group across 1 directory with 2 updates ([#303](https://github.com/unbraind/pm-web/pull/303))
- Bump the dependencies group with 3 updates ([#302](https://github.com/unbraind/pm-web/pull/302))
- Bump the pm-toolchain group across 1 directory with 4 updates ([#299](https://github.com/unbraind/pm-web/pull/299))

## 2026.11.4 - 2026-11-04

### Fixed

- Gated sync still refuses duplicate GH278 provenance across two delivered records ([pm-web-kiqa](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-kiqa.toon))
- Ignore managed extension files so the scheduled issue sync can commit ([pm-web-tfk7](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-tfk7.toon))

### Closed

- Closed: History projection PR \#274 fails the exact-version matrix and lifecycle history contract in CI ([pm-web-github-ec206b5ea075-275](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-github-ec206b5ea075-275.toon))

### Dependencies

- Bump the pm-toolchain group across 1 directory with 4 updates ([#289](https://github.com/unbraind/pm-web/pull/289))
- Bump eslint ([#295](https://github.com/unbraind/pm-web/pull/295))
- Bump the dependencies group with 4 updates ([#290](https://github.com/unbraind/pm-web/pull/290))

## 2026.10.31 - 2026-10-31

No changes.

## 2026.10.30 - 2026-10-30

### Fixed

- Restore generated notes for prepared 2026.10.29 ([pm-web-release-notes-1029](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-release-notes-1029.toon))

### Dependencies

- Bump the pm-toolchain group with 4 updates ([#282](https://github.com/unbraind/pm-web/pull/282))

## 2026.10.29 - 2026-10-29

### Added

- Inspect cited evidence freshness and affected criteria ([pm-web-5sx6](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-5sx6.toon))
- Preview access losses before changing project shares ([pm-web-7kuv](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-7kuv.toon))

### Fixed

- Expose current evidence fragments through the supported SDK ([pm-web-cnhi](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-cnhi.toon))
- Show real paginated item history and live updates ([pm-web-lgg5](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-lgg5.toon))

### Dependencies

- Bump the pm-toolchain group with 4 updates ([#277](https://github.com/unbraind/pm-web/pull/277))
- Bump the pm-toolchain group across 1 directory with 4 updates ([#268](https://github.com/unbraind/pm-web/pull/268))

## 2026.10.28 - 2026-10-28

### Changed

- Make the pm-github 2026.10.19 workflow ref bump pass: the Dependabot pin update left the pm-github-version input behind ([pm-web-71et](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-71et.toon))
- Use the pm SDK for workspace settings and initialization checks ([pm-web-ireq](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-ireq.toon))

### Fixed

- Main CI fails the changelog gate after the 2026-10-26 closeout merge (PR \#266 merged after the release commit) ([pm-web-2pn0](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-2pn0.toon))

### Dependencies

- Bump unbraind/pm-github/.github/workflows/pm-github-closeout.yml from 2026.10.16 to 2026.10.19 ([#255](https://github.com/unbraind/pm-web/pull/255))
- Bump @babel/parser ([#270](https://github.com/unbraind/pm-web/pull/270))
- Bump unbraind/pm-github/.github/workflows/pm-github-sync.yml from 2026.10.16 to 2026.10.19 ([#254](https://github.com/unbraind/pm-web/pull/254))

## 2026.10.26 - 2026-10-26

### Added

- Resume authorized question changes from an admitted cursor ([pm-web-resume-packets](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-resume-packets.toon))

### Fixed

- Point the npm homepage at the package's website and link the author ([pm-web-vkji](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-vkji.toon))

### Dependencies

- Bump jscpd ([#264](https://github.com/unbraind/pm-web/pull/264))

## 2026.10.25 - 2026-10-25

### Added

- Inspect backend operations and review inputs without executing changes ([pm-web-zmbx](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-zmbx.toon))

### Security

- Restore production audit after the body-parser compressed-request advisory ([pm-web-5ll5](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-5ll5.toon))

### Other

- Reconcile stale in-progress tracker records (2026-10-23) ([pm-web-reconcile-1023](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-reconcile-1023.toon))

### Dependencies

- Bump the codeql-action group with 2 updates ([#253](https://github.com/unbraind/pm-web/pull/253))

## 2026.10.24 - 2026-10-24

### Added

- Restyle every pm-web screen in the Triplicate brand and show live collaborator copies ([pm-web-i0td](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-i0td.toon))
- Resolve human-agent decisions in a shared inbox ([pm-web-64ke](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-64ke.toon))
- View consented agent questions, context receipts and evidence gaps ([pm-web-7ppe](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-7ppe.toon))

### Fixed

- CI browser baseline omits dist declarations required by contract explorer ([pm-web-12wg](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-12wg.toon))
- Make temporary CLI fixtures independent of inherited ESM package scope ([pm-web-sspv](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-sspv.toon))
- Include pm-memory and pm-rlm in the package catalog and fleet snapshot ([pm-web-7u2y](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-7u2y.toon))
- Reduce quadratic background force-layout cost for large browser graphs ([pm-web-68ig](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-68ig.toon))
- Document verified public registry activation and source prerequisites ([pm-web-install-routes-1022](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-install-routes-1022.toon))

### Dependencies

- Bump the pm-toolchain group across 1 directory with 4 updates ([#244](https://github.com/unbraind/pm-web/pull/244))

## 2026.10.23 - 2026-10-23

### Added

- List pm-swarm in the package catalog as an unreleased fleet package ([pm-web-t2oi](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-t2oi.toon))
- Measure real-time collaboration capacity with mixed writers ([pm-web-lh4b](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-lh4b.toon))
- Skip unchanged history reads in real-time project watchers ([pm-web-bazs](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-bazs.toon))

### Changed

- Enable the gated pm-github issue sync and remove the braces chain ([pm-web-gated-issue-sync](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-gated-issue-sync.toon))
- Adopt pm-github 2026.10.16: default-branch-safe gated sync and daily gated closeout PRs ([pm-web-e6s4](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-e6s4.toon))

### Fixed

- pm-web plan routes pass plan-level flags to step subcommands, so adding or editing a plan step never reaches the step ([pm-web-i1mr](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-i1mr.toon))
- pm-web plan link and unlink routes omit the required step positional, so both always fail with a usage error ([pm-web-t0mu](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-t0mu.toon))
- pm-web test-add route passes a token shape the CLI rejects, so linking a test from the UI always fails ([pm-web-957x](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-957x.toon))
- pm-web close-many previews and closes the whole project instead of only open items ([pm-web-culw](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-culw.toon))
- Graph auto-sync provisions an extension before checking whether Neo4j is configured ([pm-web-4fgv](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-4fgv.toon))
- Spawn fallback inherits a foreign PM_PATH and writes outside the requested project ([pm-web-juk7](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-juk7.toon))
- Coverage configuration failures leave stale accepted reports ([pm-web-sblf](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-sblf.toon))
- The package catalog went stale when pm-rl gained a hooks capability ([pm-web-bw5d](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-bw5d.toon))
- Surface optional package requirements for maintenance command routes ([pm-web-pep7](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-pep7.toon))
- Deduplicate committed realtime facts across HTTP, watcher and peer delivery ([pm-web-4f52](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-4f52.toon))
- Detached startup reports started after its child dies ([pm-web-xo0i](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-xo0i.toon))
- Await asynchronous ledger settlement in the concurrent writer regression ([pm-web-gy4k](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-gy4k.toon))
- Update pm-web production ip-address dependency past 10.5.0 advisories ([pm-web-k77v](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-k77v.toon))
- jscpd 5.3.2 exposes pm-web zero-duplication failures ([pm-web-8jjr](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-8jjr.toon))
- Refresh proxy-addr lockfile to clear the critical production audit advisory ([pm-web-6ama](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-6ama.toon))
- Resolve pm-web full development audit through unpatched braces and fast-glob ([pm-web-xucb](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-xucb.toon))
- Server hangs/cryptic error when DATABASE_URL is unset ([pm-web-onv4](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-onv4.toon))
- The release job authenticated with a stored npm token that expired, so publishing stopped while every other gate stayed green ([pm-web-dtdp](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-dtdp.toon))
- A release run bumped and committed a new version every night while publishing was impossible, because the only externally-failable step runs last ([pm-web-jvsx](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-jvsx.toon))

### Security

- GET graph installs or activates pm-graph and bypasses edit permission ([pm-web-jpa6](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-jpa6.toon))

### Other

- Babel parser pin test hardcodes 8.0.6 and fails every Dependabot bump ([pm-web-puwn](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-puwn.toon))
- Bring the pm-web HTTP route layer under real-Postgres integration coverage ([pm-web-9ulj](https://github.com/unbraind/pm-web/blob/main/.agents/pm/epics/pm-web-9ulj.toon))
- Enable GitHub CodeQL code scanning ([pm-web-auc2](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-auc2.toon))
- Consolidate unresolved spawn-overlap scheduling work into pm-web-qdhx ([pm-web-fhob](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-fhob.toon))
- Cover the routes/pm.ts command surface and the index/server bootstrap in pm-web ([pm-web-ulgy](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-ulgy.toon))
- Implement 'pm web stop' command + pidfile-on-detach ([pm-web-odwq](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-odwq.toon))
- Restore changelog gates with the SDK full-list projection ([pm-web-fmby](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-fmby.toon))

### Dependencies

- Bump @babel/parser ([#233](https://github.com/unbraind/pm-web/pull/233))

## 2026.10.21 - 2026-10-21

No changes.

## 2026.10.20 - 2026-10-20

### Dependencies

- Bump the pm-toolchain group across 1 directory with 2 updates ([#227](https://github.com/unbraind/pm-web/pull/227))
- Bump eslint ([#228](https://github.com/unbraind/pm-web/pull/228))

## 2026.10.19 - 2026-10-19

### Closed

- Closed: Graph node dragging stops moving nodes after static worker layout change in \#216 ([pm-web-github-ec206b5ea075-218](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-github-ec206b5ea075-218.toon))

### Dependencies

- Bump the pm-toolchain group across 1 directory with 2 updates ([#221](https://github.com/unbraind/pm-web/pull/221))
- Bump the dependencies group with 2 updates ([#222](https://github.com/unbraind/pm-web/pull/222))

## 2026.10.18 - 2026-10-18

### Dependencies

- Bump the codeql-action group with 2 updates ([#219](https://github.com/unbraind/pm-web/pull/219))

## 2026.10.17 - 2026-10-17

No changes.

## 2026.10.15 - 2026-10-15

### Added

- Observable real-time collaboration with privacy-safe logs and live counters ([pm-web-m3d4](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-m3d4.toon))
- List pm-lint and pm-review in the package catalog and fail on catalog drift ([pm-web-s2zw](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-s2zw.toon))

### Dependencies

- Bump pm-graph ([#200](https://github.com/unbraind/pm-web/pull/200))
- Bump the dependencies group with 4 updates ([#201](https://github.com/unbraind/pm-web/pull/201))

## 2026.10.14 - 2026-10-14

### Fixed

- Refresh connected project viewers after the realtime database listener reconnects ([pm-web-gixc](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-gixc.toon))

## 2026.10.13 - 2026-10-13

### Fixed

- Command ownership check misses colliding handlers after separate-value global flags ([pm-web-github-ec206b5ea075-189](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-github-ec206b5ea075-189.toon))

## 2026.10.12 - 2026-10-12

### Added

- Preserve pm-graph export fidelity in observational graph reads ([pm-web-38n5](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-38n5.toon))

### Fixed

- The publish-attestation gate misses a publish routed through an unquoted shell variable ([pm-web-szow](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-szow.toon))
- Catalog fleet discovery misidentifies sibling package worktrees as extension packages ([pm-web-cqwm](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-cqwm.toon))
- Expose every public fleet package and run enabled extension commands ([pm-web-s99c](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-s99c.toon))

### Dependencies

- Bump @babel/eslint-parser ([#188](https://github.com/unbraind/pm-web/pull/188))
- Bump the codeql-action group across 1 directory with 2 updates ([#183](https://github.com/unbraind/pm-web/pull/183))
- Bump actions/setup-node from 7.0.0 to 7.1.0 ([#184](https://github.com/unbraind/pm-web/pull/184))

## 2026.10.11 - 2026-10-11

No changes.

## 2026.10.9 - 2026-10-09

### Dependencies

- Bump express-rate-limit ([#179](https://github.com/unbraind/pm-web/pull/179))

## 2026.10.8 - 2026-10-08

No changes.

## 2026.10.5 - 2026-10-05

### Fixed

- Two limiters counted one request twice, halving every published budget on the affected routes ([pm-web-s552](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-s552.toon))

### Security

- The per-IP rate limiter trusted a client-supplied forwarded address by default, so any caller could rotate a header to a fresh bucket ([pm-web-25nv](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-25nv.toon))
- Offline mutation queue is not bound to the originating account or idempotency key ([pm-web-ccie](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-ccie.toon))

### Other

- Auto-merge green Dependabot updates and group the pm toolchain into one daily PR ([pm-web-56no](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-56no.toon))

## 2026.9.26 - 2026-09-26

### Other

- Move pm-web's runtime dependency on pm CLI to 2026.9.23 ([pm-web-gbuc](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-gbuc.toon))
- Certify pm CLI 2026.9.23 and adopt the guarded pm-ops merge-driver launcher ([pm-web-75mz](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-75mz.toon))

## 2026.9.23 - 2026-09-23

### Fixed

- A publish that npm accepts late is reported as failed and the GitHub Release is skipped on bun mirror lag ([pm-web-0d60](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-0d60.toon))

### Other

- Certify pm CLI 2026.9.21 and move onto the canonical pm-ops merge-driver, lint and duplication gates ([pm-web-xoxk](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-xoxk.toon))

### Dependencies

- Bump @types/node from 26.6.1 to 26.6.2 ([#155](https://github.com/unbraind/pm-web/pull/155))

## 2026.9.18 - 2026-09-18

### Other

- Certify pm CLI 2026.9.17 ([pm-web-kl90](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-kl90.toon))
- Review codeql-action v4.38.0 into the pinned-action allowlist so the Dependabot group can merge ([pm-web-mv7l](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-mv7l.toon))

### Dependencies

- Bump openid-client from 6.8.7 to 6.8.8 ([#143](https://github.com/unbraind/pm-web/pull/143))
- Bump @types/node from 26.4.0 to 26.5.1 ([#144](https://github.com/unbraind/pm-web/pull/144))
- Bump express-rate-limit from 8.6.2 to 8.7.0 ([#145](https://github.com/unbraind/pm-web/pull/145))
- Bump pm-changelog from 2026.9.6 to 2026.9.13 ([#146](https://github.com/unbraind/pm-web/pull/146))
- Bump the codeql-action group across 1 directory with 2 updates ([#147](https://github.com/unbraind/pm-web/pull/147))

## 2026.9.13 - 2026-09-13

### Other

- Certify pm CLI 2026.9.12 and pm-ops 2026.9.11, and raise the extension compatibility floor with them ([pm-web-7brz](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-7brz.toon))

## 2026.9.11 - 2026-09-11

### Other

- Certify pm CLI 2026.9.10, raise the extension compatibility floor to match, and guard the auditor fixes ([pm-web-8ynl](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-8ynl.toon))

## 2026.9.9 - 2026-09-09

No changes.

## 2026.9.8 - 2026-09-08

### Added

- Prove that a write arriving from another surface reaches a connected subscriber ([pm-web-pi1i](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-pi1i.toon))

### Security

- Consume the canonical attestation gate instead of carrying a copy of it ([pm-web-tg1s](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-tg1s.toon))

### Other

- Harden the attestation consumer suite to match the rest of the converged fleet ([pm-web-qq0i](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-qq0i.toon))

### Dependencies

- Bump pm-ops from 2026.8.17 to 2026.9.2 ([#129](https://github.com/unbraind/pm-web/pull/129))
- Bump express-rate-limit from 8.6.2 to 8.7.0 ([#130](https://github.com/unbraind/pm-web/pull/130))
- Bump pm-changelog from 2026.8.30 to 2026.9.2 ([#131](https://github.com/unbraind/pm-web/pull/131))

## 2026.9.6 - 2026-09-06

### Dependencies

- Bump tsx from 4.23.12 to 4.23.13 ([#133](https://github.com/unbraind/pm-web/pull/133))

## 2026.9.5 - 2026-09-05

### Fixed

- The catalog completeness gate cannot fail in CI, and a package it should have caught has been missing since it was created ([pm-web-z1vm](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-z1vm.toon))

## 2026.9.1 - 2026-09-01

### Other

- Converge the pinned pm CLI on 2026.8.31 and drop the supplemental checks the SDK now owns ([pm-web-vz43](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-vz43.toon))

## 2026.8.31 - 2026-08-31

### Fixed

- GitHub issue imports accepted path traversal values that steered the project owner's token ([pm-web-po1s](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-po1s.toon))
- CodeQL action updates split into mutually blocking pull requests ([pm-web-lx5w](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-lx5w.toon))
- Regenerate the changelog after the release tag exists ([pm-web-a401](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-a401.toon))

### Security

- Same-site sibling origins bypass the cookie-authenticated CSRF guard ([pm-web-413z](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-413z.toon))

### Closed

- Closed: Pin pm-changelog 2026.8.30 before the next release ([pm-web-5ucr](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-5ucr.toon))

### Dependencies

- Bump @types/node from 26.2.0 to 26.4.0 ([#113](https://github.com/unbraind/pm-web/pull/113))

## 2026.8.29 - 2026-08-29

### Fixed

- Harden workflow publish scanning against YAML and reassignment bypasses ([pm-web-yafj](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-yafj.toon))
- A failed provenance publish silently falls back to an unattested one ([pm-web-f8hk](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-f8hk.toon))

### Closed

- Closed: Every public API route lacked rate limiting, leaving auth and write endpoints open to abuse and denial of service ([pm-web-8dk0](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-8dk0.toon))

## 2026.8.28 - 2026-08-28

### Fixed

- The health endpoint no longer reports ok: true when the database or projects volume is unreachable ([pm-web-u9mh](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-u9mh.toon))
- Mount the real /healthz handler in pm-web (Greptile P1 on PR \#105) ([pm-web-iocm](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-iocm.toon))
- The changelog gate stamps an untagged version with the current date, so its verdict flips every midnight with no commit ([pm-web-kcs1](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-kcs1.toon))
- Certify pm-web complete tracker reads and refresh the package catalog ([pm-web-crdr](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-crdr.toon))
- Docstring corrections: filters, graph-canvas, crypto, board, pm routes, project-watcher, sse, mutation-event-watcher ([pm-web-oehb](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-oehb.toon))
- Fix release publish-before-protected-main-push ordering ([pm-web-8l6j](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-8l6j.toon))

### Closed

- Closed: The identity gate deadlocks the one remediation its own failure message prescribes ([pm-web-1ggj](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-1ggj.toon))
- Closed: Authorize reachable-history privacy remediation before release ([pm-web-github-ec206b5ea075-96](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-github-ec206b5ea075-96.toon))

## 2026.8.17 - 2026-08-17

### Fixed

- The package catalog could silently omit a fleet package, and had already drifted from pm-ops capabilities ([pm-web-yqmi](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-yqmi.toon))

## 2026.8.14 - 2026-08-14

### Fixed

- The pm CLI dependency was an unpinned range in a package whose production image installs without dev dependencies ([pm-web-swb5](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-swb5.toon))

## 2026.8.10 - 2026-08-10

### Fixed

- SW mutation queue: IndexedDB read failure indistinguishable from empty queue ([pm-web-zz37](https://github.com/unbraind/pm-web/blob/main/.agents/pm/bugs/pm-web-zz37.toon))

### Other

- Adopt canonical pm-ops docstring gate and reach 100% docstring coverage ([pm-web-mglt](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-mglt.toon))

### Dependencies

- Bump @types/pg from 8.20.0 to 8.20.4 ([#83](https://github.com/unbraind/pm-web/pull/83))
- Bump tsx from 4.23.1 to 4.23.8 ([#82](https://github.com/unbraind/pm-web/pull/82))

## 2026.8.7 - 2026-08-07

### Fixed

- Serialize pm-web test schema bootstrap before parallel route suites ([pm-web-3u1v](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-3u1v.toon))

### Other

- Gate CI on strict tracked pm project health ([pm-web-yiym](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-yiym.toon))

## 2026.8.4 - 2026-08-04

### Fixed

- Absorb pm-cli 2026.8.3: realign in-process dispatch with the CLI envelope ([pm-web-3mn5](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-3mn5.toon))

### Other

- Resolve pm-changelog to the release that derives release dates in UTC ([pm-web-l6y1](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-l6y1.toon))

## 2026.8.3 - 2026-08-03

### Dependencies

- Bump pm-changelog from 2026.7.26 to 2026.7.29 ([#77](https://github.com/unbraind/pm-web/pull/77))
- Bump @types/node from 26.1.1 to 26.1.2 ([#78](https://github.com/unbraind/pm-web/pull/78))

## 2026.7.31 - 2026-07-31

### Fixed

- Release commits discard the rebuilt dist, so the git-install path serves the previous version ([pm-web-vm5g](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-vm5g.toon))

## 2026.7.30 - 2026-07-30

### Fixed

- Daily release failed: the release workflow ran the real-Postgres coverage gate with no database service ([pm-web-sqg5](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-sqg5.toon))

### Other

- Build the real-Postgres route harness and cover the pm-web access-control surface ([pm-web-dlbe](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-dlbe.toon))

## 2026.7.29 - 2026-07-29

### Added

- Run the test suite against TypeScript sources behind an uncheatable coverage gate ([pm-web-g6ac](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-g6ac.toon))
- Catalog every installable pm package including the authoring templates ([pm-web-xe0u](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-xe0u.toon))

### Other

- Adopt pm-cli 2026.7.29 ([pm-web-tvj1](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-tvj1.toon))
- Type the browser client against the server routes so public/src carries zero any ([pm-web-cvh5](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-cvh5.toon))

## 2026.7.28 - 2026-07-28

### Added

- Per-project package catalog so every pm package is installable from the web UI ([pm-web-28aw](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-28aw.toon))

### Fixed

- Require edit permission for package catalog mutations in pm-web ([pm-web-rknk](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-rknk.toon))

### Other

- Adopt pm-cli 2026.7.28 in the hosted web UI package ([pm-web-g7ed](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-g7ed.toon))

## 2026.7.27 - 2026-07-27

### Added

- Replace per-request pm processes with typed PmClient dispatch and cursor pagination ([pm-web-wyum](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-wyum.toon))

### Fixed

- web status/stop/doctor shadow the host-owned --json global and fail to register on pm-cli 2026.7.27 ([pm-web-snn2](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-snn2.toon))

### Other

- Move pm-web onto pm-cli 2026.7.26 and pm-changelog 2026.7.25 ([pm-web-orfk](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-orfk.toon))

## 2026.7.26 - 2026-07-26

### Added

- Full pm ecosystem production pass for pm-web ([pm-web-i98h](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-i98h.toon))
- Realtime mutation-event subscription replaces filesystem polling as the primary out-of-band change detector ([pm-web-vwaq](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-vwaq.toon))

### Other

- Enable governance duplicate-detection advisory mode and restore parent_reference=warn ([pm-web-0nc9](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-0nc9.toon))

### Dependencies

- Bump @unbrained/pm-cli from 2026.7.25 to 2026.7.26 ([#62](https://github.com/unbraind/pm-web/pull/62))

## 2026.7.25 - 2026-07-25

### Other

- Adopt --respect-item-release in changelog scripts and bump pm-changelog to 2026.7.24 ([pm-web-hgx4](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-hgx4.toon))
- project-watcher: bounded round-robin scan for projects beyond MAX_FILES_PER_PROJECT (8000) ([pm-web-acwm](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-acwm.toon))

## 2026.7.24 - 2026-07-24

### Added

- Cross-process real-time bus so pm-gpt/pm-mcp edits reach pm-web SSE clients (and scale across replicas) ([pm-web-2rek](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-2rek.toon))

### Fixed

- Hosted build: pm-web was un-redeployable — dedupe @unbrained/pm-cli to deps + align bundled pm-graph TS to ^7.0.2 ([pm-web-1h5b](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-1h5b.toon))

## 2026.7.23 - 2026-07-23

### Other

- Adopt pm field-aware merge driver for multi-agent branch-merge safety ([pm-web-94so](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-94so.toon))

### Closed

- Closed: Recommend pm merge reconcile (2026.7.22) over raw history-repair in Multi-agent merge safety docs ([pm-web-n1pm](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-n1pm.toon))

## 2026.7.22 - 2026-07-22

No changes.

## 2026.7.20 - 2026-07-20

### Dependencies

- Bump actions/setup-node from 6 to 7 ([#46](https://github.com/unbraind/pm-web/pull/46))
- Bump pm-changelog from 2026.7.12 to 2026.7.18 ([#47](https://github.com/unbraind/pm-web/pull/47))
- Bump tsx from 4.23.0 to 4.23.1 ([#48](https://github.com/unbraind/pm-web/pull/48))
- Bump @unbrained/pm-cli from 2026.7.16 to 2026.7.18 ([#49](https://github.com/unbraind/pm-web/pull/49))
- Bump @types/uuid from 10.0.0 to 11.0.0 ([#50](https://github.com/unbraind/pm-web/pull/50))

## 2026.7.18 - 2026-07-18

### Other

- Harden release bun-verify so registry-mirror lag cannot block the GitHub release ([pm-web-rwsr](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-rwsr.toon))

## 2026.7.17-1 - 2026-07-17

### Added

- Chinese (zh) locale for package-owned UI strings ([pm-web-t6v6](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-t6v6.toon))
- Spanish (es) locale for package-owned UI strings ([pm-web-2ut6](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-2ut6.toon))
- i18n plumbing + German locale for package-owned UI strings ([pm-web-y80b](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-y80b.toon))

## 2026.7.17 - 2026-07-16

### Added

- Point-in-time item view endpoint via SDK getItemAt ([pm-web-glqh](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-glqh.toon))

## 2026.7.13 - 2026-07-13

### Security

- Pin pm-web container dependencies and minimize build context ([pm-web-184g](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-184g.toon))
- Add generic self-hostable OIDC login ([pm-web-t03i](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-t03i.toon))

### Other

- Migrate hand-written public/sw.js and public/cookie-consent.js to TypeScript sources ([pm-web-qihk](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-qihk.toon))
- Make pm CLI execution non-blocking with bounded concurrency ([pm-web-ssma](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-ssma.toon))
- Separate public legal templates from hosted deployment notices ([pm-web-apu6](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-apu6.toon))

### Closed

- Closed: pm-runner uses spawnSync: every pm CLI call blocks the event loop, stalling SSE delivery and all requests under concurrent writes ([pm-web-github-ec206b5ea075-33](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-github-ec206b5ea075-33.toon))

## 2026.7.11 - 2026-07-11

### Dependencies

- Bump uuid from 14.0.0 to 14.0.1
- Bump @unbrained/pm-cli from 2026.7.5 to 2026.7.10
- Bump pm-changelog from 2026.6.30 to 2026.7.10
- Bump @types/bcryptjs from 2.4.6 to 3.0.0
- Bump pg from 8.21.0 to 8.22.0
- Bump actions/checkout from 6 to 7

## 2026.7.10 - 2026-07-10

### Fixed

- Fix release CI ordering (publish-before-tag) ([pm-web-v1pr](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-v1pr.toon))

### Removed

- Remove GitHub runners from private pm-web repo ([pm-web-y28b](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-y28b.toon))

### Security

- Restore pm-web release pipeline (mistaken runner removal 6691d413) ([pm-web-yjb2](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-yjb2.toon))
- Remove hard-coded dev JWT fallback ([pm-web-hvkc](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-hvkc.toon))

### Other

- Ecosystem release readiness pass 2026-07-06 ([pm-web-f9r8](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-f9r8.toon))
- Align Node engine with pm CLI runtime ([pm-web-ndeb](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-ndeb.toon))
- Generate pm-web package declarations and refresh bundled graph toolchain ([pm-web-1xkj](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-1xkj.toon))
- Regenerate CHANGELOG after pm close item ([pm-web-0ww0](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-0ww0.toon))

## 2026.6.14 - 2026-06-14

No changes.

## 2026.6.13-3 - 2026-06-13

No changes.

## 2026.6.13-2 - 2026-06-13

### Fixed

- npm publish 403: package name unscoped pm-web rejected (too similar to pmweb) — restore @unbrained/pm-web ([pm-web-kkyo](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-kkyo.toon))

## 2026.6.13-1 - 2026-06-12

### Fixed

- Server prints false success and hangs on EADDRINUSE (Express 5 listen callback receives the error) ([pm-web-7s9b](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-7s9b.toon))

### Other

- Daily Release fails at changelog:check: generate step uses prepend/since-previous-tag but check expects replace/all-release-tags ([pm-web-5myg](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-5myg.toon))

## 2026.6.13 - 2026-06-12

### Fixed

- Fix Daily Release: runs-on self-hosted has no registered runner, switch to ubuntu-latest ([pm-web-rzmv](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-rzmv.toon))

### Other

- Full-cycle hardening wave: pm-web ([pm-web-3x0r](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-3x0r.toon))
- Align pm-web with pm CLI 2026.6.12 release readiness ([pm-web-gtdz](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-gtdz.toon))
- Restore self-hosted daily release automation ([pm-web-hgjp](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-hgjp.toon))

## 2026.6.9 - 2026-06-09

### Added

- Normalize board and search behavior for real pm data ([pm-web-hzb0](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-hzb0.toon))

### Removed

- Restore CI and Daily Release workflows removed by no-runner policy misapplication ([pm-web-2xlv](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-2xlv.toon))

### Other

- Harden web release readiness checks ([pm-web-d5ef](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-d5ef.toon))
- Align package dependencies to pm CLI/SDK 2026.6.6 ([pm-web-9z1i](https://github.com/unbraind/pm-web/blob/main/.agents/pm/chores/pm-web-9z1i.toon))

## 2026.6.4 - 2026-06-04

### Added

- Add light/auto theme toggle, URL-state item filters, and iCal (.ics) calendar export ([pm-web-b6eo](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-b6eo.toon))

## 2026.6.2-1 - 2026-06-02

### Added

- Do NOT add the 'services' extension capability to pm-web ([pm-web-vyfp](https://github.com/unbraind/pm-web/blob/main/.agents/pm/decisions/pm-web-vyfp.toon))
- Add /healthz version + unit tests + README docs ([pm-web-edyj](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-edyj.toon))
- Introduce CommandError (numeric exitCode) for new handlers ([pm-web-9ycn](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-9ycn.toon))
- Deepen pm-web extension command surface (status/stop/doctor) + services-capability evaluation ([pm-web-7pxa](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-7pxa.toon))

### Other

- Implement 'pm web doctor' command ([pm-web-vyqb](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-vyqb.toon))
- Implement 'pm web status' command ([pm-web-8eqs](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-8eqs.toon))

## 2026.6.2 - 2026-06-02

### Added

- Add kanban board + full-text search data endpoints (contracts-driven) ([pm-web-9sno](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-9sno.toon))

## 2026.5.30 - 2026-05-30

### Other

- Keep pm-web published scoped as @unbrained/pm-web (not unscoped pm-web) ([pm-web-1qq4](https://github.com/unbraind/pm-web/blob/main/.agents/pm/decisions/pm-web-1qq4.toon))

### Closed

- Closed: Daily Release fails at changelog:check — version-format mismatch (padded tag vs npm version) ([pm-web-ysd5](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-ysd5.toon))

## 2026.5.29-1 - 2026-05-29

### Added

- Hands-on functional test pass 2026-05-29 (real data + Postgres) ([pm-web-ul0n](https://github.com/unbraind/pm-web/blob/main/.agents/pm/features/pm-web-ul0n.toon))

### Fixed

- Catalog npm link points to unpublished unscoped pm-web (404) ([pm-web-2wrz](https://github.com/unbraind/pm-web/blob/main/.agents/pm/issues/pm-web-2wrz.toon))

### Other

- Production-readiness audit 2026-05-28 ([pm-web-8u17](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-8u17.toon))

## 2026.5.29 - 2026-05-29

### Fixed

- Fix pm-web startup: drop private-infra DB host default + graceful Postgres-unreachable guidance ([pm-web-avpc](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-avpc.toon))

### Removed

- Remove obsolete notify-website-sync workflow (dispatched deleted companion deploy.yml -\> 422) ([pm-web-9m5w](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-9m5w.toon))

## 2026.5.28 - 2026-05-28

### Added

- Add publish retry + provenance fallback to release workflow ([pm-web-2s2i](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-2s2i.toon))

## 2026.5.27 - 2026-05-27

### Added

- Add bun-install verification to release workflow ([pm-web-mc5h](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-mc5h.toon))

### Fixed

- Fix notify-website-sync: drop misleading source_repo alias ([pm-web-egz2](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-egz2.toon))

### Other

- Scope npm package as @unbrained/pm-web ([pm-web-m1lf](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-m1lf.toon))

## 2026.5.26 - 2026-05-26

### Fixed

- ci: fix release workflow step ordering ([pm-web-hlh5](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-hlh5.toon))

### Security

- Remove hardcoded personal email default from pm-web source ([pm-web-mvu4](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-mvu4.toon))

### Other

- Release readiness hardening for pm-web ([pm-web-srg8](https://github.com/unbraind/pm-web/blob/main/.agents/pm/tasks/pm-web-srg8.toon))
