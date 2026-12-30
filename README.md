**English** | [简体中文](README.zh.md)

# Session and file recycle bin

`dsh-session-file-recycle` is a cleanup plugin for DeepSeek Harness (DSH). It adds a recycle bin to the left navigation and a **Delete conversation…** action after the native **Archive** action. Conversations, verified generated files, and manually classified or selected directories can be moved to the bin or permanently deleted together or separately.

On Windows the default location is `deepseekharness recycle bin` on the DSH installation drive, for example `D:\deepseekharness recycle bin`. Other systems default to the user's home directory. **Recycle-bin settings** on the recycle-bin page changes the location at any time.

## Features

- **Recoverable conversations, files, and directories.** The confirmation dialog chooses conversation and file actions separately. Items can be recycled or permanently deleted.
- **Three presets.** The default is **Move everything to the recycle bin**; the others are **Delete everything** and **Keep only delivered files**. Presets automatically select only files independently verified as newly created solely by this conversation, never classified directories.
- **Explicit protection.** Delivered files are listed separately. Delivered program directories and program dependency directories are classified explicitly by the user. Delivered files that cannot be verified or that sit in classified directories, all classified directories, and other related files appear only under **Manually select only**.
- **Recycle-bin management.** The **Recycle bin** page separates conversations from files. Restore, permanently delete, or empty each part; directories are restored as whole trees.
- **Configurable location.** Changing the location affects only items recycled later. Nothing in either directory is moved, copied, or deleted.
- **At-a-glance summary.** The processing summary shows how many intermediate files, delivered files, other associated files, and each kind of classified directory are selected. Directory rows also show how many files they contain.
- **Loading optimizations.** The delete dialog analyses the session once. Preset and selection changes reuse that prepared plan. Classified directory statistics load on demand, while final confirmation still rechecks fingerprints and directory summaries.

See [feature details](docs/DETAIL.md) for the complete rules.

## Compatibility and installation

Supported DSH range: `^0.4.0-rc.1` (the DSH 0.4.x line, including `0.4.0-rc.2`). The project is verified on Windows with DSH `0.4.0-rc.1`; version 0.8.5 was also verified on DSH `0.4.0-rc.2` for loading and running, including the delete-dialog summary and its updates when switching presets. There is no build step, third-party runtime package, or network service to install.

### From the plugin market

1. Install [dshmarket](https://github.com/dsh-market/dsh-market), then open **Plugins → Plugin market** in DSH.
2. Search for `dsh-session-file-recycle` and install it.
3. Refresh the page; if the host asks to reload the plugin list, follow the prompt to enable the plugin.

### Manual installation in the desktop app or Web profile

In the DSH desktop app, use **Plugins → Add plugin** and enter `dsh-session-file-recycle`. The desktop app uses its own `desktop` profile; do not use an external terminal with `--profile web` in its place.

For a command-line profile such as `dsh web`:

```sh
dsh plugin --profile <your-profile> add dsh-session-file-recycle
```

A release published less than 24 hours ago can be installed by naming its version, which avoids a package manager skipping it:

```sh
dsh plugin --profile <your-profile> add dsh-session-file-recycle@0.8.5
```

GitHub source installation also works because the package needs no build step:

```sh
dsh plugin --profile <your-profile> add github:AmyIrene/dsh-session-file-recycle
```

## Recycle-bin location

| System | Default location |
|---|---|
| Windows | `deepseekharness recycle bin` at the root of the DSH installation drive, for example `D:\deepseekharness recycle bin` |
| macOS / Linux | `~/.dsh-session-file-recycle/recycle-bin` |

- Open **Recycle bin → Recycle-bin settings** and click **Choose folder…** to pick a directory with the built-in folder chooser (the native chooser on Desktop, or the in-app browser on Web). You can also paste an absolute path, save it, or restore the default.
- Before saving, the plugin checks permissions and security. An unusable, protected, or overlapping location is rejected without switching.
- Changing the location only switches the directory used for future items. **Nothing in the previous directory is migrated, copied, or deleted.** Switch back to an old path to see its items again.
- If the configured location later becomes unavailable, the recycle-bin page still exposes settings so you can choose a working directory.
- This is a plugin-managed bin, **not the operating system recycle bin**. Saved conversations and files remain in their original unencrypted form. Do not treat it as a system-wide recycle bin or secure erase tool.

## What deletion handles

The first screen of the delete dialog shows the three presets and a summary. **Customize or select manually…** reveals individual conversation and file actions, file scope, and manual-only items.

| Preset | Conversation | Files and directories |
|---|---|---|
| Move everything to the recycle bin (default) | Move to the bin | Intermediate files and delivered files independently verified as newly created solely by this conversation; everything else is kept |
| Delete everything | Permanently delete | The same set as above, permanently deleted |
| Keep only delivered files | Move to the bin or permanently delete | Only intermediate files; all delivered files and classified directories are kept |

- A preset automatically selects only files independently verified as newly created solely by the deletion set (including included subagent and side conversations), not shared with another surviving conversation, unchanged since verification, and passing safety checks.
- Changing any individual option switches the state to **Custom**. Clicking a preset is the only way to return to a preset's highlight.
- Intermediate files can come from live file-tool observation, reconstructed old logs, or creation-time attribution for conversation artifacts. Size, links, path, and content are checked again before execution.
- Delivered files that are inside a classified directory, cannot be verified as independently created, or are otherwise related are manual-only. Other related files are manual-only as well.
- No preset automatically selects classified directories, and unclassified directories are never automatic candidates. Explicitly selecting a directory acts on its whole tree after checking the directory summary before execution.
- Choosing **Keep files** does not move them, but stops this plugin from tracking them automatically.
- Unclassified directories, workspace roots, filesystem roots, the home directory, protected system locations, and symbolic links remain restricted. Permanent deletion and emptying the bin are irreversible and are not a secure erase.

## Permissions and data

- The plugin reads DSH session logs and file metadata, and reads file content needed to verify fingerprints. It sends no data to external services and has no telemetry.
- The plugin keeps session ownership, file tracking, directory classifications, location settings, and the operation journal in its own DSH storage domain. Recycle-bin items live in the selected directory.
- The browser calls the host only through authenticated, same-origin DSH routes. The plugin adds no model-callable tools. Plugin code runs with the permissions of the current DSH process.
- Uninstalling the plugin does not automatically delete the recycle-bin directory or its files. After reinstalling, point the setting at the same location to read them again.

## Development

```sh
npm test
npm pack --dry-run
```

The project has no runtime dependencies. Tests use Node's built-in test runner and touch only temporary directories for filesystem cases. GitHub Actions runs the suite on Windows and Linux.

## License

Released under the [MIT License](LICENSE). The patch-parsing portions adapted from DSH/OpenAI, and their license notices, are described in [Third-party notices](THIRD_PARTY_NOTICES.md).

See [CHANGELOG.md](CHANGELOG.md) for version changes.
