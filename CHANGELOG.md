# Changelog

Notable changes to galore. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Releases before v1.0.7 were tags without notes, and are not back-filled here.

## [v1.1.1] - 2026-11-30

This release moves galore onto tlex 1.2.2. There are no galore source changes since v1.1.0. Grammars that define the same `%define` name twice now behave differently, and the Changed section covers that case.

### Changed

- A grammar can repeat a `%define` name. Before, the second definition replaced the first. Now the name matches either definition, tried in the order the grammar gives them. Galore passes each `%define` to tlex's `Tokenizer.addVar` in `src/dsl.ts`, so it picks up tlex's fix for that call (tlex PR 7, tlex issue 5). Grammars that define each name once are unaffected.

### Dependencies

- tlex ^1.1.0 -> 1.2.2. tlex 1.2.0 adds `TokenBuffer.reset()`, and `addVar` keeps every definition added under a name.
- The docs site's Go modules move up: goutils v0.1.3 -> v0.1.16, s3gen v0.1.3 -> v0.1.9, templar v0.0.20 -> v0.1.4. The npm package is unaffected.

Full notes: [docs/releases/v1.1.1.md](docs/releases/v1.1.1.md)

## [1.1.0] - 2026-11-27

Full notes: `docs/releases/v1.1.0.md`.

### Added

- Parse tree nodes know where they came from in the input. A terminal keeps the token it was shifted from as `node.token`, and every node has `start` and `end`. A terminal takes its token's, and a non-terminal spans its first to its last child that covers any input. `end` is exclusive, like a token's, so a node's text is `input.substring(node.start, node.end)`. Both are null for a node that covers no input, such as an empty reduction. Rule handlers and `onReduction` see the spans of the children they reduce. Covers the LR, LL and GLR parsers.

## [1.0.7] - 2026-09-21

Full notes: `docs/releases/v1.0.7.md`.

### Fixed

- `parse()` starts from an empty token buffer, so a parse that throws no longer poisons every later parse on the same parser (issue 9, PR 10). Covers the LR, LL and GLR parsers.

### Changed

- Requires tlex `^1.1.0` for `TokenBuffer.reset()`, up from `*`.
- CI runs lint, build and tests on master and on every PR, across node 20 and 22. There was no CI before.

### Notes

- Consecutive `parse()` calls sharing one `Tape` no longer inherit an unconsumed peeked token, since a tape only moves forward.
