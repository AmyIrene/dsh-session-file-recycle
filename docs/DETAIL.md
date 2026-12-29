**English** | [简体中文](DETAIL.zh.md)

# Session and file recycle bin

The delete dialog offers complete presets and individual choices:

1. A conversation is either **moved to the recycle bin** or **permanently deleted**.
2. Files and directories can be **kept**, **recycled by selected category**, or **permanently deleted by selected category**.
3. The default is **Move everything to the recycle bin**. A preset sets the conversation action, file action, and categories, but the user still has to confirm.
4. Intermediate files are selected as a category; delivered files and classified directories are selected individually. A directory is handled as a whole tree.

Files can be recycled while the conversation is kept, and vice versa. Recycled items can be restored; permanent deletion cannot be undone.

The first screen shows the three presets, a summary, and **Customize or select manually…**. Individual actions, file scope, and manual-only items are inside the custom panel.

## Presets

| Preset | Conversation | File action | Automatically selected |
|---|---|---|---|
| Move everything to the recycle bin (default) | Move to bin | Recycle when something is selected; otherwise keep all files | Intermediate files plus delivered files independently verified as newly created solely by this conversation |
| Delete everything | Permanently delete | Permanently delete when something is selected; otherwise keep all files | The same set |
| Keep only delivered files — recycle (default method) | Move to bin | Recycle intermediate files when present; otherwise keep all files | Intermediate files only |
| Keep only delivered files — delete | Permanently delete | Permanently delete intermediate files when present; otherwise keep all files | Intermediate files only |

“This conversation” means the deletion set: the root conversation and included subagent and side conversations, but not surviving forks. A preset auto-selects only:

- **Intermediate files** that pass current checks;
- **Delivered files with independent creation evidence**: the creator belongs to the deletion set, no surviving known writer or inherited reference exists, the current fingerprint matches the ownership evidence, size and link checks pass, and the file is outside every classified directory. Older delivered files can be verified from historical creation evidence even when delivery protection kept them out of the intermediate-file ledger.

The **all** presets include the intermediate files and all eligible delivered files, but no other related files, no delivered files without independent creation evidence, and no classified directories. Unverifiable or classified-directory delivery files, all delivered program directories, all dependency directories, and other related files appear separately under manual-only selection. Applying a preset clears earlier manual selections of related files.

The two **Keep only delivered files** methods are variants of one preset. Switching between them is not a manual edit. Only clicking a preset restores preset highlighting. Editing the conversation action, file action, any category, manual files, or directory classifications switches the state to **Custom**; a manual combination that happens to match a preset does not restore it. Successful classification changes clear the preset and reset to the safe default of no conversation action and all files kept.

If the bin is unavailable or the default preset cannot be applied, the dialog becomes **Custom**, selects no conversation action, keeps all files, and explains why. If a preset selects no processable file, the file action falls back to keeping all files. Presets never select directories, so they are unaffected by directory cross-volume checks; explicit directory selection still performs those checks.

## Loading and consistency

Opening the dialog performs one full analysis of the session and related files, captures delivered-file checks and a lightweight directory listing, and stores that work as a snapshot. Switching a preset, category, or manual selection resolves selections against the same snapshot and issues another plan token without rescanning session logs or directories. A token still expires from the initial opening time. The snapshot is dropped after the token expires, after execution, or when classifications change. Manual file selections are still checked individually; delivered-file fingerprints are recalculated before execution.

Classified directories are initially validated and listed without recursively reading their contents. Until details are ready, the UI shows a reading label and disables their checkboxes. When the custom panel is open and the file action can affect files, the client requests counts, sizes, and summaries. The in-memory details cache lasts 30 seconds, coalesces concurrent requests for the same path, and is cleared by classification changes, deletion, or expiry. The details endpoint accepts only classification IDs from the current session, not arbitrary paths, and does not consume plan tokens.

Directory details are for display and preview selection. A missing summary is computed when a directory is selected, and final confirmation always recomputes the summaries of selected directories. Changed directory content causes a stale-plan error instead of deleting the changed items. Presets never select directories, so preset switching and file-only confirmation do not depend on directory scans.

## Delivered files, program directories, and dependency directories

- **Delivered files** come from `present` calls and `deliverables/presented` events of the conversation and its child conversations. They do not enter the intermediate candidate list. They are split into delivered files independently verified as newly created by this conversation and delivered files that require manual selection. The former can be selected by the **all** presets; the latter are manual-only. Delivered files may be outside the workspace.
- **Delivered program directories** and **program dependency directories** are explicitly classified by the user under **Classify directories…**. Classifications are stored per conversation root and apply to its session tree. A program directory contains the finished program; a dependency directory contains runtime environments, tools, or data it needs. The plugin never guesses dependency directories.
- The entire classified tree is excluded from intermediate candidates, and delivery files inside it are manual-only. Those delivery files are still listed. Selecting both a directory and a file inside it is deduplicated by union. No preset auto-selects a classified directory. Classified directories cannot nest; remove one root classification before changing its boundary.
- Classification itself never deletes anything. Only an explicit selection of a delivered program directory or dependency directory processes that protected content. Only eligible delivered files can be included by the **all** presets; other delivered files are manual-only. Explicit selection overrides sharing/change protections from automatic candidacy, but filesystem roots, the home directory, workspace roots, protected system locations, and symbolic-link roots remain forbidden.
- If a classified directory changes its file count, total size, structure, or classification between preview and execution, execution returns a stale-plan error. A delivered file modified after confirmation is kept and reported as changed.

## Which intermediate files are handled

The plugin combines live file-tool observation, text content reconstructed from logs, and creation-time attribution for conversation artifacts that do not need content reconstruction. Evidence is deduplicated. Live observation takes precedence over historical content verification, which takes precedence over creation-time inference.

A regular file becomes an **intermediate** automatic candidate only if all of these hold:

- There is explicit evidence that the file was created by a conversation being deleted, not merely read, modified, or inherited.
- For replayed text content, later operations permit complete reconstruction of the current content, and the content matches.
- For conversation artifacts, creation and last modification both fall inside a successful tool-execution window of the deletion set, and the fingerprint still matches confirmation time.
- No other surviving conversation created or wrote it, and no surviving fork inherited a reference. Later reads or previews by other conversations do not change creation ownership.
- The file is in a workspace used by the conversation, was explicitly delivered, previewed, or referenced in a log, or was found by scanning a named artifact directory.
- It is a regular file no larger than 64 MiB, not a link, directory, or special file.

Delivered files and classified directories do not enter the intermediate list. Delivered files are divided by ownership evidence into preset-eligible and manual-only groups. Directory categories are always explicitly selected by the user and no preset selects them.

A conversation continuing to write its own created file through supported file tools remains eligible. Pre-existing files, files that were only modified, files already present before the conversation, files created concurrently by another surviving conversation, files changed externally, unclassified directories, links, remote files, and DSH internal attachments do not become automatic intermediate candidates. Candidates retain a **history recovered** or **conversation artifact** source label and are checked again before processing.

Choosing **Keep** leaves files in place but stops this plugin from tracking them automatically. Other conversations will not automatically delete them using stale evidence.

Zero intermediate candidates does not disable file options; a preset that selects zero processable files falls back to keeping all files. The manual selector reads a host-generated catalog of related files: any type seen in logs, tool arguments, successful results, delivery events, image previews, local links, and verified conversation artifacts, including temporary previews outside the workspace. The client submits catalog identifiers and cannot enter arbitrary paths. Unrelated workspace files are not listed.

Automatically verified intermediate files and manual-only items are visually separated. Delivered files and classified directories have their own categories and do not appear in the **Other related files** picker; relevant entries are marked manual-only and placed in the manual-only area. Manual files may have existed before the conversation, belong to another conversation, be shared, or have been modified externally, so the UI warns explicitly. Manual selections do not enter automatic tracking and remain ordinary files after restoration. Manual files still undergo content checks; changes after selection are kept and reported.

Live tracking starts when a new conversation is created. If it reuses a previously created blank conversation, existing real conversation history determines whether it is treated as old; an empty shell is not mistaken for an old conversation. Live content verification, history verification, and time-attributed artifacts all go through the same confirmation and transaction path.

## Rebuilding from old logs

Old conversations are not identified by creation time. Conversations without a complete live ownership record, with tool calls before the plugin was enabled, or with gaps while the plugin was disabled rebuild from canonical logs on first preview or restoration. Blank conversations still start live tracking without an unnecessary historical scan.

Rebuilding processes the root and included subagent and side conversations in event order:

- Only each conversation's own events are replayed. A fork-inherited prefix is a reference, not creation behavior of the child.
- Working-directory changes are tracked, and relative paths are resolved against the directory at call time.
- Tool calls are paired with results; only successful mutations are accepted. Failed, denied, skipped, partial, or uncertain operations do not produce automatic candidates.
- Automatic rebuilding supports complete text creation and updates through `write`, incremental `edit` updates on complete known content, and syntactically valid, fully successful additions, updates, moves, and deletions in `apply_patch`. A partial patch or an unverifiable existing file is never reported as newly created.

Intermediate evidence falls into three levels:

1. **Automatic candidate**: logs prove creation by the deletion set, final modified content can be reconstructed and matches the file, and no other surviving conversation wrote it or surviving fork references it.
2. **Other related files**: the tool only modified an existing file, creation evidence is incomplete, content cannot be reconstructed, it was changed externally, or it is shared with another surviving conversation. These appear only in manual selection.
3. **Unrecoverable**: the file is missing, escaped the workspace directory, is a link or special file, exceeds the size limit, or cannot be located from logs. It is not shown as an executable candidate.

Rebuilding inspects writes and inherited references across all known conversation logs. If another surviving conversation wrote the same file, or a surviving fork inherited a relevant write, it is not an automatic intermediate candidate. If that conversation is also in the deletion set, it does not block. When other known conversation logs cannot be read, historical automatic candidates are not promoted, so shared ownership is not missed. A shell command that explicitly names an already reconstructed candidate also downgrades it to uncertain and manual-only.

Rebuild results are stored in a per-session cache and incrementally replayed from the canonical log revision, event count, and last event. Repeated previews, plugin reloads, or conversation restoration do not duplicate files or counts. A shortened log, incompatible header, or event gap triggers a full rebuild. Rebuilt sessions enter live tracking, and subsequent tool results use the live ownership ledger. Rebuilding updates only plugin caches. It does not modify session logs or scan or rewrite workspace files.

Shell output generated without a structured file path, files created by MCP or custom tools, remote files, and unclassified directories remain unavailable to automatic reconstruction. Merely existing in the workspace does not make a file a conversation artifact; use explicit directory classification for those.

## Any file type and creation-time ownership

Logs also collect file references from successful tool results: delivery events, preview images, structured path fields, patch paths, local paths clearly present in shell commands and successful output, and local delivery links. Script outputs not named individually in logs are discovered through metadata in the session working directory. This scan reads only type, creation time, and modification time, not content. Previews in system temporary directories explicitly named by logs are checked separately.

A conversation artifact requires both creation and last modification inside the “tool call started through result completed” window of a successful execution in the deletion set, with about two seconds of clock tolerance. Merely appearing in a conversation, or being created earlier and modified later, is not enough. A surviving conversation in the same directory with an overlapping successful tool window also creates uncertainty. Failed, denied, skipped, or read-only calls provide no creation window. Named temporary preview directories are scanned only for direct files, not browser profiles or caches.

The first promotion to a conversation artifact records the current fingerprint. Later scans update references but not the fingerprint; changes after preview keep the file and report it. Binary files and images do not need text reconstruction. Files created by shell scripts without any log or workspace clue cannot be found; the plugin does not scan the entire disk, home directory, or unrelated workspaces. DSH attachment stores, session data, plugin data, recycle bins, and system directories are always excluded.

## Recycle-bin location and layout

On Windows the default root is `deepseekharness recycle bin` at the root of the DSH installation drive. For a DSH installation on D:, that is `D:\deepseekharness recycle bin`. On other platforms the default is `~/.dsh-session-file-recycle/recycle-bin`. Resolution order is: a saved plugin setting, an explicit startup `recycleRoot` override, then the platform default.

**Recycle-bin settings** on the recycle-bin page accepts an absolute directory, saves it, or restores the default. **Choose folder…** opens DSH's directory flow — the native OS chooser on the local Desktop, or the in-app directory browser in remote Web mode — and fills the selected path into the field for review before saving. Before saving, the target must be a real, writable directory, not a symbolic link, not a filesystem root, home directory, protected DSH or system location, and not nested inside another known recycle bin. The entry remains available when the current location is unusable. Changing the location invalidates pending delete plans and waits for active operations through the serialized queue.

Changing the location only changes the directory used for future operations. It never moves, copies, or deletes anything in the old directory. Old items remain there and can be viewed again by switching back. The plugin never automatically migrates or removes an old bin directory.

Each delete operation creates `<bin root>\items\<operation id>\` containing:

- `manifest.json`: format version, title, original workspace, session list, original and stored paths, sizes, checksums or directory summaries, original times, ledger records, provenance, and phase. The current manifest version is 2; version 1 is still readable.
- `sessions`: the native session logs and headers used by the conversation.
- `files`: recycled files and copied copies.
- `directories`: whole-directory trees moved for directory recycling.

One operation may contain a conversation, files, directories, or a combination. The two UI tabs are views, not copies. Plugin storage holds classifications, tracking, the operation journal, and the location setting; recycle-bin contents are authoritative in manifests under the active directory. Current and previously used bin directories are excluded from file tracking. Session logs are unencrypted JSON and files retain their original content; anyone who can read the directory can read them.

## Restoring conversations

Before moving a conversation to the bin, the plugin stops and closes its runtime instances, reads complete canonical logs for the root and included subagent and side conversations, and stores headers, inheritance boundaries, title, workspace, archived, and pinned state in the item.

Restoration first verifies that the original workspace still exists, the original session IDs are free, and the manifest and checksums are intact. Failure leaves the item unchanged. Restoration uses DSH's session data interface to recreate a native session and then restores workspace membership and original state; it does not copy internal files directly into SQLite or JSONL backends. A restored conversation appears in its original workspace and opens automatically.

If creation, attachment, or state restoration fails, the created content is rolled back and the conversation remains in the bin.

## Restoring files

- On one volume, recycled files are atomically renamed into the bin. Across volumes they are copied, verified, and removed from the original location only after the conversation operation commits.
- Restoration never overwrites an existing path. The plugin verifies a temporary copy in the target directory before publishing it without conflict, and restores the saved modification time.
- An existing target, permission error, parent escaping its original root, or failed bin checksum leaves the file in the bin and reports why.
- Whole-directory recycling uses only rename on the same volume. If a directory and the current bin are on different volumes, the UI does not offer directory recycling; the directory can only be kept or permanently deleted. Restoration moves the whole tree back without splitting files and reports conflicts if the original path or its parents are occupied.
- Directories are rechecked for file count, total size, structure summary, and classification before execution. Changes after preview reject the operation and require reopening.
- Restored files no longer appear in the Files tab. Files already restored are not deleted when the bin is later emptied.

Conversations and files are independent. If only files are restored while their conversation remains in the bin or was permanently deleted, they return as ordinary files. If the matching conversation is restored later, or the conversation is restored first and files second, the plugin reactivates the original automatic tracking when both sides exist. Historical automatic candidates keep their history-recovered provenance; associated manual files remain manual and never become automatic through restoration.

## Permanent deletion and emptying

- Permanently deleting a recycled conversation discards only saved logs. Files already restored or left in the workspace are unaffected.
- Permanently deleting recycled files discards only bin copies. Content restored to the workspace is unaffected.
- Emptying the bin discards all conversation and file content in the bin.
- Files kept in the workspace never entered the bin, so emptying it does not delete them.

These operations cannot be undone and require explicit UI confirmation.

## Failure and recovery

Each confirmation first moves recoverable data to a safe place: logs go to a staging item, files to be recycled are completely moved or reliably copied, directories to be recycled are moved as whole trees, and files or directories to be permanently deleted go to hidden sibling staging names. Only after preparation succeeds does it call native conversation deletion. Explicit delivered-file and classified-directory selections use the same transaction path.

If native deletion fails, staged files and directories are restored and any uncommitted recycle item is rolled back. After native deletion succeeds, the plugin removes copied sources and finally removes directly deleted files or directories. If the process exits midway, the journal and whether the original conversation still exists decide whether to roll back or finish. A restored state that has not finished cleanup is not restored a second time.

Viewing, restoring, permanently deleting, and emptying the bin are serialized on the host. Routes still require an authenticated UI identity, and the plugin provides no model-callable tool.
