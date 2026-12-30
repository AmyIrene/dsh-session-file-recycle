# Changelog

## [Unreleased]

### Documentation

- Recorded that version 0.8.5 is verified with DSH `0.4.0-rc.2`: the plugin loads and runs, the delete-dialog summary displays selected categories, and it updates when the preset changes.

## [0.8.5] - 2026-12-31

### Changed

- The delete dialog's processing summary now lists each selected file category with its count. Selected delivered-program and program-dependency directories also show how many files they contain.

## [0.8.1] - 2026-12-30

### Fixed

- Windows temporary directories reported with an 8.3 short name (for example `RUNNER~1`) are canonicalized before artifact-window discovery. Sibling files created in the same temporary directory are now recognized even when `TEMP` and the recorded references use different path forms.
- Temporary test fixtures now use canonical paths, so Windows and Unix runs compare stored paths in the same way.

## [0.8.0] - 2026-12-29

First public release.

### Added

- Recycle-bin settings on the recycle-bin page: view the current and default locations, save another directory, or restore the default. Changing the location affects only future recycled items.
- A **Choose folder…** button in recycle-bin settings uses DSH's directory flow (native OS chooser on Desktop, in-app browser on Web) and fills the selected path for review.
- Portable default layout: on Windows the recycle bin is created at `deepseekharness recycle bin` on the DSH installation drive; other platforms use `~/.dsh-session-file-recycle/recycle-bin`.
- English primary documentation with Simplified Chinese translations, package metadata for npm and DSH plugin discovery, and explicit third-party license notices.

### Changed

- Public package and Cordis row are now `dsh-session-file-recycle` / `session-file-recycle`, with a distinct authenticated route, so the plugin can coexist with session-delete plugins that use the older names.
- Existing ownership records remain in their original plugin storage domain.
- The recycle-bin location is read from saved settings for each operation rather than fixed at startup.

### Fixed

- A fixed `E:` path made recycling unavailable on machines with another drive layout.
- Changing recycle-bin locations no longer requires editing code, and old plans cannot execute after a location change.

### Security

- Package contents exclude development tests and private audit notes.
- Added the MIT license and the upstream MIT/Apache-2.0 notices for adapted patch parsing code.
