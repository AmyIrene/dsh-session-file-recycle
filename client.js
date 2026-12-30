/* Client half: native Session menu contribution, confirmation dialog, and result view. */
window.__ModuleLoader__.load({
  id: 'dsh-session-file-recycle',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'sessionFileRecycle'
    const listeners = new Set()
    let snapshot = { dialog: null }
    let localeService
    let clientContext
    let requestSeq = 0
    const initialLocale = {}

    const dictionaries = {
      en: {
        'menu.delete': 'Delete conversation…',
        'dialog.title': 'Delete conversation',
        'dialog.subtitle': 'Choose what happens to “{title}”.',
        'dialog.untitled': 'Untitled conversation',
        'dialog.loading': 'Checking the conversation and its generated files…',
        'dialog.loadFailed': 'Could not inspect this conversation.',
        'dialog.retry': 'Try again',
        'dialog.modeTitle': 'What should be deleted?',
        'dialog.conversation': 'Only the conversation',
        'dialog.conversationDesc': 'Delete the conversation records. Every workspace file stays where it is, and this conversation’s file ownership records are discarded.',
        'dialog.files': 'The conversation and eligible generated files',
        'dialog.filesDesc': 'Also delete {n} file(s) that this plugin can verify were newly created by this conversation and are still exclusively owned and unchanged.',
        'dialog.filesDisabled': 'No files qualify for automatic deletion. Only the conversation can be deleted.',
        'dialog.keepNote': 'Presets never select files without verified sole ownership, classified directories, links, oversized files, or other unsupported items. Where manual selection is allowed, those items need an explicit choice; hard safety rules still apply.',
        'dialog.warning': 'Deletion is permanent and cannot be undone. This is not a secure erase.',
        'dialog.filesToDelete': 'Files to delete automatically',
        'dialog.filesKept': 'Files that will be kept ({n})',
        'dialog.filesProtected': 'Files that cannot be deleted automatically ({n})',
        'dialog.conversationKeepsFiles': 'Because only the conversation will be deleted, these {n} verified file(s) will stay untouched:',
        'dialog.showKept': 'Why are some files kept?',
        'dialog.noKept': 'No generated files need to be kept.',
        'dialog.sessionsCount': 'Conversation records included: {n}',
        'dialog.cancel': 'Cancel',
        'dialog.choose': 'Select a handling method',
        'dialog.confirmConversation': 'Delete conversation only',
        'dialog.confirmFiles': 'Delete conversation and {n} file(s)',
        'dialog.working': 'Deleting…',
        'dialog.done': 'Done',
        'dialog.resultTitle': 'Deletion complete',
        'dialog.resultConversation': 'The conversation was deleted. No workspace files were touched.',
        'dialog.resultFiles': 'The conversation and {n} verified generated file(s) were deleted.',
        'dialog.resultSessions': 'Deleted conversation records: {n}',
        'dialog.keptTitle': 'Files kept',
        'dialog.pendingTitle': 'Files still awaiting final removal',
        'dialog.pendingNote': 'The conversation is gone, but these files could not be removed yet. The plugin will retry automatically when it next starts.',
        'dialog.retryCleanup': 'Retry file removal',
        'dialog.retryCleanupFailed': 'Could not retry final removal.',
        'dialog.close': 'Close',
        'dialog.reason.other-creator': 'created by a different conversation',
        'dialog.reason.shared-writer': 'also written by another existing conversation',
        'dialog.reason.shared-fork': 'referenced by an existing fork',
        'dialog.reason.shared-artifact': 'referenced or also created by another existing conversation',
        'dialog.reason.changed': 'content changed after it was generated',
        'dialog.reason.unsafe': 'not a plain regular file',
        'dialog.reason.link': 'has another hard link',
        'dialog.reason.too-large': 'too large for safe automatic deletion',
        'dialog.reason.unreadable': 'could not be read',
        'dialog.reason.outside': 'outside the allowed working directory',
        'dialog.error.stale-plan': 'This confirmation has expired or was already used. Open Delete conversation again.',
        'dialog.error.busy': 'Another deletion is already running. Wait for it to finish.',
        'dialog.error.not-found': 'This conversation no longer exists.',
        'dialog.error.unsupported': 'The configured session storage does not support permanent deletion.',
        'dialog.error.unsupported-origin': 'A subagent conversation must be deleted with the conversation that created it.',
        'dialog.error.stop-failed': 'The conversation could not be stopped, so nothing was deleted. Close its running work and try again.',
        'dialog.error.release-failed': 'The live conversation could not be released before deletion, so nothing was deleted.',
        'dialog.error.quarantine-failed': 'The generated files could not be safely staged, so nothing was deleted.',
        'dialog.error.native-delete-failed': 'Harness could not delete the conversation. The staged files were restored.',
        'dialog.error.restore-failed': 'The conversation deletion failed and some staged files need recovery.',
        'dialog.error.menu': 'Could not open the deletion dialog.',
        'dialog.error.bin-unavailable': 'The recycle bin is not available. The conversation and files were not changed.',
        'dialog.error.workspace-missing': 'The original workspace no longer exists, so the conversation remains in the recycle bin.',
        'dialog.error.session-exists': 'A conversation with the same identifier already exists. The recycle-bin item was not changed.',
        'dialog.error.not-available': 'This recycle-bin item is no longer available.',
        'dialog.error.corrupt-item': 'This recycle-bin item is incomplete or damaged.',
        'dialog.error.bad-item': 'This recycle-bin item identifier is invalid.',
        'dialog.conversationTitle': 'What should happen to the conversation?',
        'dialog.recycleConversation': 'Move conversation to the recycle bin',
        'dialog.recycleConversationDesc': 'Move it to the recycle bin so it can be restored later.',
        'dialog.deleteConversation': 'Permanently delete the conversation',
        'dialog.deleteConversationDesc': 'This cannot be undone.',
        'dialog.fileTitle': 'What should happen to generated files?',
        'dialog.keepFiles': 'Leave generated files unchanged',
        'dialog.keepFilesDesc': 'Keep every file in place and stop tracking these files automatically.',
        'dialog.recycleFiles': 'Move verified files to the recycle bin',
        'dialog.recycleFilesDesc': 'Move {n} verified file(s) into the recycle bin, where they can be restored later.',
        'dialog.deleteFiles': 'Permanently delete verified files',
        'dialog.deleteFilesDesc': 'Permanently delete {n} verified file(s). This cannot be undone.',
        'dialog.recycleUnavailable': 'The recycle bin is unavailable: {reason}',
        'dialog.pickFilesDesc': 'No automatic candidates yet. You can select files associated with this conversation manually.',
        'dialog.historyBadge': 'Recovered from history',
        'dialog.historyNote': 'Files marked “Recovered from history” were reconstructed from this conversation’s saved log. Their expected content is checked against the current file again before anything is processed.',
        'dialog.artifactBadge': 'Conversation artifact',
        'dialog.artifactNote': 'Files marked “Conversation artifact” were referenced or delivered by this conversation, and their creation and last modification fall inside its successful tool execution windows. Binary content is not reconstructed; the current file is fingerprinted and checked again before processing.',
        'dialog.pickFiles': 'Select files manually…',
        'dialog.manualFiles': 'Manually selected files',
        'dialog.manualWarning': 'Manually selected files may be pre-existing, shared, modified externally, or created outside the supported file tools. You are explicitly choosing them.',
        'dialog.noFilesSelected': 'No files are selected yet. Select files manually, or choose “Leave generated files unchanged”.',
        'dialog.tracking.untracked': 'This conversation’s file history has not been fully reconciled yet. Manual selection is available.',
        'dialog.tracking.no-auto-files': 'This conversation is tracked, but no automatic candidates were found. Shell output, edits to existing files, and files with changed/shared ownership need manual selection.',
        'dialog.tracking.available': 'These files have automatic ownership evidence. You can also select additional files manually.',
        'dialog.picker.title': 'Select files from this conversation',
        'dialog.picker.up': 'Up one level',
        'dialog.picker.empty': 'No other files from this conversation are available.',
        'dialog.picker.choose': 'Use selected files ({n})',
        'dialog.picker.cancel': 'Cancel',
        'dialog.picker.loading': 'Reading folder…',
        'dialog.picker.selected': '{n} file(s) selected',
        'dialog.picker.noWorkspace': 'No accessible workspace folder is recorded for this conversation.',
        'dialog.filesToRecycle': 'Files to move to the recycle bin',
        'dialog.filesToDelete': 'Files to delete permanently',
        'dialog.destination': 'Recycle bin: {path}',
        'dialog.warningRecoverable': 'Conversation and file choices are independent. Moving to the recycle bin can be undone until it is emptied. Permanent deletion cannot be undone. This is not a secure erase.',
        'dialog.actRecycle': 'Move conversation to recycle bin',
        'dialog.actDelete': 'Delete conversation permanently',
        'dialog.actPlusRecycleFiles': ' + move {n} file(s) to recycle bin',
        'dialog.actPlusDeleteFiles': ' + delete {n} file(s) permanently',
        'dialog.resultConversationRecycled': 'The conversation was moved to the recycle bin.',
        'dialog.resultConversationDeleted': 'The conversation was permanently deleted.',
        'dialog.resultFilesRecycled': '{n} file(s) were moved to the recycle bin.',
        'dialog.resultFilesDeleted': '{n} file(s) were permanently deleted.',
        'dialog.resultFilesUntouched': 'Generated files were left unchanged.',
        'dialog.resultOpenBin': 'You can restore items from Recycle bin.',
        'dialog.categoriesTitle': 'Choose file scope',
        'dialog.categoriesHint': 'Presets handle only files verified as newly created solely by this conversation. Other items can be selected manually.',
        'dialog.presetTitle': 'Handling',
        'dialog.presetAllRecycle': 'Move everything to the recycle bin',
        'dialog.presetAllRecycleDesc': 'Move the conversation and automatically eligible files to the recycle bin. They can be restored later.',
        'dialog.presetAllDelete': 'Delete everything permanently',
        'dialog.presetAllDeleteDesc': 'Permanently delete the conversation and automatically eligible files. This cannot be undone.',
        'dialog.presetKeepDelivered': 'Keep delivered files only',
        'dialog.presetKeepDeliveredDesc': 'Keep all delivered files and classified directories. Only intermediate files are handled.',
        'dialog.presetKeepRecycle': 'Move to recycle bin (default)',
        'dialog.presetKeepDelete': 'Delete permanently',
        'dialog.presetCustom': 'Custom',
        'dialog.presetDefaultBadge': 'Default',
        'dialog.presetMethodsLabel': 'Conversation and the rest',
        'dialog.presetScope': 'Presets only handle files verified as newly created solely by this conversation. Other items can be selected manually under Custom.',
        'dialog.presetEmptyFallback': 'No files can be handled automatically, so files will stay unchanged. The conversation still follows the selected method.',
        'dialog.presetFallbackBin': 'The recycle bin is unavailable. Switched to Custom; files are left unchanged.',
        'dialog.presetFallbackUnavailable': 'The default preset could not be applied. Switched to Custom; files are left unchanged.',
        'dialog.summaryTitle': 'Summary',
        'dialog.summaryConversationLabel': 'Conversation',
        'dialog.summaryFilesLabel': 'Files',
        'dialog.summaryNotChosen': 'Not chosen',
        'dialog.summaryFilesKeep': 'Leave unchanged',
        'dialog.summaryFilesRecycle': '{f} file(s) to the recycle bin',
        'dialog.summaryFilesRecycleDirs': '{f} file(s) and {d} directory(ies) to the recycle bin',
        'dialog.summaryFilesDelete': '{f} file(s) permanently deleted',
        'dialog.summaryFilesDeleteDirs': '{f} file(s) and {d} directory(ies) permanently deleted',
        'dialog.summaryNoFiles': 'No files to handle',
        'dialog.summaryCategoriesLabel': 'Selected categories',
        'dialog.summaryDirectoryCount': '{d} directory(ies) · {f} file(s) inside',
        'dialog.customOpen': 'Customize or choose manually…',
        'dialog.customContinue': 'Continue customizing',
        'dialog.customCollapse': 'Hide custom options',
        'dialog.customTitle': 'Custom handling',
        'dialog.customHint': 'Changing any option switches to Custom.',
        'dialog.fieldConversation': 'Conversation',
        'dialog.fieldFiles': 'Files',
        'dialog.segmentKeep': 'Leave unchanged',
        'dialog.segmentRecycle': 'Recycle',
        'dialog.segmentDelete': 'Delete permanently',
        'dialog.warningPermanent': 'This action permanently deletes content and cannot be undone.',
        'dialog.warningRecycle': 'Items in the recycle bin can be restored until it is emptied.',
        'dialog.confirmRecycle': 'Move to recycle bin',
        'dialog.confirmRecycleAll': 'Move everything to recycle bin',
        'dialog.confirmMixedRecycleDelete': 'Recycle conversation, permanently delete files',
        'dialog.confirmDeleteConversation': 'Delete conversation permanently',
        'dialog.confirmMixedDeleteRecycle': 'Delete conversation, recycle files',
        'dialog.confirmDeleteAll': 'Delete everything permanently',
        'dialog.manualZoneTitle': 'Manual selection only',
        'dialog.manualZoneHint': 'No preset selects these items. Selecting one switches to Custom.',
        'dialog.categoryNewDeliveredFiles': 'New delivered files',
        'dialog.categoryNewDeliveredFilesDesc': 'Verified as newly created solely by this conversation.',
        'dialog.categoryManualDeliveredFiles': 'Delivered files · choose manually',
        'dialog.categoryManualDeliveredFilesDesc': 'Not verified as this conversation’s own new output, or inside a classified directory.',
        'dialog.categoryManualOnlyBadge': 'Manual only',
        'dialog.presetReason.no-ownership': 'No proof this conversation alone newly created it',
        'dialog.presetReason.other-creator': 'Created by another conversation',
        'dialog.presetReason.shared-writer': 'Also written by another existing conversation',
        'dialog.presetReason.shared-reference': 'Referenced by another existing conversation',
        'dialog.presetReason.changed': 'Changed after it was produced',
        'dialog.presetReason.unreadable': 'Could not verify current content',
        'dialog.presetReason.classified': 'Inside a classified directory',
        'dialog.filesIntro': 'Choose how files should be handled.',
        'dialog.categoryIntermediate': 'Intermediate files',
        'dialog.categoryIntermediateDesc': 'Intermediate files that can be handled automatically.',
        'dialog.categoryDeliveredFiles': 'Delivered files',
        'dialog.categoryDeliveredFilesDesc': 'Files this conversation explicitly delivered.',
        'dialog.categoryDeliveredDirs': 'Delivered program directories',
        'dialog.categoryDeliveredDirsDesc': 'Manual only. Selecting a directory handles everything inside it.',
        'dialog.categoryDependencyDirs': 'Program dependency directories',
        'dialog.categoryDependencyDirsDesc': 'Manual only. Selecting a directory handles everything inside it.',
        'dialog.categoryManual': 'Other associated files',
        'dialog.categoryManualDesc': 'Related to other programs or conversations, or pre-existing/shared. Choose manually.',
        'dialog.categoryManualSelected': '{n} other file(s) selected',
        'dialog.categoryChooseOther': 'Choose other associated files…',
        'dialog.categoryProtected': 'Protected / unsupported files',
        'dialog.categoryProtectedDesc': 'These files are not processed automatically. Expand to see why.',
        'dialog.categoryCovered': 'Included with selected directory',
        'dialog.categoryUnavailable': 'Unavailable',
        'dialog.categoryFileItem': '{n} file(s) · {size}',
        'dialog.categoryDirectoryGroup': '{n} directory(ies) · {size}',
        'dialog.categoryDirectoryGroupCount': '{n} directory(ies)',
        'dialog.directoryLoading': 'Loading directory information…',
        'dialog.directoryLoadingShort': 'Loading…',
        'dialog.directoryDetailsFailed': 'Could not load directory information.',
        'dialog.directoryLoadFailedBadge': 'Load failed',
        'dialog.categoryDeliveredIn': '{n} delivered',
        'dialog.categoryDirectoryBadge': 'Directory',
        'dialog.categorySelectedSummary': 'Selected: {f} file(s), {d} directory(ies).',
        'dialog.categoryNoSelection': 'No categories are selected. Choose at least one category below, or leave all files unchanged.',
        'dialog.categoryEmpty': 'Nothing in this category.',
        'dialog.categoryMissingDelivered': '{n} delivered file(s) are no longer present.',
        'dialog.categoryCrossVolume': 'Cannot be recycled across volumes',
        'dialog.categorySources': 'live {live} · history {history} · artifact {artifact}',
        'dialog.categoryViewFiles': 'Show intermediate files',
        'dialog.categoryHideFiles': 'Hide intermediate files',
        'dialog.categoryLoadingFiles': 'Loading files…',
        'dialog.categoryLoadMore': 'Load more',
        'dialog.categoryFilesShown': 'Showing {shown} of {total}',
        'dialog.categoryNoFiles': 'No intermediate files.',
        'dialog.directoryManage': 'Classify directories…',
        'dialog.directoryTitle': 'Classify directories',
        'dialog.directoryDesc': 'Classified directories are protected by default and are shown as separate categories when deleting.',
        'dialog.directoryExisting': 'Current classifications',
        'dialog.directoryCandidates': 'Conversation directories',
        'dialog.directoryNoCandidates': 'No candidate directories were found.',
        'dialog.directoryDelivered': 'Delivered program',
        'dialog.directoryDependency': 'Program dependency',
        'dialog.directoryAddDelivered': 'Classify as delivered program',
        'dialog.directoryAddDependency': 'Classify as dependency',
        'dialog.directoryRemove': 'Remove classification',
        'dialog.directoryPath': 'Relative directory path',
        'dialog.directoryAdd': 'Add classification',
        'dialog.directorySave': 'Save and refresh',
        'dialog.directoryCancel': 'Cancel',
        'dialog.directorySaving': 'Saving…',
        'dialog.directoryNoWorkspace': 'No accessible workspace folder is recorded for this conversation.',
        'dialog.directoryEmpty': 'No directory is classified yet.',
        'dialog.directoryAlready': 'Already classified',
        'dialog.directoryAutoSave': 'Changes are saved immediately.',
        'dialog.selectionSaving': 'Saving selection…',
        'dialog.protectedOverride': 'Selecting delivered files or classified directories overrides the default protection.',
        'dialog.selectHint': 'Choose how to handle files to select a scope.',
        'dialog.actionRecycle': 'Move selected categories to the recycle bin',
        'dialog.actionDelete': 'Permanently delete selected categories',
        'dialog.actionRecycleDesc': 'Move {f} file(s) and {d} directory(ies) to the recycle bin. They can be restored later.',
        'dialog.actionDeleteDesc': 'Permanently delete {f} file(s) and {d} directory(ies). This cannot be undone.',
        'dialog.actionNoSelection': 'Select at least one category below, or choose “Leave all files unchanged”.',
        'dialog.actionRecycleCrossVolume': 'The recycle bin is on another volume, so selected directories cannot be recycled.',
        'dialog.actPlusRecycleSelection': ' + recycle {f} file(s) / {d} directory(ies)',
        'dialog.actPlusDeleteSelection': ' + delete {f} file(s) / {d} directory(ies)',
        'dialog.resultRecycledSelection': '{f} file(s) and {d} directory(ies) were moved to the recycle bin.',
        'dialog.resultDeletedSelection': '{f} file(s) and {d} directory(ies) were permanently deleted.',
        'dialog.resultKeptFiles': 'Files kept: {n}',
        'dialog.error.selection-invalid': 'Some selected files are no longer available. Reopen Delete conversation.',
        'dialog.error.cross-volume': 'A selected directory cannot be moved to a recycle bin on another volume.',
        'dialog.error.bad-request': 'The selection is invalid.',
        'page.directoryBadge': 'Directory',
        'page.directoryProvenance': 'Delivered program directory',
        'page.dependencyProvenance': 'Program dependency directory',
        'page.directoryFileCount': '{n} file(s), {d} directory(ies) · {size}',
        'page.restoredSelection': 'Restored {f} file(s) and {d} directory(ies).',
        'nav.recycle': 'Recycle bin',
        'page.title': 'Recycle bin',
        'page.subtitle': 'Restore conversations and generated files, or remove them permanently.',
        'page.path': 'Folder: {path}',
        'page.refresh': 'Refresh',
        'page.settingsButton': 'Recycle-bin settings',
        'page.settingsTitle': 'Recycle-bin settings',
        'page.settingsSubtitle': 'Choose where future recycled items are stored.',
        'page.settingsCurrent': 'Current location: {path}',
        'page.settingsDefault': 'Default location: {path}',
        'page.settingsPathLabel': 'Recycle-bin directory',
        'page.settingsPlaceholder': 'Full directory path',
        'page.settingsHint': 'Changing the location affects only items recycled later. It does not move, copy, or delete anything in either directory; switch back to an old path to view its items again.',
        'page.settingsManyItems': 'The current recycle bin has {n} item(s). They will stay in their current directory.',
        'page.settingsUnavailable': 'The current location is unavailable: {reason}',
        'page.settingsRequired': 'Enter a directory path.',
        'page.settingsSaving': 'Saving…',
        'page.settingsResetting': 'Restoring…',
        'page.settingsSave': 'Save location',
        'page.settingsReset': 'Restore default',
        'page.settingsChooseFolder': 'Choose folder…',
        'page.settingsPickFailed': 'Could not open the folder picker.',
        'page.settingsSaved': 'The recycle-bin location was updated. Existing items were not moved.',
        'page.settingsResetDone': 'The default recycle-bin location was restored. Existing items were not moved.',
        'page.settingsFailed': 'Could not change the recycle-bin location.',
        'page.conversations': 'Conversations',
        'page.files': 'Files',
        'page.historyProvenance': 'Recovered from history',
        'page.artifactProvenance': 'Conversation artifact',
        'page.emptyConversations': 'No conversations in the recycle bin.',
        'page.emptyFiles': 'No generated files or directories in the recycle bin.',
        'page.conversationCount': '{n} conversation record(s)',
        'page.fileCount': '{n} file(s) · {size}',
        'page.workspace': 'Original workspace: {title}',
        'page.noWorkspace': 'No workspace recorded',
        'page.archived': 'Archived before deletion',
        'page.pinned': 'Pinned before deletion',
        'page.restoreConversation': 'Restore conversation',
        'page.restoreConversationOnly': 'Restore conversation only',
        'page.restoreFiles': 'Restore files',
        'page.restoreAll': 'Restore conversation and files',
        'page.showFiles': 'Show {n} item(s)',
        'page.deleteConversation': 'Delete conversation permanently',
        'page.deleteFiles': 'Delete files permanently',
        'page.emptyTrash': 'Empty recycle bin',
        'page.confirmDeleteConversation': 'Permanently delete the saved conversation? Files already restored or left in the workspace are not affected.',
        'page.confirmDeleteFiles': 'Permanently delete the saved file and directory copies? Items already restored are not affected.',
        'page.confirmEmpty': 'Permanently delete everything in the recycle bin? Conversations and files in the bin cannot be restored afterwards.',
        'page.confirm': 'Delete permanently',
        'page.cancel': 'Cancel',
        'page.busy': 'Working…',
        'page.restoredConversation': 'The conversation was restored to its original workspace.',
        'page.restoredFiles': 'Restored {n} file(s).',
        'page.filesConflicts': '{n} file(s) stayed in the recycle bin:',
        'page.deleted': 'Permanently removed from the recycle bin.',
        'page.emptyDone': 'The recycle bin was emptied.',
        'page.loadFailed': 'Could not read the recycle bin.',
        'page.binUnavailable': 'The recycle bin is unavailable: {reason}',
        'page.corrupt': '{n} damaged item(s) were skipped.',
        'page.pendingOriginalRemoval': 'A duplicate still exists at the original path; it has not been overwritten.',
        'dialog.error.generic': 'The deletion request failed.',
      },
      zh: {
        'menu.delete': '删除会话…',
        'dialog.title': '删除会话',
        'dialog.subtitle': '选择如何处理“{title}”。',
        'dialog.untitled': '未命名会话',
        'dialog.loading': '正在检查会话及其产生的文件…',
        'dialog.loadFailed': '无法检查这个会话。',
        'dialog.retry': '重试',
        'dialog.modeTitle': '要删除什么？',
        'dialog.conversation': '仅删除对话',
        'dialog.conversationDesc': '删除会话记录，工作区文件全部保持原位，同时作废这个会话的文件归属记录。',
        'dialog.files': '同时删除可确认归属的文件',
        'dialog.filesDesc': '另外删除 {n} 个文件：插件能确认它们由这个会话新建，现在仍只属于该会话且内容未变。',
        'dialog.filesDisabled': '目前没有文件符合自动删除条件，只能仅删除对话。',
        'dialog.keepNote': '预设不会自动选择没有可靠单独归属证据的文件、任何已归类目录、链接、超大文件或其他不支持的项目。允许手动选择时也必须由你明确勾选；硬性安全限制仍然有效。',
        'dialog.warning': '删除后无法恢复。这不是安全擦除。',
        'dialog.filesToDelete': '将自动删除的文件',
        'dialog.filesKept': '将保留的文件（{n}）',
        'dialog.filesProtected': '不能自动删除的文件（{n}）',
        'dialog.conversationKeepsFiles': '因为只删除对话，这 {n} 个可确认归属的文件也会保持不动：',
        'dialog.showKept': '为什么保留这些文件？',
        'dialog.noKept': '没有需要保留的已产生文件。',
        'dialog.sessionsCount': '包含的会话记录：{n} 条',
        'dialog.cancel': '取消',
        'dialog.choose': '请选择处理方式',
        'dialog.confirmConversation': '仅删除对话',
        'dialog.confirmFiles': '删除会话和 {n} 个文件',
        'dialog.working': '正在删除…',
        'dialog.done': '完成',
        'dialog.resultTitle': '删除完成',
        'dialog.resultConversation': '对话已删除，工作区文件均未改动。',
        'dialog.resultFiles': '对话和 {n} 个可确认归属的文件已删除。',
        'dialog.resultSessions': '已删除的会话记录：{n} 条',
        'dialog.keptTitle': '保留的文件',
        'dialog.pendingTitle': '仍待最终清除的文件',
        'dialog.pendingNote': '对话已删除，但这些文件还不能立即清除。插件会在下次启动时自动重试。',
        'dialog.retryCleanup': '重试清除文件',
        'dialog.retryCleanupFailed': '无法重试最终清除。',
        'dialog.close': '关闭',
        'dialog.reason.other-creator': '由另一个会话创建',
        'dialog.reason.shared-writer': '也被另一个仍存在的会话写入',
        'dialog.reason.shared-fork': '被仍存在的 fork 引用',
        'dialog.reason.shared-artifact': '被其他仍存在的对话引用或同时创建',
        'dialog.reason.changed': '生成后内容已变化',
        'dialog.reason.unsafe': '不是普通文件',
        'dialog.reason.link': '还有其他硬链接',
        'dialog.reason.too-large': '文件过大，不适合安全自动删除',
        'dialog.reason.unreadable': '无法读取',
        'dialog.reason.outside': '不在允许的工作目录内',
        'dialog.error.stale-plan': '确认已过期或已使用，请重新打开“删除会话”。',
        'dialog.error.busy': '已有另一个删除操作正在进行，请等待它完成。',
        'dialog.error.not-found': '这个会话已经不存在。',
        'dialog.error.unsupported': '当前会话存储不支持永久删除。',
        'dialog.error.unsupported-origin': '子代理会话只能连同创建它的会话一起删除。',
        'dialog.error.stop-failed': '无法停止会话的运行任务，因此没有删除任何内容。请结束运行中的工作后重试。',
        'dialog.error.release-failed': '删除前无法释放仍在运行的会话；没有删除任何内容。',
        'dialog.error.quarantine-failed': '无法安全隔离待删文件，因此没有删除任何内容。',
        'dialog.error.native-delete-failed': 'Harness 删除会话失败，已隔离的文件已恢复。',
        'dialog.error.restore-failed': '删除会话失败，且部分已隔离文件需要恢复。',
        'dialog.error.menu': '无法打开删除确认框。',
        'dialog.error.bin-unavailable': '回收站不可用，对话和文件均未改动。',
        'dialog.error.workspace-missing': '原工作区已不存在，对话仍保留在回收站中。',
        'dialog.error.session-exists': '已存在相同标识的会话，回收站条目未改动。',
        'dialog.error.not-available': '这个回收站条目已不可用。',
        'dialog.error.corrupt-item': '回收站条目缺失或已损坏。',
        'dialog.error.bad-item': '回收站条目标识无效。',
        'dialog.conversationTitle': '如何处理对话？',
        'dialog.recycleConversation': '把对话移到回收站',
        'dialog.recycleConversationDesc': '移入回收站，之后可以还原。',
        'dialog.deleteConversation': '直接永久删除对话',
        'dialog.deleteConversationDesc': '执行后无法恢复。',
        'dialog.fileTitle': '如何处理对话产生的文件？',
        'dialog.keepFiles': '保留文件，不做处理',
        'dialog.keepFilesDesc': '所有文件留在原处，并不再自动追踪。',
        'dialog.recycleFiles': '把可确认归属的文件移到回收站',
        'dialog.recycleFilesDesc': '把 {n} 个可确认归属的文件移入回收站，之后可以还原。',
        'dialog.deleteFiles': '直接永久删除可确认归属的文件',
        'dialog.deleteFilesDesc': '永久删除 {n} 个可确认归属的文件，无法恢复。',
        'dialog.recycleUnavailable': '回收站不可用：{reason}',
        'dialog.pickFilesDesc': '没有自动候选；可以手动选择与该对话关联的文件。',
        'dialog.historyBadge': '历史记录恢复',
        'dialog.historyNote': '标为“历史记录恢复”的文件由该对话保存的日志重建。处理前会再次把还原出的预期内容与当前文件核对。',
        'dialog.artifactBadge': '对话产物',
        'dialog.artifactNote': '标为“对话产物”的文件在该对话中被引用或交付，并且创建时间和最后修改时间都落在该对话成功工具执行的时间段内。不会重建二进制内容；处理前会重新记录并核对当前文件指纹。',
        'dialog.pickFiles': '手动选择文件…',
        'dialog.manualFiles': '手动选择的文件',
        'dialog.manualWarning': '手动选择的文件可能是原有文件、共享文件、被外部程序修改的文件，或由不受支持的工具创建。由你明确选择处理它们。',
        'dialog.noFilesSelected': '还没有选中文件。请手动选择，或改为“保留文件，不做处理”。',
        'dialog.tracking.untracked': '该对话的文件历史尚未完成重建；可以手动选择文件。',
        'dialog.tracking.no-auto-files': '该对话已被追踪，但没有自动候选。脚本生成的文件、对已有文件的修改，以及归属变化或共享的文件需要手动选择。',
        'dialog.tracking.available': '这些文件具有自动归属证据；也可以额外手动选择其他文件。',
        'dialog.picker.title': '选择此对话涉及的文件',
        'dialog.picker.up': '上一级',
        'dialog.picker.empty': '这个对话没有其他可选文件。',
        'dialog.picker.choose': '使用选中的文件（{n}）',
        'dialog.picker.cancel': '取消',
        'dialog.picker.loading': '正在读取文件夹…',
        'dialog.picker.selected': '已选 {n} 个文件',
        'dialog.picker.noWorkspace': '该对话没有可访问的工作目录记录。',
        'dialog.filesToRecycle': '将移入回收站的文件',
        'dialog.filesToDelete': '将永久删除的文件',
        'dialog.destination': '回收站：{path}',
        'dialog.warningRecoverable': '对话和文件分别处理。移到回收站的内容在清空之前可以还原；直接删除和清空回收站都无法恢复。这不是安全擦除。',
        'dialog.actRecycle': '对话移入回收站',
        'dialog.actDelete': '永久删除对话',
        'dialog.actPlusRecycleFiles': '，并收 {n} 个文件到回收站',
        'dialog.actPlusDeleteFiles': '，并永久删除 {n} 个文件',
        'dialog.resultConversationRecycled': '对话已移到回收站。',
        'dialog.resultConversationDeleted': '对话已永久删除。',
        'dialog.resultFilesRecycled': '{n} 个文件已移到回收站。',
        'dialog.resultFilesDeleted': '{n} 个文件已永久删除。',
        'dialog.resultFilesUntouched': '产生的文件保持不动。',
        'dialog.resultOpenBin': '可以在左侧“回收站”中还原。',
        'dialog.categoriesTitle': '选择文件范围',
        'dialog.categoriesHint': '预设只处理能确认由本对话单独新产出的文件；其他项目可手动选择。',
        'dialog.presetTitle': '处理方式',
        'dialog.presetAllRecycle': '全部转入回收站',
        'dialog.presetAllRecycleDesc': '对话和可自动处理的文件一起回收，之后可以还原。',
        'dialog.presetAllDelete': '全部删除',
        'dialog.presetAllDeleteDesc': '对话和可自动处理的文件永久删除，无法恢复。',
        'dialog.presetKeepDelivered': '仅保留交付文件',
        'dialog.presetKeepDeliveredDesc': '保留全部交付文件和已归类目录，只处理中间文件。',
        'dialog.presetKeepRecycle': '移入回收站（默认）',
        'dialog.presetKeepDelete': '永久删除',
        'dialog.presetCustom': '自定义',
        'dialog.presetDefaultBadge': '默认',
        'dialog.presetMethodsLabel': '对话和其余内容',
        'dialog.presetScope': '预设只自动处理能确认由本对话单独新产出的文件；其他项目可在自定义中手动选择。',
        'dialog.presetEmptyFallback': '没有可自动处理的文件，文件将保持原样；对话仍按所选方式处理。',
        'dialog.presetFallbackBin': '回收站不可用，已切换到“自定义”。文件保持原样。',
        'dialog.presetFallbackUnavailable': '默认预设未能应用，已切换到“自定义”。文件保持原样。',
        'dialog.summaryTitle': '处理摘要',
        'dialog.summaryConversationLabel': '对话',
        'dialog.summaryFilesLabel': '文件',
        'dialog.summaryNotChosen': '尚未选择',
        'dialog.summaryFilesKeep': '保持原样',
        'dialog.summaryFilesRecycle': '{f} 个文件移入回收站',
        'dialog.summaryFilesRecycleDirs': '{f} 个文件、{d} 个目录移入回收站',
        'dialog.summaryFilesDelete': '{f} 个文件永久删除',
        'dialog.summaryFilesDeleteDirs': '{f} 个文件、{d} 个目录永久删除',
        'dialog.summaryNoFiles': '没有可处理的文件',
        'dialog.summaryCategoriesLabel': '已选类别',
        'dialog.summaryDirectoryCount': '{d} 个目录（含 {f} 个文件）',
        'dialog.customOpen': '自定义或手动选择…',
        'dialog.customContinue': '继续自定义',
        'dialog.customCollapse': '收起自定义选项',
        'dialog.customTitle': '自定义处理方式',
        'dialog.customHint': '修改任一选项后会切换为“自定义”。',
        'dialog.fieldConversation': '对话',
        'dialog.fieldFiles': '文件',
        'dialog.segmentKeep': '保留原样',
        'dialog.segmentRecycle': '移入回收站',
        'dialog.segmentDelete': '永久删除',
        'dialog.warningPermanent': '此操作会永久删除内容，无法恢复。',
        'dialog.warningRecycle': '回收站中的内容在清空之前可以还原。',
        'dialog.confirmRecycle': '移入回收站',
        'dialog.confirmRecycleAll': '全部移入回收站',
        'dialog.confirmMixedRecycleDelete': '回收对话，永久删除文件',
        'dialog.confirmDeleteConversation': '永久删除对话',
        'dialog.confirmMixedDeleteRecycle': '永久删除对话，回收文件',
        'dialog.confirmDeleteAll': '全部永久删除',
        'dialog.manualZoneTitle': '仅手动选择',
        'dialog.manualZoneHint': '这些项目不会被预设自动选中；选择后切换为“自定义”。',
        'dialog.categoryNewDeliveredFiles': '本对话新产出的交付文件',
        'dialog.categoryNewDeliveredFilesDesc': '已确认由本对话单独新产出。',
        'dialog.categoryManualDeliveredFiles': '交付文件 · 需手动选择',
        'dialog.categoryManualDeliveredFilesDesc': '无法确认由本对话单独新产出，或位于已归类目录内。',
        'dialog.categoryManualOnlyBadge': '仅手动选择',
        'dialog.presetReason.no-ownership': '无法证明由本对话单独新产出',
        'dialog.presetReason.other-creator': '由其他对话创建',
        'dialog.presetReason.shared-writer': '也被其他仍存活的对话写入',
        'dialog.presetReason.shared-reference': '被其他仍存活的对话引用',
        'dialog.presetReason.changed': '生成后内容已变化',
        'dialog.presetReason.unreadable': '无法核对当前内容',
        'dialog.presetReason.classified': '位于已归类目录内',
        'dialog.filesIntro': '选择如何处理文件。',
        'dialog.categoryIntermediate': '中间文件',
        'dialog.categoryIntermediateDesc': '可由本对话自动处理的中间文件。',
        'dialog.categoryDeliveredFiles': '交付文件',
        'dialog.categoryDeliveredFilesDesc': '该会话明确交付的文件。',
        'dialog.categoryDeliveredDirs': '交付程序目录',
        'dialog.categoryDeliveredDirsDesc': '仅手动选择。选择整个目录会处理其中全部内容。',
        'dialog.categoryDependencyDirs': '程序依赖目录',
        'dialog.categoryDependencyDirsDesc': '仅手动选择。选择整个目录会处理其中全部内容。',
        'dialog.categoryManual': '其他关联文件',
        'dialog.categoryManualDesc': '与其他程序或对话相关，或预先存在、共享。只能手动选择。',
        'dialog.categoryManualSelected': '已选 {n} 个其他文件',
        'dialog.categoryChooseOther': '选择其他关联文件…',
        'dialog.categoryProtected': '受保护/不可处理文件',
        'dialog.categoryProtectedDesc': '这些文件不会自动处理，展开可查看原因。',
        'dialog.categoryCovered': '随已选目录处理',
        'dialog.categoryUnavailable': '不可用',
        'dialog.categoryFileItem': '{n} 个文件 · {size}',
        'dialog.categoryDirectoryGroup': '{n} 个目录 · {size}',
        'dialog.categoryDirectoryGroupCount': '{n} 个目录',
        'dialog.directoryLoading': '正在读取目录信息…',
        'dialog.directoryLoadingShort': '读取中…',
        'dialog.directoryDetailsFailed': '无法读取目录信息。',
        'dialog.directoryLoadFailedBadge': '读取失败',
        'dialog.categoryDeliveredIn': '包含 {n} 个交付文件',
        'dialog.categoryDirectoryBadge': '目录',
        'dialog.categorySelectedSummary': '已选：{f} 个文件，{d} 个目录。',
        'dialog.categoryNoSelection': '还没有选择类别。请在下方至少勾选一个类别，或选择“保留所有文件”。',
        'dialog.categoryEmpty': '这个类别里没有内容。',
        'dialog.categoryMissingDelivered': '有 {n} 个交付文件已经不存在。',
        'dialog.categoryCrossVolume': '跨卷，不能回收',
        'dialog.categorySources': 'live {live} · history {history} · artifact {artifact}',
        'dialog.categoryViewFiles': '查看中间文件',
        'dialog.categoryHideFiles': '收起中间文件',
        'dialog.categoryLoadingFiles': '正在读取文件…',
        'dialog.categoryLoadMore': '加载更多',
        'dialog.categoryFilesShown': '已显示 {shown} / {total}',
        'dialog.categoryNoFiles': '没有中间文件。',
        'dialog.directoryManage': '目录归类…',
        'dialog.directoryTitle': '目录归类',
        'dialog.directoryDesc': '归类目录默认受保护，删除时会作为单独类别列出。',
        'dialog.directoryExisting': '当前归类',
        'dialog.directoryCandidates': '会话涉及目录',
        'dialog.directoryNoCandidates': '没有找到可归类的目录。',
        'dialog.directoryDelivered': '交付程序',
        'dialog.directoryDependency': '程序依赖',
        'dialog.directoryAddDelivered': '归类为交付程序',
        'dialog.directoryAddDependency': '归类为依赖',
        'dialog.directoryRemove': '取消归类',
        'dialog.directoryPath': '相对目录路径',
        'dialog.directoryAdd': '添加归类',
        'dialog.directorySave': '保存并刷新',
        'dialog.directoryCancel': '取消',
        'dialog.directorySaving': '正在保存…',
        'dialog.directoryNoWorkspace': '该会话没有可访问的工作目录记录。',
        'dialog.directoryEmpty': '还没有归类目录。',
        'dialog.directoryAlready': '已归类',
        'dialog.directoryAutoSave': '修改会立即保存。',
        'dialog.selectionSaving': '正在保存选择…',
        'dialog.protectedOverride': '勾选交付文件或已归类目录会覆盖默认保护。',
        'dialog.selectHint': '选择处理文件的方式后，可指定文件范围。',
        'dialog.actionRecycle': '把所选类别移到回收站',
        'dialog.actionDelete': '永久删除所选类别',
        'dialog.actionRecycleDesc': '把 {f} 个文件、{d} 个目录移到回收站，之后可以还原。',
        'dialog.actionDeleteDesc': '永久删除 {f} 个文件、{d} 个目录，无法恢复。',
        'dialog.actionNoSelection': '请在下方至少选择一个类别，或选择“保留所有文件”。',
        'dialog.actionRecycleCrossVolume': '回收站在不同磁盘上，所选目录不能整体移入回收站。',
        'dialog.actPlusRecycleSelection': '，并回收 {f} 个文件 / {d} 个目录',
        'dialog.actPlusDeleteSelection': '，并永久删除 {f} 个文件 / {d} 个目录',
        'dialog.resultRecycledSelection': '{f} 个文件、{d} 个目录已移到回收站。',
        'dialog.resultDeletedSelection': '{f} 个文件、{d} 个目录已永久删除。',
        'dialog.resultKeptFiles': '已保留的文件：{n} 个',
        'dialog.error.selection-invalid': '部分所选文件已不可用，请重新打开“删除会话”。',
        'dialog.error.cross-volume': '所选目录无法整体移到其他磁盘上的回收站。',
        'dialog.error.bad-request': '所选内容无效。',
        'page.directoryBadge': '目录',
        'page.directoryProvenance': '交付程序目录',
        'page.dependencyProvenance': '程序依赖目录',
        'page.directoryFileCount': '{n} 个文件，{d} 个目录 · {size}',
        'nav.recycle': '回收站',
        'page.title': '回收站',
        'page.subtitle': '还原对话和产生的文件，或将它们永久移除。',
        'page.path': '目录：{path}',
        'page.refresh': '刷新',
        'page.settingsButton': '回收站设置',
        'page.settingsTitle': '回收站设置',
        'page.settingsSubtitle': '选择以后移入回收站的条目保存在哪里。',
        'page.settingsCurrent': '当前位置：{path}',
        'page.settingsDefault': '默认位置：{path}',
        'page.settingsPathLabel': '回收站目录',
        'page.settingsPlaceholder': '完整的目录路径',
        'page.settingsHint': '更改位置只影响以后移入回收站的内容，不会移动、复制或删除两个目录中的任何内容。切回旧路径即可再次查看其中的条目。',
        'page.settingsManyItems': '当前回收站有 {n} 个条目，它们会留在当前目录中。',
        'page.settingsUnavailable': '当前位置不可用：{reason}',
        'page.settingsRequired': '请输入目录路径。',
        'page.settingsSaving': '正在保存…',
        'page.settingsResetting': '正在恢复…',
        'page.settingsSave': '保存位置',
        'page.settingsReset': '恢复默认',
        'page.settingsChooseFolder': '选择文件夹…',
        'page.settingsPickFailed': '无法打开文件夹选择器。',
        'page.settingsSaved': '回收站位置已更新，原有条目未被移动。',
        'page.settingsResetDone': '已恢复默认回收站位置，原有条目未被移动。',
        'page.settingsFailed': '无法更改回收站位置。',
        'page.conversations': '对话',
        'page.files': '文件',
        'page.historyProvenance': '历史记录恢复',
        'page.artifactProvenance': '对话产物',
        'page.restoredSelection': '已还原 {f} 个文件、{d} 个目录。',
        'page.emptyConversations': '回收站里没有对话。',
        'page.emptyFiles': '回收站里没有产生的文件或目录。',
        'page.conversationCount': '{n} 条会话记录',
        'page.fileCount': '{n} 个文件 · {size}',
        'page.workspace': '原工作区：{title}',
        'page.noWorkspace': '未记录原工作区',
        'page.archived': '删除前已归档',
        'page.pinned': '删除前已置顶',
        'page.restoreConversation': '还原对话',
        'page.restoreConversationOnly': '仅还原对话',
        'page.restoreFiles': '还原文件',
        'page.restoreAll': '还原对话和文件',
        'page.showFiles': '查看 {n} 个项目',
        'page.deleteConversation': '彻底删除对话',
        'page.deleteFiles': '彻底删除文件',
        'page.emptyTrash': '清空回收站',
        'page.confirmDeleteConversation': '彻底删除保存的对话？已经还原或留在工作区的文件不受影响。',
        'page.confirmDeleteFiles': '彻底删除保存的文件和目录副本？已经还原的内容不受影响。',
        'page.confirmEmpty': '彻底删除回收站中的全部内容？删除后无法再还原其中的对话和文件。',
        'page.confirm': '永久删除',
        'page.cancel': '取消',
        'page.busy': '处理中…',
        'page.restoredConversation': '对话已还原到原工作区。',
        'page.restoredFiles': '已还原 {n} 个文件。',
        'page.filesConflicts': '有 {n} 个文件仍留在回收站：',
        'page.deleted': '已从回收站彻底移除。',
        'page.emptyDone': '回收站已清空。',
        'page.loadFailed': '无法读取回收站。',
        'page.binUnavailable': '回收站不可用：{reason}',
        'page.corrupt': '已跳过 {n} 个损坏的条目。',
        'page.pendingOriginalRemoval': '原路径仍有一份相同副本，未覆盖或强制删除。',
        'dialog.error.generic': '删除请求失败。',
      },
    }

    function emit() {
      snapshot = { dialog: snapshot.dialog }
      for (const listener of listeners) listener()
    }

    function setDialog(dialog) {
      snapshot = { dialog }
      emit()
    }

    function subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }

    function api(endpoint, body) {
      const url = new URL(`/api/session-file-recycle/${endpoint}`, document.baseURI)
      return fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }).then(async (response) => {
        let data
        try {
          data = await response.json()
        } catch {
          throw Object.assign(new Error(`HTTP ${response.status}`), { code: 'generic' })
        }
        if (!response.ok || data?.ok !== true) {
          throw Object.assign(new Error(data?.message || `HTTP ${response.status}`), { code: data?.code || 'generic' })
        }
        return data
      })
    }

    async function openDelete(sessionId, displayTitle) {
      const requestId = ++requestSeq
      setDialog({ phase: 'loading', requestId, sessionId, displayTitle, plan: null, error: null })
      try {
        let presetPlan
        try {
          const data = await api('preview', { sessionId, compact: true, preset: 'all' })
          if (snapshot.dialog?.requestId !== requestId) return
          presetPlan = data.plan
        } catch {
          const data = await api('preview', { sessionId, compact: true })
          if (snapshot.dialog?.requestId !== requestId) return
          setDialog({
            phase: 'choose',
            requestId,
            sessionId,
            displayTitle,
            plan: data.plan,
            error: null,
            initialState: { preset: null, conversation: null, file: 'keep' },
            initialNotice: 'dialog.presetFallbackUnavailable',
          })
          return
        }
        if (presetPlan?.selectionPreset !== 'all' || presetPlan.recycle?.available !== true) {
          let fallbackPlan
          if (presetPlan?.selectionPreset === 'all') {
            try {
              const data = await api('selection/set', {
                token: presetPlan.token,
                selection: {
                  intermediate: true,
                  deliveredFiles: [],
                  deliveredDirs: [],
                  dependencyDirs: [],
                  manualFiles: [],
                },
                compact: true,
              })
              if (snapshot.dialog?.requestId !== requestId) return
              fallbackPlan = data.plan
            } catch {}
          }
          if (fallbackPlan === undefined) {
            const data = await api('preview', { sessionId, compact: true })
            if (snapshot.dialog?.requestId !== requestId) return
            fallbackPlan = data.plan
          }
          setDialog({
            phase: 'choose',
            requestId,
            sessionId,
            displayTitle,
            plan: fallbackPlan,
            error: null,
            initialState: { preset: null, conversation: null, file: 'keep' },
            initialNotice: presetPlan?.recycle?.available === true
              ? 'dialog.presetFallbackUnavailable'
              : 'dialog.presetFallbackBin',
          })
          return
        }
        if (snapshot.dialog?.requestId !== requestId) return
        setDialog({
          phase: 'choose',
          requestId,
          sessionId,
          displayTitle,
          plan: presetPlan,
          error: null,
          initialState: {
            preset: 'all-recycle',
            conversation: 'recycle',
            file: planHasSelection(presetPlan) ? 'recycle' : 'keep',
          },
          initialNotice: null,
        })
      } catch (error) {
        if (snapshot.dialog?.requestId !== requestId) return
        setDialog({
          phase: 'error',
          requestId,
          sessionId,
          displayTitle,
          plan: null,
          error: { code: error?.code || 'generic', message: error?.message || String(error) },
        })
      }
    }

    async function leaveDeletedConversation(sessionId, deletedSessionIds) {
      const uiWorkspace = clientContext?.get?.('uiWorkspace')
      const workspaces = clientContext?.get?.('workspaces')?.list?.getSnapshot?.()
      const sessions = clientContext?.get?.('sessions')?.list?.getSnapshot?.()
      const archived = new Set(workspaces?.archivedSessionIds ?? [])
      const workspace = workspaces?.items?.find(item => item.sessionIds.includes(sessionId))
      const fallback = workspace?.sessionIds?.find(id => !deletedSessionIds.includes(id)
        && sessions?.byId?.[id] !== undefined && !archived.has(id))
      if (fallback !== undefined && uiWorkspace !== undefined) {
        uiWorkspace.openSession(fallback)
        await new Promise(resolve => window.setTimeout(resolve, 120))
        return true
      }
      if (workspace?.workspaceId !== undefined && uiWorkspace !== undefined) {
        await uiWorkspace.openWorkspace(workspace.workspaceId)
        return true
      }
      clientContext?.get?.('layout')?.selectPanel(null)
      return false
    }

    function TrashIcon() {
      return h('svg', {
        viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      },
      h('path', { d: 'M4 7h16' }),
      h('path', { d: 'M9 7V4.5h6V7' }),
      h('path', { d: 'M6.5 7l.8 12.5h9.4L17.5 7' }),
      h('path', { d: 'M10 11v5M14 11v5' }))
    }

    const css = `
      .sd-backdrop{position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.38)}
      .sd-dialog{width:min(640px,100%);max-height:min(86vh,820px);display:flex;flex-direction:column;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#111);border:1px solid var(--dsw-alias-border-l1,#d9d9d9);border-radius:14px;box-shadow:0 18px 60px rgba(0,0,0,.28);font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;overflow:hidden}
      .sd-dialog,.sd-dialog *{box-sizing:border-box}
      .sd-head{padding:20px 24px 10px;flex:none}
      .sd-title{margin:0;font-size:18px;line-height:1.35;font-weight:600;letter-spacing:-.01em}
      .sd-sub{margin:4px 0 0;color:var(--dsw-alias-label-secondary,#666);font-size:13px;overflow-wrap:anywhere}
      .sd-body{padding:4px 24px 18px;overflow:auto;flex:1 1 auto}
      .sd-foot{display:flex;justify-content:flex-end;align-items:center;gap:9px;padding:14px 24px 18px;border-top:1px solid var(--dsw-alias-border-l1,#ddd);flex:none;flex-wrap:wrap}
      .sd-section{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,#666);margin:18px 0 8px}
      .sd-section:first-child{margin-top:6px}
      .sd-section-row{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:16px 0 8px}
      .sd-section-row .sd-section{margin:0}
      .sd-count{margin:2px 0 12px;color:var(--dsw-alias-label-secondary,#666);font-size:12.5px}
      .sd-note{font-size:12px;color:var(--dsw-alias-label-secondary,#666);margin:8px 0 0;line-height:1.5}
      .sd-preset-scope{margin-top:10px}
      .sd-advanced-hint{margin:0 0 12px;font-size:12px;color:var(--dsw-alias-label-secondary,#666);line-height:1.5}
      .sd-success{font-size:13.5px;font-weight:600;margin:3px 0 10px;color:var(--dsw-alias-state-success-primary,#16794b)}
      .sd-warning,.sd-error{display:flex;gap:8px;align-items:flex-start;margin:12px 0 0;padding:9px 11px;border-radius:9px;background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c00) 8%,transparent);color:var(--dsw-alias-state-error-primary,#b00020);font-size:12px;line-height:1.45}
      .sd-warning .sd-btn{margin-left:auto;flex:none}
      .sd-error{font-size:12.5px}
      .sd-notice{margin:0 0 14px}
      .sd-spinner{display:inline-block;width:14px;height:14px;margin-right:7px;vertical-align:-2px;border:2px solid var(--dsw-alias-border-l2,#bbb);border-top-color:var(--dsw-alias-brand-primary,#2563eb);border-radius:50%;animation:sd-spin .8s linear infinite}
      @keyframes sd-spin{to{transform:rotate(360deg)}}
      @media (prefers-reduced-motion:reduce){.sd-spinner{animation:none}}
      .sd-btn{appearance:none;border:1px solid var(--dsw-alias-border-l2,#bbb);background:transparent;color:var(--dsw-alias-label-primary,#111);border-radius:8px;padding:7px 13px;font:inherit;font-size:13px;line-height:1.35;cursor:pointer}
      .sd-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08))}
      .sd-btn:focus-visible,.sd-preset-main:focus-visible,.sd-segment-btn:focus-visible,.sd-tab:focus-visible,.sd-card-details summary:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#2563eb);outline-offset:2px}
      .sd-btn:disabled{opacity:.48;cursor:not-allowed}
      .sd-btn.primary{background:var(--dsw-alias-brand-primary,#2563eb);border-color:transparent;color:#fff;font-weight:600}
      .sd-btn.primary:hover:not(:disabled){background:var(--dsw-alias-brand-primary,#2563eb);filter:brightness(.95)}
      .sd-btn.danger{background:var(--dsw-alias-state-error-primary,#c62828);border-color:transparent;color:#fff;font-weight:600}
      .sd-btn.danger:hover:not(:disabled){background:var(--dsw-alias-state-error-primary,#c62828);filter:brightness(.95)}
      .sd-btn.danger-quiet{border-color:transparent;background:transparent;color:var(--dsw-alias-state-error-primary,#c62828);padding-left:8px;padding-right:8px}
      .sd-btn.danger-quiet:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c62828) 9%,transparent)}
      .sd-btn-quiet{border-color:transparent;background:transparent;color:var(--dsw-alias-brand-primary,#2563eb);padding:4px 6px;font-size:12.5px}
      .sd-btn-quiet:hover:not(:disabled){background:transparent;text-decoration:underline}
      .sd-btn-small{padding:5px 9px;font-size:12px;border-radius:7px}
      .sd-badge{display:inline-flex;align-items:center;padding:2px 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1,#ddd);font-size:11px;line-height:1.2;color:var(--dsw-alias-label-secondary,#666);white-space:nowrap}
      .sd-badge[data-tone="brand"]{border-color:var(--dsw-alias-brand-primary,#2563eb);color:var(--dsw-alias-brand-primary,#2563eb)}
      .sd-badge[data-tone="danger"]{border-color:var(--dsw-alias-state-error-primary,#c62828);color:var(--dsw-alias-state-error-primary,#c62828)}
      .sd-meta{color:var(--dsw-alias-label-secondary,#666);white-space:nowrap;flex:none}
      .sd-preset-list{display:grid;gap:8px}
      .sd-preset-card{display:flex;flex-direction:column;gap:9px;padding:11px 12px;border:1px solid var(--dsw-alias-border-l1,#ddd);border-radius:12px;background:var(--dsw-alias-bg-layer-1,#fff)}
      .sd-preset-card[data-selected="true"]{border-color:var(--dsw-alias-brand-primary,#2563eb);background:color-mix(in srgb,var(--dsw-alias-brand-primary,#2563eb) 5%,var(--dsw-alias-bg-layer-1,#fff));box-shadow:0 0 0 1px var(--dsw-alias-brand-primary,#2563eb) inset}
      .sd-preset-card[data-tone="danger"][data-selected="true"]{border-color:var(--dsw-alias-state-error-primary,#c62828);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c62828) 5%,var(--dsw-alias-bg-layer-1,#fff));box-shadow:0 0 0 1px var(--dsw-alias-state-error-primary,#c62828) inset}
      .sd-preset-main{appearance:none;display:flex;align-items:flex-start;gap:10px;width:100%;padding:0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
      .sd-preset-main:disabled{opacity:.5;cursor:not-allowed}
      .sd-preset-radio{flex:none;width:16px;height:16px;margin-top:2px;display:inline-flex;align-items:center;justify-content:center;border:1.5px solid var(--dsw-alias-border-l2,#aaa);border-radius:50%}
      .sd-preset-main[aria-pressed="true"] .sd-preset-radio{border-color:var(--dsw-alias-brand-primary,#2563eb)}
      .sd-preset-main[aria-pressed="true"] .sd-preset-radio::after{content:"";width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-brand-primary,#2563eb)}
      .sd-preset-card[data-tone="danger"] .sd-preset-main[aria-pressed="true"] .sd-preset-radio{border-color:var(--dsw-alias-state-error-primary,#c62828)}
      .sd-preset-card[data-tone="danger"] .sd-preset-main[aria-pressed="true"] .sd-preset-radio::after{background:var(--dsw-alias-state-error-primary,#c62828)}
      .sd-preset-copy{min-width:0;flex:1 1 auto}
      .sd-preset-title-row{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
      .sd-preset-card-title{font-size:13.5px;font-weight:600;line-height:1.4}
      .sd-preset-card[data-tone="danger"] .sd-preset-card-title{color:var(--dsw-alias-state-error-primary,#c62828)}
      .sd-preset-card-desc{display:block;margin-top:2px;color:var(--dsw-alias-label-secondary,#666);font-size:12.5px;line-height:1.45}
      .sd-preset-method-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-left:26px}
      .sd-preset-method-label{font-size:12px;color:var(--dsw-alias-label-secondary,#666)}
      .sd-segment{display:inline-flex;align-items:center;gap:2px;flex-wrap:wrap;padding:2px;border:1px solid var(--dsw-alias-border-l1,#ddd);border-radius:9px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.06));max-width:100%}
      .sd-segment-btn{appearance:none;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary,#666);border-radius:7px;padding:5px 10px;font:inherit;font-size:12.5px;line-height:1.35;cursor:pointer;white-space:nowrap}
      .sd-segment-btn:hover:not(:disabled){color:var(--dsw-alias-label-primary,#111)}
      .sd-segment-btn[aria-pressed="true"]{background:var(--dsw-alias-bg-layer-1,#fff);border-color:var(--dsw-alias-border-l1,#ddd);color:var(--dsw-alias-label-primary,#111);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.06)}
      .sd-segment-btn:disabled{opacity:.45;cursor:not-allowed}
      .sd-summary{margin-top:14px;padding:12px;border:1px solid var(--dsw-alias-border-l1,#ddd);border-radius:12px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.06))}
      .sd-summary-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:8px}
      .sd-summary-title{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,#666)}
      .sd-summary-rows{display:grid;gap:6px}
      .sd-summary-row{display:grid;grid-template-columns:64px minmax(0,1fr);gap:8px;align-items:start;font-size:13px}
      .sd-summary-label{color:var(--dsw-alias-label-secondary,#666)}
      .sd-summary-value{color:var(--dsw-alias-label-primary,#111);overflow-wrap:anywhere}
      .sd-summary-breakdown{margin-top:10px;padding-top:9px;border-top:1px solid var(--dsw-alias-border-l1,#ddd)}
      .sd-summary-breakdown-title{margin:0 0 5px;font-size:11.5px;font-weight:600;color:var(--dsw-alias-label-secondary,#666)}
      .sd-summary-breakdown-list{list-style:none;margin:0;padding:0;display:grid;gap:4px}
      .sd-summary-breakdown-item{display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px 10px;font-size:12.5px;line-height:1.4}
      .sd-summary-breakdown-label{min-width:0;color:var(--dsw-alias-label-primary,#111);overflow-wrap:anywhere}
      .sd-summary-breakdown-value{flex:none;margin-left:auto;font-weight:600;color:var(--dsw-alias-label-primary,#111);font-variant-numeric:tabular-nums;white-space:nowrap}
      .sd-summary-note{margin:10px 0 0;font-size:12px;color:var(--dsw-alias-label-secondary,#666);line-height:1.45}
      .sd-summary-note[data-tone="danger"]{color:var(--dsw-alias-state-error-primary,#c62828)}
      .sd-advanced{margin-top:14px;padding-top:14px;border-top:1px solid var(--dsw-alias-border-l1,#ddd)}
      .sd-advanced .sd-section:first-child{margin-top:0}
      .sd-adv-field{margin:0 0 14px}
      .sd-adv-label{display:block;margin:0 0 6px;font-size:12.5px;font-weight:600}
      .sd-adv-desc{margin:6px 0 0;font-size:12px;color:var(--dsw-alias-label-secondary,#666);line-height:1.45}
      .sd-cat{border:0;border-radius:0;padding:12px 0;margin:0;background:transparent}
      .sd-cat + .sd-cat{border-top:1px solid var(--dsw-alias-border-l1,#ddd)}
      .sd-manual-zone + .sd-cat{border-top:1px solid var(--dsw-alias-border-l1,#ddd)}
      .sd-cat-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap}
      .sd-cat-title-wrap{min-width:0;flex:1 1 220px}
      .sd-cat-title{margin:0;font-size:13.5px;font-weight:600;line-height:1.4}
      .sd-cat-desc{margin:4px 0 0;color:var(--dsw-alias-label-secondary,#666);font-size:12px;line-height:1.45}
      .sd-cat-meta{flex:none;color:var(--dsw-alias-label-secondary,#666);font-size:11.5px;white-space:nowrap}
      .sd-cat-check{display:flex;align-items:center;gap:8px;cursor:pointer}
      .sd-cat-check input,.sd-cat-row input{accent-color:var(--dsw-alias-brand-primary,#2563eb);flex:none}
      .sd-cat-row{display:flex;align-items:flex-start;gap:9px;padding:7px 0;border-top:1px solid var(--dsw-alias-border-l1,#ddd);font-size:12.5px;cursor:pointer}
      .sd-cat-row:first-of-type{border-top:0}
      .sd-cat-row input{margin:2px 0 0}
      .sd-cat-main{min-width:0;flex:1 1 auto;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
      .sd-cat-actions{margin-top:7px}
      .sd-cat-list{margin-top:7px}
      .sd-category-tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:8px 0}
      .sd-tools-summary{font-size:12px;color:var(--dsw-alias-label-secondary,#666)}
      .sd-tools-status{display:inline-flex;align-items:center;font-size:12px;color:var(--dsw-alias-label-secondary,#666)}
      .sd-tools-status .sd-spinner{margin-right:5px}
      .sd-manual-zone{margin-top:18px;padding-top:2px;border-top:1px solid var(--dsw-alias-border-l1,#ddd)}
      .sd-manual-zone .sd-section{margin-top:12px}
      .sd-details{margin-top:11px}
      .sd-details summary{cursor:pointer;color:var(--dsw-alias-label-secondary,#666);font-size:12.5px}
      .sd-files{list-style:none;padding:0;margin:0;border:1px solid var(--dsw-alias-border-l1,#ddd);border-radius:9px;overflow:hidden}
      .sd-file{display:flex;justify-content:space-between;gap:14px;padding:8px 10px;border-top:1px solid var(--dsw-alias-border-l1,#ddd);font-size:12.5px}
      .sd-file:first-child{border-top:0}
      .sd-file-main{min-width:0;display:flex;align-items:center;gap:7px;flex-wrap:wrap}
      .sd-file-main .sd-badge{flex:none}
      .sd-path{min-width:0;overflow-wrap:anywhere;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11.5px}
      .sd-empty{text-align:center;color:var(--dsw-alias-label-secondary,#666);padding:48px 16px;border:1px dashed var(--dsw-alias-border-l1,#ccc);border-radius:12px}
      .sd-empty-small{padding:16px 12px;font-size:12.5px;margin-top:7px}
      .sd-input{flex:1 1 220px;min-width:0;border:1px solid var(--dsw-alias-border-l2,#bbb);border-radius:7px;padding:6px 8px;font:inherit;font-size:12.5px;background:transparent;color:inherit}
      .sd-dir-actions{display:flex;align-items:center;justify-content:flex-end;gap:6px;flex-wrap:wrap;flex:none}
      .sd-dir-path-row{display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin-top:8px}
      .sd-picker{width:min(620px,100%);max-height:min(84vh,760px)}
      .sd-picker-list{list-style:none;margin:0;padding:0;border:1px solid var(--dsw-alias-border-l1,#ddd);border-radius:9px;overflow:hidden}
      .sd-picker-row{display:flex;align-items:center;gap:9px;padding:8px 10px;border-top:1px solid var(--dsw-alias-border-l1,#ddd);font-size:13px}
      .sd-picker-row:first-child{border-top:0}
      .sd-picker-row input{margin:0;flex:none}
      .sd-picker-name{min-width:0;flex:1 1 auto;overflow-wrap:anywhere}
      .sd-picker-size{flex:none;color:var(--dsw-alias-label-secondary,#666);font-size:11.5px}
      .sd-confirm{width:min(440px,100%)}
      .sd-settings-dialog{width:min(560px,100%)}
      .sd-settings-dialog .sd-note{overflow-wrap:anywhere}
      .sd-settings-field{display:grid;gap:7px;margin-top:16px}
      .sd-settings-field .sd-input{width:100%;box-sizing:border-box}
      .sd-settings-path-row{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
      .sd-settings-path-row .sd-input{flex:1 1 260px;width:auto}
      .sd-settings-reset{margin-right:auto}
      .sd-page{height:100%;overflow:auto;padding:28px clamp(18px,4vw,48px) 48px;color:var(--dsw-alias-label-primary,#111);font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
      .sd-page,.sd-page *{box-sizing:border-box}
      .sd-page-inner{max-width:920px;margin:0 auto}
      .sd-page-head{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap}
      .sd-page-title{margin:0;font-size:24px;line-height:1.3;font-weight:600;letter-spacing:-.02em}
      .sd-page-sub{margin:6px 0 0;color:var(--dsw-alias-label-secondary,#666);font-size:13px}
      .sd-page-path{margin:6px 0 0;color:var(--dsw-alias-label-secondary,#666);font:12px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace;overflow-wrap:anywhere}
      .sd-page-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
      .sd-tabs{display:inline-flex;gap:3px;padding:3px;margin:22px 0 14px;border:1px solid var(--dsw-alias-border-l1,#ddd);border-radius:10px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.06))}
      .sd-tab{appearance:none;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary,#666);padding:6px 12px;font:inherit;font-size:13px;font-weight:600;cursor:pointer}
      .sd-tab[data-active="true"]{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#111);box-shadow:0 1px 2px rgba(0,0,0,.06)}
      .sd-card{border:1px solid var(--dsw-alias-border-l1,#ddd);border-radius:12px;padding:14px 16px;margin:0 0 10px;background:var(--dsw-alias-bg-layer-1,#fff)}
      .sd-card-head{display:flex;justify-content:space-between;gap:14px;align-items:flex-start;flex-wrap:wrap}
      .sd-card-title{font-weight:600;font-size:15px;margin:0;overflow-wrap:anywhere}
      .sd-card-time{color:var(--dsw-alias-label-secondary,#666);font-size:12px;white-space:nowrap}
      .sd-card-meta{display:flex;gap:7px 14px;flex-wrap:wrap;margin:7px 0 0;color:var(--dsw-alias-label-secondary,#666);font-size:12.5px}
      .sd-card-details{margin:10px 0 0}
      .sd-card-details > summary{cursor:pointer;color:var(--dsw-alias-label-secondary,#666);font-size:12.5px}
      .sd-card-list{margin:10px 0 0}
      .sd-card-foot{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:12px}
      .sd-card-foot .sd-btn.danger-quiet{margin-left:auto}
      @media (max-width:520px){
        .sd-preset-method-row{padding-left:0}
        .sd-summary-row{grid-template-columns:1fr;gap:2px}
      }
    `

    function errorText(t, error) {
      const key = `dialog.error.${error?.code || 'generic'}`
      const local = t(key)
      const message = error?.message || ''
      if (local && local !== key) return message && !local.includes(message) ? `${local} ${message}` : local
      return message || t('dialog.error.generic')
    }

    function formatSize(bytes) {
      if (!Number.isFinite(bytes)) return ''
      if (bytes < 1024) return `${bytes} B`
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
      return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
    }

    function useDirectoryPickerAvailable(renderFactorySlot) {
      const [available, setAvailable] = React.useState(false)
      React.useEffect(() => {
        if (typeof renderFactorySlot !== 'function') {
          setAvailable(false)
          return undefined
        }
        const slots = clientContext?.slots
        if (typeof slots?.factoryOf !== 'function') {
          setAvailable(true)
          return undefined
        }
        const sync = () => setAvailable(slots.factoryOf('directory.browser') != null)
        sync()
        return typeof slots.subscribeFactory === 'function'
          ? slots.subscribeFactory('directory.browser', sync)
          : undefined
      }, [renderFactorySlot])
      return available
    }

    function FileList({ t, files, reason = false }) {
      if (!files || files.length === 0) return null
      return h('ul', { className: 'sd-files' }, files.map((file, index) => h('li', { className: 'sd-file', key: `${file.path}-${index}` },
        h('span', { className: 'sd-file-main' },
          h('span', { className: 'sd-path' }, file.path),
          file.artifact === true || file.source === 'artifact'
            ? h('span', { className: 'sd-badge' }, t('dialog.artifactBadge'))
            : file.historical === true || file.source === 'history'
              ? h('span', { className: 'sd-badge' }, t('dialog.historyBadge')) : null),
        h('span', { className: 'sd-meta' }, reason && file.reason ? t(`dialog.reason.${file.reason}`) : formatSize(file.size)))))
    }

    function SegmentedControl({ label, value, options, onChange, disabled = false }) {
      return h('div', { className: 'sd-segment', role: 'group', 'aria-label': label },
        ...options.map(option => h('button', {
          key: option.value,
          type: 'button',
          className: 'sd-segment-btn',
          'aria-pressed': value === option.value,
          'data-selected': String(value === option.value),
          disabled: disabled || option.disabled === true,
          onClick: () => onChange(option.value),
        }, option.label)))
    }

    function CategoryCard({ title, description, meta, children }) {
      return h('section', { className: 'sd-cat' },
        h('div', { className: 'sd-cat-head' },
          h('div', { className: 'sd-cat-title-wrap' },
            h('h3', { className: 'sd-cat-title' }, title),
            description ? h('p', { className: 'sd-cat-desc' }, description) : null),
          meta !== undefined && meta !== null ? h('span', { className: 'sd-cat-meta' }, meta) : null),
        children)
    }

    const PRESET_BASE = {
      'all-recycle': 'all',
      'all-delete': 'all',
      'keep-recycle': 'keep-delivered',
      'keep-delete': 'keep-delivered',
    }

    function presetBase(preset) {
      return PRESET_BASE[preset] ?? null
    }

    function presetMethod(preset) {
      return typeof preset === 'string' && preset.endsWith('-delete') ? 'delete' : 'recycle'
    }

    function planHasSelection(plan) {
      return Number(plan?.selectedCounts?.files || 0) + Number(plan?.selectedCounts?.directories || 0) > 0
    }

    function DeleteDialog() {
      const dialog = React.useSyncExternalStore(subscribe, () => snapshot.dialog, () => null)
      const [, refreshLocale] = React.useReducer(value => value + 1, 0)
      const [conversationChoice, setConversationChoice] = React.useState(null)
      const [fileChoice, setFileChoice] = React.useState('keep')
      const [activePreset, setActivePreset] = React.useState(null)
      const [presetNotice, setPresetNotice] = React.useState(null)
      const [advancedOpen, setAdvancedOpen] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [savingSelection, setSavingSelection] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [result, setResult] = React.useState(null)
      const [picker, setPicker] = React.useState(null)
      const [dirManager, setDirManager] = React.useState(null)
      const [directoryStatus, setDirectoryStatus] = React.useState({
        loading: false, error: null, key: null,
      })
      const [directoryRetry, setDirectoryRetry] = React.useState(0)
      const [filePanel, setFilePanel] = React.useState({
        open: false, loading: false, error: null, files: [], total: 0, offset: 0,
      })
      const pickerTicket = React.useRef(0)
      const dialogRef = React.useRef(null)
      const initializedRequest = React.useRef(null)
      const directoryRequest = React.useRef({ key: null, seq: 0 })
      const requestId = dialog?.requestId

      React.useEffect(() => {
        if (localeService === undefined) return undefined
        return localeService.subscribe(refreshLocale)
      }, [])
      React.useEffect(() => {
        setConversationChoice(null)
        setFileChoice('keep')
        setActivePreset(null)
        setPresetNotice(null)
        setAdvancedOpen(false)
        setBusy(false)
        setSavingSelection(false)
        setError(null)
        setResult(null)
        setPicker(null)
        setDirManager(null)
        setDirectoryStatus({ loading: false, error: null, key: null })
        setDirectoryRetry(0)
        directoryRequest.current = { key: null, seq: 0 }
        setFilePanel({ open: false, loading: false, error: null, files: [], total: 0, offset: 0 })
      }, [requestId])
      React.useEffect(() => {
        if (dialog?.phase !== 'choose' || dialog.plan === null || dialog.plan === undefined) return
        if (initializedRequest.current === dialog.requestId) return
        initializedRequest.current = dialog.requestId
        const initial = dialog.initialState ?? { preset: null, conversation: null, file: 'keep' }
        setActivePreset(initial.preset ?? null)
        setConversationChoice(initial.conversation ?? null)
        setFileChoice(initial.file ?? 'keep')
        setPresetNotice(dialog.initialNotice ?? null)
        setAdvancedOpen((initial.preset ?? null) === null)
      }, [dialog?.phase, dialog?.requestId, dialog?.plan])
      React.useEffect(() => {
        if (dialog === null) return undefined
        const timer = window.setTimeout(() => {
          const target = dialogRef.current?.querySelector('[data-autofocus="true"]:not(:disabled)')
            || dialogRef.current?.querySelector('button:not(:disabled):last-child')
            || dialogRef.current
          target?.focus?.()
        }, 0)
        return () => window.clearTimeout(timer)
      }, [dialog?.phase, dialog === null])
      React.useEffect(() => {
        if (dialog?.phase !== 'choose' || dialog?.plan === null || dialog?.plan === undefined) return
        if (!advancedOpen || fileChoice === 'keep') return
        const planNow = dialog.plan
        const directoryItems = [
          ...(planNow.categories?.deliveredDirs?.items ?? []),
          ...(planNow.categories?.dependencyDirs?.items ?? []),
        ]
        if (directoryItems.length === 0 || directoryItems.every(item => item.summaryReady === true)) {
          directoryRequest.current.key = null
          setDirectoryStatus(current => current.loading || current.error !== null
            ? { loading: false, error: null, key: null } : current)
          return
        }
        const key = `${dialog.requestId}:${directoryItems.map(item => item.id).sort().join(',')}`
        if (directoryRequest.current.key === key) return
        directoryRequest.current.key = key
        const seq = ++directoryRequest.current.seq
        setDirectoryStatus({ loading: true, error: null, key })
        void api('dirs/details', { sessionId: dialog.sessionId }).then((data) => {
          if (snapshot.dialog?.requestId !== dialog.requestId || directoryRequest.current.seq !== seq) return
          const details = new Map((data.directories ?? []).map(item => [item.id, item]))
          const applyDetails = (item) => {
            const detail = details.get(item.id)
            if (detail === undefined) return item
            return {
              ...item,
              available: detail.available,
              error: detail.error,
              summaryReady: detail.summaryReady === true,
              fileCount: detail.fileCount,
              totalBytes: detail.totalBytes,
              newestMtimeMs: detail.newestMtimeMs,
              summaryHash: detail.summaryHash,
              recycleSupported: detail.recycleSupported,
            }
          }
          const applyGroup = (group) => {
            if (group === undefined || !Array.isArray(group.items)) return group
            const items = group.items.map(applyDetails)
            return {
              ...group,
              count: items.length,
              totalBytes: items.reduce((sum, item) => sum + Number(item.totalBytes || 0), 0),
              items,
            }
          }
          const current = snapshot.dialog
          if (current !== null && current !== undefined
            && current.requestId === dialog.requestId && current.plan !== null) {
            const currentCategories = current.plan.categories
            setDialog({
              ...current,
              plan: {
                ...current.plan,
                categories: {
                  ...currentCategories,
                  deliveredDirs: applyGroup(currentCategories.deliveredDirs),
                  dependencyDirs: applyGroup(currentCategories.dependencyDirs),
                },
                classifications: (current.plan.classifications ?? []).map(applyDetails),
              },
            })
          }
          const incomplete = directoryItems.some((item) => {
            const detail = details.get(item.id)
            return detail === undefined || (detail.available !== false && detail.summaryReady !== true)
          })
          setDirectoryStatus({
            loading: false,
            error: incomplete ? { code: 'directory-details-incomplete', message: '' } : null,
            key,
          })
        }).catch((failure) => {
          if (snapshot.dialog?.requestId !== dialog.requestId || directoryRequest.current.seq !== seq) return
          setDirectoryStatus({
            loading: false,
            error: { code: failure?.code || 'generic', message: failure?.message || String(failure) },
            key,
          })
        })
      }, [advancedOpen, fileChoice, dialog?.phase, dialog?.requestId, dialog?.plan, directoryRetry])

      if (dialog === null) return null
      const t = localeService.bind(NS)
      const title = dialog.displayTitle || t('dialog.untitled')
      const plan = dialog.plan
      const categories = plan?.categories ?? null
      const selection = plan?.selection ?? {
        intermediate: false,
        deliveredFiles: [],
        deliveredDirs: [],
        dependencyDirs: [],
        manualFiles: [],
      }
      const counts = plan?.selectedCounts ?? { files: 0, directories: 0 }
      const selectedTotal = Number(counts.files || 0) + Number(counts.directories || 0)
      const canSelect = fileChoice !== 'keep' && !busy && !savingSelection
        && dialog.phase === 'choose' && plan !== null
      const binAvailable = plan?.recycle?.available === true
      const selectedDirectories = categories === null ? [] : [
        ...(categories.deliveredDirs?.items ?? []),
        ...(categories.dependencyDirs?.items ?? []),
      ].filter(item => (selection.deliveredDirs ?? []).includes(item.id)
        || (selection.dependencyDirs ?? []).includes(item.id))
      const hasUnsupportedDirectory = selectedDirectories.some(item => item.recycleSupported === false)
      const manualDeliveredSelected = (categories?.deliveredFiles?.items ?? [])
        .some(item => item.presetEligible !== true && (selection.deliveredFiles ?? []).includes(item.id))
      const protectedSelected = manualDeliveredSelected
        || (selection.deliveredDirs?.length ?? 0) > 0
        || (selection.dependencyDirs?.length ?? 0) > 0

      const close = () => { if (!busy && !savingSelection && dirManager?.busy !== true) setDialog(null) }
      const onKeyDown = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          close()
          return
        }
        if (event.key !== 'Tab') return
        const focusable = [...(dialogRef.current?.querySelectorAll('button:not(:disabled), input:not(:disabled), summary, [tabindex="0"]') ?? [])]
        if (focusable.length === 0) return
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault()
          first.focus()
        }
      }
      const inputError = (failure) => ({
        code: failure?.code || 'generic',
        message: failure?.message || String(failure),
      })
      const confirm = async () => {
        if (conversationChoice === null || fileChoice === null || busy || savingSelection
          || plan === null || dialog.phase !== 'choose') return
        if (fileChoice !== 'keep' && (selectedTotal === 0 || (fileChoice === 'recycle' && hasUnsupportedDirectory))) return
        setBusy(true)
        setError(null)
        const current = clientContext?.get?.('uiSession')?.adapter?.current?.value?.key
        const leavingCurrent = typeof current === 'string' && plan.sessionIds.includes(current)
        let navigated = false
        try {
          if (leavingCurrent) navigated = await leaveDeletedConversation(current, plan.sessionIds)
          const data = await api('execute', { token: plan.token, conversation: conversationChoice, files: fileChoice })
          setResult(data)
        } catch (failure) {
          if (navigated) {
            try { clientContext?.get?.('uiWorkspace')?.openSession(dialog.sessionId) } catch {}
          }
          setError(inputError(failure))
        } finally {
          setBusy(false)
        }
      }
      const retryCleanup = async () => {
        if (busy || !result?.retryableOperations?.length) return
        setBusy(true)
        setError(null)
        try {
          let pendingCleanup = []
          let retryableOperations = []
          for (const operationId of result.retryableOperations) {
            const data = await api('retry-cleanup', { operationId })
            pendingCleanup = pendingCleanup.concat(data.pendingCleanup ?? [])
            retryableOperations = retryableOperations.concat(data.retryableOperations ?? [])
          }
          setResult({ ...result, pendingCleanup, retryableOperations })
        } catch (failure) {
          setError({ code: failure?.code || 'generic', message: t('dialog.retryCleanupFailed') })
        } finally {
          setBusy(false)
        }
      }
      const retry = () => { void openDelete(dialog.sessionId, dialog.displayTitle) }

      const browse = async (relative, selected) => {
        const ticket = ++pickerTicket.current
        setPicker(current => current === null ? current : { ...current, loading: true, error: null, selected: selected ?? current.selected })
        try {
          const data = await api('files/list', { sessionId: dialog.sessionId })
          if (pickerTicket.current !== ticket) return
          setPicker(current => current === null ? current : {
            ...current,
            loading: false,
            root: data.root,
            relative: '',
            parent: null,
            entries: data.entries,
            truncated: false,
            error: null,
          })
        } catch (failure) {
          if (pickerTicket.current !== ticket) return
          setPicker(current => current === null ? current : { ...current, loading: false, error: failure })
        }
      }
      const openPicker = () => {
        if (plan === null) return
        const selected = new Set((plan.manualFiles ?? []).map(file => file.id))
        setDirManager(null)
        setPicker({
          open: true, loading: true, root: null, relative: '', parent: null, entries: [],
          selected, error: null, busy: false, truncated: false,
        })
        void browse('', selected)
      }
      const togglePicked = (id) => {
        setPicker(current => {
          if (current === null) return current
          const selected = new Set(current.selected)
          if (selected.has(id)) selected.delete(id)
          else selected.add(id)
          return { ...current, selected }
        })
      }
      const applyPicker = async () => {
        if (picker === null || plan === null) return
        setPicker(current => ({ ...current, busy: true, error: null }))
        try {
          const data = await api('files/select', { token: plan.token, ids: [...picker.selected] })
          if (snapshot.dialog?.requestId !== requestId) return
          setDialog({ ...dialog, plan: data.plan })
          setActivePreset(null)
          setPresetNotice(null)
          setAdvancedOpen(true)
          setPicker(null)
        } catch (failure) {
          setPicker(current => current === null ? current : { ...current, busy: false, error: failure })
        }
      }

      const applySelection = async (nextSelection) => {
        if (plan === null || savingSelection || busy) return
        setSavingSelection(true)
        setError(null)
        try {
          const data = await api('selection/set', {
            token: plan.token,
            selection: nextSelection,
            compact: true,
          })
          if (snapshot.dialog?.requestId !== requestId) return
          setDialog({ ...dialog, plan: data.plan })
          setActivePreset(null)
          setPresetNotice(null)
          setAdvancedOpen(true)
        } catch (failure) {
          if (snapshot.dialog?.requestId === requestId) setError(inputError(failure))
        } finally {
          if (snapshot.dialog?.requestId === requestId) setSavingSelection(false)
        }
      }
      const chooseConversation = (value) => {
        if (value === conversationChoice) return
        setConversationChoice(value)
        setActivePreset(null)
        setPresetNotice(null)
        setAdvancedOpen(true)
      }
      const chooseFile = (value) => {
        if (value === fileChoice) return
        setFileChoice(value)
        setActivePreset(null)
        setPresetNotice(null)
        setAdvancedOpen(true)
      }
      const applyPreset = async (nextPreset) => {
        if (plan === null || savingSelection || busy) return
        const base = presetBase(nextPreset)
        if (base === null) return
        const method = presetMethod(nextPreset)
        if (method === 'recycle' && !binAvailable) return
        setError(null)
        const applyLocal = (nextPlan) => {
          const hasSelection = planHasSelection(nextPlan)
          setActivePreset(nextPreset)
          setConversationChoice(method)
          setFileChoice(hasSelection ? method : 'keep')
          setPresetNotice(null)
          setAdvancedOpen(false)
        }
        if (plan.selectionPreset === base) {
          applyLocal(plan)
          return
        }
        setSavingSelection(true)
        try {
          const data = await api('selection/set', { token: plan.token, preset: base, compact: true })
          if (snapshot.dialog?.requestId !== requestId) return
          if (data.plan?.selectionPreset !== base) {
            setDialog({ ...dialog, plan: data.plan })
            setActivePreset(null)
            setConversationChoice(null)
            setFileChoice('keep')
            setPresetNotice('dialog.presetFallbackUnavailable')
            setAdvancedOpen(true)
            return
          }
          setDialog({ ...dialog, plan: data.plan })
          applyLocal(data.plan)
        } catch (failure) {
          if (snapshot.dialog?.requestId === requestId) setError(inputError(failure))
        } finally {
          if (snapshot.dialog?.requestId === requestId) setSavingSelection(false)
        }
      }
      const toggleList = (list, id) => (list.includes(id) ? list.filter(value => value !== id) : [...list, id])
      const toggleIntermediate = () => { void applySelection({ ...selection, intermediate: !selection.intermediate }) }
      const toggleDeliveredFile = (id) => {
        void applySelection({ ...selection, deliveredFiles: toggleList(selection.deliveredFiles ?? [], id) })
      }
      const toggleDeliveredDir = (id) => {
        void applySelection({ ...selection, deliveredDirs: toggleList(selection.deliveredDirs ?? [], id) })
      }
      const toggleDependencyDir = (id) => {
        void applySelection({ ...selection, dependencyDirs: toggleList(selection.dependencyDirs ?? [], id) })
      }

      const loadIntermediateFiles = async (offset, append) => {
        if (plan === null || filePanel.loading) return
        setFilePanel(current => ({ ...current, loading: true, error: null, open: true }))
        try {
          const data = await api('files/category', {
            sessionId: dialog.sessionId,
            category: 'intermediate',
            offset,
            limit: 200,
          })
          if (snapshot.dialog?.requestId !== requestId) return
          setFilePanel(current => ({
            open: true,
            loading: false,
            error: null,
            files: append ? [...current.files, ...data.files] : data.files,
            total: data.total,
            offset: data.offset + data.files.length,
          }))
        } catch (failure) {
          if (snapshot.dialog?.requestId === requestId) {
            setFilePanel(current => ({ ...current, loading: false, error: inputError(failure) }))
          }
        }
      }
      const toggleIntermediateFiles = () => {
        if (filePanel.loading) return
        if (filePanel.open) {
          setFilePanel(current => ({ ...current, open: false }))
          return
        }
        if (filePanel.files.length > 0) {
          setFilePanel(current => ({ ...current, open: true }))
          return
        }
        void loadIntermediateFiles(0, false)
      }

      const retryDirectoryDetails = () => {
        directoryRequest.current.key = null
        directoryRequest.current.seq += 1
        setDirectoryStatus({ loading: false, error: null, key: null })
        setDirectoryRetry(value => value + 1)
      }
      const openDirManager = () => {
        setPicker(null)
        setDirManager({ busy: false, error: null, path: '' })
      }
      const closeDirManager = () => {
        if (dirManager?.busy === true) return
        setDirManager(null)
      }
      const classifyRoots = async (roots) => {
        if (dirManager === null || dirManager.busy === true) return
        setDirManager(current => current === null ? current : { ...current, busy: true, error: null })
        try {
          await api('dirs/classify', { sessionId: dialog.sessionId, roots })
          const data = await api('preview', { sessionId: dialog.sessionId, compact: true })
          if (snapshot.dialog?.requestId === requestId) {
            setDialog({ ...dialog, plan: data.plan, error: null })
            setActivePreset(null)
            setConversationChoice(null)
            setFileChoice('keep')
            setPresetNotice(null)
            setAdvancedOpen(true)
            setDirManager(current => current === null ? current : { ...current, busy: false, error: null, path: '' })
            setFilePanel({ open: false, loading: false, error: null, files: [], total: 0, offset: 0 })
          }
        } catch (failure) {
          if (snapshot.dialog?.requestId === requestId) {
            setDirManager(current => current === null ? current : {
              ...current, busy: false, error: inputError(failure),
            })
          }
        }
      }
      const classificationRoots = () => (plan?.classifications ?? []).map(item => ({ path: item.path, kind: item.kind }))
      const addClassification = (pathValue, kind) => {
        const raw = typeof pathValue === 'string' ? pathValue.trim() : ''
        if (raw.length === 0) return
        void classifyRoots([...classificationRoots(), { path: raw, kind }])
      }
      const removeClassification = (item) => {
        void classifyRoots(classificationRoots().filter(root => root.path !== item.path || root.kind !== item.kind))
      }

      let actionLabel = t('dialog.choose')
      if (conversationChoice !== null && plan !== null) {
        if (conversationChoice === 'recycle') {
          actionLabel = fileChoice === 'delete'
            ? t('dialog.confirmMixedRecycleDelete')
            : fileChoice === 'recycle' && selectedTotal > 0
              ? t('dialog.confirmRecycleAll')
              : t('dialog.confirmRecycle')
        } else {
          actionLabel = fileChoice === 'recycle'
            ? t('dialog.confirmMixedDeleteRecycle')
            : fileChoice === 'delete' && selectedTotal > 0
              ? t('dialog.confirmDeleteAll')
              : t('dialog.confirmDeleteConversation')
        }
      }
      const finalIsDanger = conversationChoice === 'delete' || fileChoice === 'delete'

      const categoryReasons = (item) => {
        if (item.covered) return t('dialog.categoryCovered')
        if (!item.selectable) return t(`dialog.reason.${item.reason || 'unsafe'}`)
        return ''
      }
      const presetReasonText = (item) => {
        const code = item.presetReason || 'no-ownership'
        const key = `dialog.presetReason.${code}`
        const localized = t(key)
        if (localized !== key) return localized
        return t(`dialog.reason.${item.reason || code}`)
      }
      const renderDirectoryGroup = (group, title, description, selectedIds, onToggle) => {
        if (!group || (group.items ?? []).length === 0) return null
        const items = group.items ?? []
        const ready = items.every(item => item.summaryReady === true)
        return h(CategoryCard, {
          title,
          description,
          meta: ready
            ? t('dialog.categoryDirectoryGroup', { n: group.count, size: formatSize(group.totalBytes) })
            : t('dialog.categoryDirectoryGroupCount', { n: group.count }),
        }, ...items.map(item => h('label', {
          className: 'sd-cat-row', key: item.id,
        },
        h('input', {
          type: 'checkbox',
          checked: selectedIds.includes(item.id),
          disabled: !canSelect || item.available !== true || item.summaryReady !== true,
          onChange: () => onToggle(item.id),
        }),
        h('span', { className: 'sd-cat-main' },
          h('span', { className: 'sd-path' }, item.relative || item.path),
          h('span', { className: 'sd-badge' }, t('dialog.categoryManualOnlyBadge')),
          h('span', { className: 'sd-badge' }, t('dialog.categoryDirectoryBadge')),
          item.deliveredCount > 0 ? h('span', { className: 'sd-badge' }, t('dialog.categoryDeliveredIn', { n: item.deliveredCount })) : null,
          item.recycleSupported === false ? h('span', { className: 'sd-badge' }, t('dialog.categoryCrossVolume')) : null,
          item.available === false ? h('span', { className: 'sd-badge' }, t('dialog.categoryUnavailable')) : null),
        h('span', { className: 'sd-meta' }, item.available === false
          ? t('dialog.categoryUnavailable')
          : item.summaryReady === true
            ? t('dialog.categoryFileItem', { n: item.fileCount, size: formatSize(item.totalBytes) })
            : item.error !== null && item.error !== undefined
              ? t('dialog.directoryLoadFailedBadge')
              : t('dialog.directoryLoadingShort')))))
      }

      let body
      if (result !== null) {
        const messages = []
        messages.push(result.conversationChoice === 'recycle' ? t('dialog.resultConversationRecycled') : t('dialog.resultConversationDeleted'))
        if (result.fileChoice === 'recycle') {
          messages.push(t('dialog.resultRecycledSelection', {
            f: result.recycledFiles?.length ?? 0,
            d: result.recycledDirectories?.length ?? 0,
          }))
        } else if (result.fileChoice === 'delete') {
          messages.push(t('dialog.resultDeletedSelection', {
            f: result.deletedFilePaths?.length ?? 0,
            d: result.deletedDirectories?.length ?? 0,
          }))
        } else {
          messages.push(t('dialog.resultFilesUntouched'))
        }
        body = h(React.Fragment, null,
          h('div', { className: 'sd-success' }, t('dialog.resultTitle')),
          messages.map((message, index) => h('p', {
            key: index, className: 'sd-note',
            style: { fontSize: '13px', color: 'var(--dsw-alias-label-primary)' },
          }, message)),
          h('p', { className: 'sd-count' }, t('dialog.resultSessions', { n: result.deletedSessionIds.length })),
          result.itemId ? h('p', { className: 'sd-note' }, t('dialog.resultOpenBin')) : null,
          result.keptFiles?.length > 0 ? h(React.Fragment, null,
            h('div', { className: 'sd-section' }, t('dialog.resultKeptFiles', { n: result.keptFiles.length })),
            h(FileList, { t, files: result.keptFiles, reason: true })) : null,
          result.pendingCleanup?.length > 0 ? h(React.Fragment, null,
            h('div', { className: 'sd-section' }, t('dialog.pendingTitle')),
            h('p', { className: 'sd-note' }, t('dialog.pendingNote')),
            h(FileList, { t, files: result.pendingCleanup.map(entry => ({ path: entry.trash })) })) : null,
          error !== null ? h('div', { className: 'sd-error', role: 'alert' }, errorText(t, error)) : null)
      } else if (dialog.phase === 'loading') {
        body = h('div', { className: 'sd-note', role: 'status' }, h('span', { className: 'sd-spinner' }), t('dialog.loading'))
      } else if (dialog.phase === 'error') {
        body = h(React.Fragment, null,
          h('div', { className: 'sd-error', role: 'alert' }, errorText(t, dialog.error)),
          h('p', { className: 'sd-note' }, t('dialog.loadFailed')))
      } else if (plan === null || categories === null) {
        body = h('div', { className: 'sd-note' }, t('dialog.loadFailed'))
      } else {
        const delivered = categories.deliveredFiles ?? { count: 0, totalBytes: 0, missing: 0, items: [] }
        const deliveredDirs = categories.deliveredDirs ?? { count: 0, totalBytes: 0, items: [] }
        const dependencyDirs = categories.dependencyDirs ?? { count: 0, totalBytes: 0, items: [] }
        const intermediate = categories.intermediate ?? { count: 0, totalBytes: 0, sources: {} }
        const deliveredItems = delivered.items ?? []
        const autoDelivered = deliveredItems.filter(item => item.presetEligible === true)
        const manualDelivered = deliveredItems.filter(item => item.presetEligible !== true)
        const deliveredAutoBytes = autoDelivered.reduce((sum, item) => sum + Number(item.size || 0), 0)
        const deliveredManualBytes = manualDelivered.reduce((sum, item) => sum + Number(item.size || 0), 0)
        const presetControlsDisabled = busy || savingSelection
        const cycleDisabledTitle = binAvailable
          ? undefined
          : t('dialog.recycleUnavailable', { reason: plan.recycle?.error || '' })
        const deliveredBadgeText = (item) => categoryReasons(item)
          || (item.presetEligible === true ? '' : presetReasonText(item))
        const renderDeliveredFiles = (items) => items.map(item => h('label', {
          className: 'sd-cat-row', key: item.id,
        },
        h('input', {
          type: 'checkbox',
          checked: item.covered || (selection.deliveredFiles ?? []).includes(item.id),
          disabled: !canSelect || item.covered || !item.selectable,
          onChange: () => toggleDeliveredFile(item.id),
        }),
        h('span', { className: 'sd-cat-main' },
          h('span', { className: 'sd-path' }, item.path),
          deliveredBadgeText(item) ? h('span', { className: 'sd-badge' }, deliveredBadgeText(item)) : null),
        h('span', { className: 'sd-meta' }, formatSize(item.size))))
        const keepPresetSelected = activePreset === 'keep-recycle' || activePreset === 'keep-delete'
        const keepMethodValue = activePreset === 'keep-delete' ? 'delete'
          : activePreset === 'keep-recycle' ? 'recycle' : null
        const keepHeaderTarget = activePreset === 'keep-delete' ? 'keep-delete' : 'keep-recycle'
        const summaryConversation = conversationChoice === null
          ? t('dialog.summaryNotChosen')
          : conversationChoice === 'recycle' ? t('dialog.segmentRecycle') : t('dialog.segmentDelete')
        let summaryFiles = t('dialog.summaryFilesKeep')
        if (fileChoice === 'recycle' || fileChoice === 'delete') {
          if (selectedTotal === 0) {
            summaryFiles = t('dialog.summaryNoFiles')
          } else if ((counts.directories ?? 0) > 0) {
            summaryFiles = t(fileChoice === 'recycle'
              ? 'dialog.summaryFilesRecycleDirs' : 'dialog.summaryFilesDeleteDirs', {
              f: counts.files ?? 0, d: counts.directories ?? 0,
            })
          } else {
            summaryFiles = t(fileChoice === 'recycle'
              ? 'dialog.summaryFilesRecycle' : 'dialog.summaryFilesDelete', {
              f: counts.files ?? 0,
            })
          }
        }
        const selectedDeliveredDirFiles = (categories.deliveredDirs?.items ?? [])
          .filter(item => (selection.deliveredDirs ?? []).includes(item.id))
          .reduce((sum, item) => sum + Number(item.fileCount || 0), 0)
        const selectedDependencyDirFiles = (categories.dependencyDirs?.items ?? [])
          .filter(item => (selection.dependencyDirs ?? []).includes(item.id))
          .reduce((sum, item) => sum + Number(item.fileCount || 0), 0)
        const summaryBreakdown = fileChoice === 'keep' ? [] : [
          { key: 'intermediate', label: t('dialog.categoryIntermediate'), count: Number(counts.intermediateFiles || 0) },
          { key: 'deliveredFiles', label: t('dialog.categoryDeliveredFiles'), count: Number(counts.deliveredFiles || 0) },
          {
            key: 'deliveredDirs', label: t('dialog.categoryDeliveredDirs'),
            count: Number(counts.deliveredDirs || 0), files: selectedDeliveredDirFiles,
          },
          {
            key: 'dependencyDirs', label: t('dialog.categoryDependencyDirs'),
            count: Number(counts.dependencyDirs || 0), files: selectedDependencyDirFiles,
          },
          { key: 'manualFiles', label: t('dialog.categoryManual'), count: Number(counts.manualFiles || 0) },
        ].filter(item => item.count > 0).map(item => ({
          ...item,
          value: item.files === undefined
            ? String(item.count)
            : t('dialog.summaryDirectoryCount', { d: item.count, f: item.files }),
        }))
        const actionWarning = fileChoice === 'recycle' && hasUnsupportedDirectory
          ? { tone: 'danger', text: t('dialog.actionRecycleCrossVolume') }
          : conversationChoice === 'delete' || fileChoice === 'delete'
            ? { tone: 'danger', text: t('dialog.warningPermanent') }
            : conversationChoice === 'recycle' || fileChoice === 'recycle'
              ? { tone: 'neutral', text: t('dialog.warningRecycle') }
              : null
        const customToggleLabel = advancedOpen
          ? t('dialog.customCollapse')
          : activePreset === null ? t('dialog.customContinue') : t('dialog.customOpen')
        const conversationDescription = conversationChoice === 'recycle'
          ? binAvailable
            ? t('dialog.recycleConversationDesc')
            : t('dialog.recycleUnavailable', { reason: plan.recycle?.error || '' })
          : conversationChoice === 'delete' ? t('dialog.deleteConversationDesc') : null
        const fileDescription = fileChoice === 'recycle'
          ? !binAvailable
            ? t('dialog.recycleUnavailable', { reason: plan.recycle?.error || '' })
            : hasUnsupportedDirectory
              ? t('dialog.actionRecycleCrossVolume')
              : t('dialog.actionRecycleDesc', { f: counts.files ?? 0, d: counts.directories ?? 0 })
          : fileChoice === 'delete'
            ? t('dialog.actionDeleteDesc', { f: counts.files ?? 0, d: counts.directories ?? 0 })
            : t('dialog.keepFilesDesc')
        body = h(React.Fragment, null,
          h('div', { className: 'sd-count' }, t('dialog.sessionsCount', { n: plan.sessionCount })),
          h('div', { className: 'sd-section-row' },
            h('div', { className: 'sd-section' }, t('dialog.presetTitle')),
            activePreset === null
              ? h('span', { className: 'sd-badge', 'data-tone': 'brand' }, t('dialog.presetCustom'))
              : null),
          h('div', { className: 'sd-preset-list', role: 'group', 'aria-label': t('dialog.presetTitle') },
            h('div', {
              className: 'sd-preset-card', 'data-selected': String(activePreset === 'all-recycle'),
            },
            h('button', {
              type: 'button', className: 'sd-preset-main',
              'aria-pressed': activePreset === 'all-recycle',
              disabled: presetControlsDisabled || !binAvailable,
              title: !binAvailable ? cycleDisabledTitle : undefined,
              onClick: () => { void applyPreset('all-recycle') },
            },
            h('span', { className: 'sd-preset-radio', 'aria-hidden': true }),
            h('span', { className: 'sd-preset-copy' },
              h('span', { className: 'sd-preset-title-row' },
                h('span', { className: 'sd-preset-card-title' }, t('dialog.presetAllRecycle')),
                h('span', { className: 'sd-badge', 'data-tone': 'brand' }, t('dialog.presetDefaultBadge'))),
              h('span', { className: 'sd-preset-card-desc' }, t('dialog.presetAllRecycleDesc'))))),
            h('div', {
              className: 'sd-preset-card', 'data-selected': String(keepPresetSelected),
            },
            h('button', {
              type: 'button', className: 'sd-preset-main',
              'aria-pressed': keepPresetSelected,
              disabled: presetControlsDisabled || (!binAvailable && activePreset !== 'keep-delete'),
              title: !binAvailable && activePreset !== 'keep-delete' ? cycleDisabledTitle : undefined,
              onClick: () => { void applyPreset(keepHeaderTarget) },
            },
            h('span', { className: 'sd-preset-radio', 'aria-hidden': true }),
            h('span', { className: 'sd-preset-copy' },
              h('span', { className: 'sd-preset-card-title' }, t('dialog.presetKeepDelivered')),
              h('span', { className: 'sd-preset-card-desc' }, t('dialog.presetKeepDeliveredDesc')))),
            h('div', { className: 'sd-preset-method-row' },
              h('span', { className: 'sd-preset-method-label' }, t('dialog.presetMethodsLabel')),
              h(SegmentedControl, {
                label: t('dialog.presetMethodsLabel'),
                value: keepMethodValue,
                options: [
                  { value: 'recycle', label: t('dialog.presetKeepRecycle'), disabled: !binAvailable },
                  { value: 'delete', label: t('dialog.presetKeepDelete') },
                ],
                disabled: presetControlsDisabled,
                onChange: (method) => { void applyPreset(`keep-${method}`) },
              }))),
            h('div', {
              className: 'sd-preset-card', 'data-tone': 'danger',
              'data-selected': String(activePreset === 'all-delete'),
            },
            h('button', {
              type: 'button', className: 'sd-preset-main',
              'aria-pressed': activePreset === 'all-delete',
              disabled: presetControlsDisabled,
              onClick: () => { void applyPreset('all-delete') },
            },
            h('span', { className: 'sd-preset-radio', 'aria-hidden': true }),
            h('span', { className: 'sd-preset-copy' },
              h('span', { className: 'sd-preset-card-title' }, t('dialog.presetAllDelete')),
              h('span', { className: 'sd-preset-card-desc' }, t('dialog.presetAllDeleteDesc')))))),
          savingSelection && (!advancedOpen || fileChoice === 'keep')
            ? h('p', { className: 'sd-note', role: 'status' },
              h('span', { className: 'sd-spinner' }), t('dialog.selectionSaving'))
            : null,
          presetNotice !== null ? h('p', { className: 'sd-note', role: 'note' }, t(presetNotice)) : null,
          h('p', { className: 'sd-note sd-preset-scope' }, t('dialog.presetScope')),
          h('div', { className: 'sd-summary' },
            h('div', { className: 'sd-summary-head' },
              h('span', { className: 'sd-summary-title' }, t('dialog.summaryTitle')),
              h('button', {
                type: 'button', className: 'sd-btn sd-btn-quiet',
                disabled: busy || savingSelection,
                'aria-expanded': advancedOpen,
                'aria-controls': 'sd-custom-options',
                onClick: () => setAdvancedOpen(current => !current),
              }, customToggleLabel)),
            h('div', { className: 'sd-summary-rows' },
              h('div', { className: 'sd-summary-row' },
                h('span', { className: 'sd-summary-label' }, t('dialog.summaryConversationLabel')),
                h('span', { className: 'sd-summary-value' }, summaryConversation)),
              h('div', { className: 'sd-summary-row' },
                h('span', { className: 'sd-summary-label' }, t('dialog.summaryFilesLabel')),
                h('span', { className: 'sd-summary-value' }, summaryFiles))),
            summaryBreakdown.length > 0
              ? h('div', { className: 'sd-summary-breakdown' },
                h('div', { className: 'sd-summary-breakdown-title' }, t('dialog.summaryCategoriesLabel')),
                h('ul', { className: 'sd-summary-breakdown-list' },
                  summaryBreakdown.map(item => h('li', {
                    key: item.key, className: 'sd-summary-breakdown-item',
                  },
                  h('span', { className: 'sd-summary-breakdown-label' }, item.label),
                  h('span', { className: 'sd-summary-breakdown-value' }, item.value)))))
              : null,
            actionWarning !== null
              ? h('p', {
                className: 'sd-summary-note', 'data-tone': actionWarning.tone, role: 'note',
              }, actionWarning.text)
              : null,
            activePreset !== null && selectedTotal === 0
              ? h('p', { className: 'sd-summary-note', role: 'status' }, t('dialog.presetEmptyFallback'))
              : null),
          advancedOpen
            ? h('div', { className: 'sd-advanced', id: 'sd-custom-options' },
              h('div', { className: 'sd-section' }, t('dialog.customTitle')),
              h('p', { className: 'sd-advanced-hint' }, t('dialog.customHint')),
              h('div', { className: 'sd-adv-field' },
                h('span', { className: 'sd-adv-label' }, t('dialog.fieldConversation')),
                h(SegmentedControl, {
                  label: t('dialog.fieldConversation'),
                  value: conversationChoice,
                  options: [
                    { value: 'recycle', label: t('dialog.segmentRecycle'), disabled: !binAvailable },
                    { value: 'delete', label: t('dialog.segmentDelete') },
                  ],
                  disabled: presetControlsDisabled,
                  onChange: chooseConversation,
                }),
                conversationDescription !== null
                  ? h('p', { className: 'sd-adv-desc' }, conversationDescription)
                  : null),
              h('div', { className: 'sd-adv-field' },
                h('span', { className: 'sd-adv-label' }, t('dialog.fieldFiles')),
                h(SegmentedControl, {
                  label: t('dialog.fieldFiles'),
                  value: fileChoice,
                  options: [
                    { value: 'keep', label: t('dialog.segmentKeep') },
                    {
                      value: 'recycle', label: t('dialog.segmentRecycle'),
                      disabled: !binAvailable || hasUnsupportedDirectory,
                    },
                    { value: 'delete', label: t('dialog.segmentDelete') },
                  ],
                  disabled: presetControlsDisabled,
                  onChange: chooseFile,
                }),
                h('p', { className: 'sd-adv-desc' }, fileDescription),
                fileChoice === 'keep' ? h('p', { className: 'sd-note' }, t('dialog.selectHint')) : null),
              fileChoice !== 'keep'
                ? h(React.Fragment, null,
                  h('div', { className: 'sd-section' }, t('dialog.categoriesTitle')),
                  h('div', { className: 'sd-category-tools' },
                    h('span', { className: 'sd-tools-summary' },
                      t('dialog.categorySelectedSummary', { f: counts.files ?? 0, d: counts.directories ?? 0 })),
                    h('button', {
                      type: 'button', className: 'sd-btn sd-btn-small',
                      disabled: busy || savingSelection, onClick: openDirManager,
                    }, t('dialog.directoryManage')),
                    savingSelection
                      ? h('span', { className: 'sd-tools-status', role: 'status' },
                        h('span', { className: 'sd-spinner' }), t('dialog.selectionSaving'))
                      : null),
                  selectedTotal === 0
                    ? h('p', { className: 'sd-note' }, t('dialog.categoryNoSelection'))
                    : null,
                  protectedSelected
                    ? h('p', { className: 'sd-warning', role: 'note' }, t('dialog.protectedOverride'))
                    : null,
                  h(CategoryCard, {
                    title: h('label', { className: 'sd-cat-check' },
                      h('input', {
                        type: 'checkbox',
                        checked: selection.intermediate === true,
                        disabled: !canSelect,
                        onChange: toggleIntermediate,
                      }),
                      h('span', null, t('dialog.categoryIntermediate'))),
                    description: t('dialog.categoryIntermediateDesc'),
                    meta: t('dialog.categoryFileItem', {
                      n: intermediate.count, size: formatSize(intermediate.totalBytes),
                    }),
                  },
                  intermediate.count > 0
                    ? h('div', { className: 'sd-cat-actions' },
                      h('button', {
                        type: 'button', className: 'sd-btn sd-btn-small',
                        disabled: filePanel.loading,
                        onClick: toggleIntermediateFiles,
                      }, t(filePanel.open ? 'dialog.categoryHideFiles' : 'dialog.categoryViewFiles')))
                    : null,
                  filePanel.open
                    ? h('div', { className: 'sd-cat-list' },
                      filePanel.error !== null
                        ? h('div', { className: 'sd-error', role: 'alert' }, errorText(t, filePanel.error))
                        : filePanel.files.length === 0 && filePanel.loading === false
                          ? h('p', { className: 'sd-note' }, t('dialog.categoryNoFiles'))
                          : h(FileList, { t, files: filePanel.files }),
                      filePanel.loading
                        ? h('p', { className: 'sd-note', role: 'status' },
                          h('span', { className: 'sd-spinner' }), t('dialog.categoryLoadingFiles'))
                        : null,
                      filePanel.files.length > 0 && filePanel.files.length < filePanel.total
                        ? h('div', { className: 'sd-cat-actions' },
                          h('button', {
                            type: 'button', className: 'sd-btn sd-btn-small',
                            disabled: filePanel.loading,
                            onClick: () => { void loadIntermediateFiles(filePanel.offset, true) },
                          }, t('dialog.categoryLoadMore')),
                          h('span', { className: 'sd-note' }, t('dialog.categoryFilesShown', {
                            shown: filePanel.files.length, total: filePanel.total,
                          })))
                        : null)
                    : null,
                  intermediate.count === 0
                    ? h('p', { className: 'sd-note' }, t('dialog.categoryEmpty'))
                    : null),
                  autoDelivered.length > 0
                    ? h(CategoryCard, {
                      title: t('dialog.categoryNewDeliveredFiles'),
                      description: t('dialog.categoryNewDeliveredFilesDesc'),
                      meta: t('dialog.categoryFileItem', {
                        n: autoDelivered.length, size: formatSize(deliveredAutoBytes),
                      }),
                    }, ...renderDeliveredFiles(autoDelivered))
                    : null,
                  h('div', { className: 'sd-manual-zone' },
                    h('div', { className: 'sd-section' }, t('dialog.manualZoneTitle')),
                    h('p', { className: 'sd-note' }, t('dialog.manualZoneHint')),
                    manualDelivered.length > 0 || delivered.missing > 0
                      ? h(CategoryCard, {
                        title: t('dialog.categoryManualDeliveredFiles'),
                        description: t('dialog.categoryManualDeliveredFilesDesc'),
                        meta: manualDelivered.length > 0
                          ? t('dialog.categoryFileItem', {
                            n: manualDelivered.length, size: formatSize(deliveredManualBytes),
                          })
                          : undefined,
                      },
                      ...renderDeliveredFiles(manualDelivered),
                      delivered.missing > 0
                        ? h('p', { className: 'sd-note' },
                          t('dialog.categoryMissingDelivered', { n: delivered.missing }))
                        : null)
                      : null,
                    directoryStatus.error !== null
                      ? h('div', { className: 'sd-warning', role: 'alert' },
                        t('dialog.directoryDetailsFailed'),
                        h('button', {
                          type: 'button', className: 'sd-btn sd-btn-small',
                          onClick: retryDirectoryDetails,
                        }, t('dialog.retry')))
                      : null,
                    renderDirectoryGroup(deliveredDirs, t('dialog.categoryDeliveredDirs'), t('dialog.categoryDeliveredDirsDesc'), selection.deliveredDirs ?? [], toggleDeliveredDir),
                    renderDirectoryGroup(dependencyDirs, t('dialog.categoryDependencyDirs'), t('dialog.categoryDependencyDirsDesc'), selection.dependencyDirs ?? [], toggleDependencyDir),
                    h(CategoryCard, {
                      title: t('dialog.categoryManual'),
                      description: t('dialog.categoryManualDesc'),
                      meta: (plan.manualFiles?.length ?? 0) > 0
                        ? t('dialog.categoryManualSelected', { n: plan.manualFiles.length })
                        : undefined,
                    },
                    h('div', { className: 'sd-cat-actions' },
                      h('button', {
                        type: 'button', className: 'sd-btn sd-btn-small',
                        disabled: !canSelect, onClick: openPicker,
                      }, t('dialog.categoryChooseOther'))),
                    (plan.manualFiles?.length ?? 0) > 0
                      ? h('div', { className: 'sd-cat-list' },
                        h(FileList, { t, files: plan.manualFiles }),
                        h('div', { className: 'sd-warning' }, t('dialog.manualWarning')))
                      : null)))
                : null,
              plan.kept?.length > 0
                ? h(CategoryCard, {
                  title: t('dialog.categoryProtected'),
                  description: t('dialog.categoryProtectedDesc'),
                  meta: String(plan.kept.length),
                }, h('details', { className: 'sd-details' },
                  h('summary', null, t('dialog.showKept')),
                  h('div', { style: { marginTop: '8px' } },
                    h(FileList, { t, files: plan.kept, reason: true }))))
                : null)
            : null,
          error !== null ? h('div', { className: 'sd-error', role: 'alert' }, errorText(t, error)) : null)
      }

      const footer = result !== null
        ? h(React.Fragment, null,
          result.retryableOperations?.length > 0
            ? h('button', { type: 'button', className: 'sd-btn', disabled: busy, onClick: () => { void retryCleanup() } }, t('dialog.retryCleanup'))
            : null,
          h('button', { type: 'button', className: 'sd-btn primary', disabled: busy, onClick: close, 'data-autofocus': 'true' }, t('dialog.done')))
        : dialog.phase === 'error'
          ? h(React.Fragment, null,
            h('button', { type: 'button', className: 'sd-btn', onClick: close }, t('dialog.cancel')),
            h('button', { type: 'button', className: 'sd-btn primary', onClick: retry, 'data-autofocus': 'true' }, t('dialog.retry')))
          : h(React.Fragment, null,
            h('button', { type: 'button', className: 'sd-btn', disabled: busy || savingSelection, onClick: close }, t('dialog.cancel')),
            h('button', {
              type: 'button', className: finalIsDanger ? 'sd-btn danger' : 'sd-btn primary',
              disabled: busy || savingSelection || conversationChoice === null || fileChoice === null
                || dialog.phase !== 'choose' || plan === null
                || (fileChoice !== 'keep' && (selectedTotal === 0 || (fileChoice === 'recycle' && hasUnsupportedDirectory))),
              onClick: () => { void confirm() },
            }, busy ? t('dialog.working') : actionLabel))

      let pickerOverlay = null
      if (picker !== null && plan !== null) {
        const selectedLabels = new Map([
          ...(plan.manualFiles ?? []).map(file => [file.id, file.path]),
          ...picker.entries.map(entry => [entry.id, entry.path || entry.relative]),
        ])
        const rows = picker.entries.map(entry => h('li', { className: 'sd-picker-row', key: entry.id },
          h('input', {
            type: 'checkbox', checked: picker.selected.has(entry.id),
            disabled: picker.busy, onChange: () => togglePicked(entry.id),
          }),
          h('span', { className: 'sd-picker-name' }, entry.path || entry.relative || entry.name),
          h('span', { className: 'sd-picker-size' }, formatSize(entry.size))))
        let pickerContent
        if (picker.error !== null) {
          pickerContent = h('div', { className: 'sd-error', role: 'alert' }, picker.error?.message || t('dialog.picker.noWorkspace'))
        } else if (picker.loading) {
          pickerContent = h('div', { className: 'sd-note', role: 'status' }, h('span', { className: 'sd-spinner' }), t('dialog.picker.loading'))
        } else if (picker.entries.length === 0) {
          pickerContent = h('div', { className: 'sd-empty' }, t('dialog.picker.empty'))
        } else {
          pickerContent = h('ul', { className: 'sd-picker-list' }, rows)
        }
        const pickerBody = h('div', { className: 'sd-body' },
          pickerContent,
          picker.selected.size > 0 ? h('div', { className: 'sd-section' }, t('dialog.manualFiles')) : null,
          picker.selected.size > 0 ? h('div', { className: 'sd-note' }, [...picker.selected]
            .map(id => selectedLabels.get(id) ?? id).join('\n')) : null,
          h('div', { className: 'sd-warning' }, t('dialog.manualWarning')))
        const pickerFooter = h('div', { className: 'sd-foot' },
          h('button', { type: 'button', className: 'sd-btn', disabled: picker.busy, onClick: () => setPicker(null) }, t('dialog.picker.cancel')),
          h('button', {
            type: 'button', className: 'sd-btn primary', disabled: picker.busy || picker.loading,
            onClick: () => { void applyPicker() },
          }, picker.busy ? t('dialog.working') : t('dialog.picker.choose', { n: picker.selected.size })))
        const pickerDialog = h('div', {
          className: 'sd-dialog sd-picker', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sd-picker-title',
        },
        h('div', { className: 'sd-head' },
          h('h2', { className: 'sd-title', id: 'sd-picker-title' }, t('dialog.picker.title')),
          h('p', { className: 'sd-sub' }, picker.root || '')),
        pickerBody,
        pickerFooter)
        pickerOverlay = h('div', {
          className: 'sd-backdrop', style: { zIndex: 10010 },
          onMouseDown: (event) => {
            if (event.target === event.currentTarget && !picker.busy) setPicker(null)
          },
        }, pickerDialog)
      }

      let dirManagerOverlay = null
      if (dirManager !== null && plan !== null) {
        const existing = plan.classifications ?? []
        const classifiedPaths = new Set(existing.map(item => `${item.path}|${item.kind}`))
        const candidates = (plan.directoryCandidates ?? []).filter(item => !classifiedPaths.has(`${item.path}|delivered`)
          && !classifiedPaths.has(`${item.path}|dependency`))
        const candidateRows = candidates.map(item => h('li', { className: 'sd-picker-row', key: item.path },
          h('span', { className: 'sd-picker-name' }, `${item.path}${item.kind ? ` · ${item.kind === 'delivered' ? t('dialog.directoryDelivered') : t('dialog.directoryDependency')}` : ''}`),
          h('span', { className: 'sd-dir-actions' },
            h('button', { type: 'button', className: 'sd-btn sd-btn-small', disabled: dirManager.busy, onClick: () => addClassification(item.path, 'delivered') }, t('dialog.directoryAddDelivered')),
            h('button', { type: 'button', className: 'sd-btn sd-btn-small', disabled: dirManager.busy, onClick: () => addClassification(item.path, 'dependency') }, t('dialog.directoryAddDependency')))))
        const existingRows = existing.map((item) => {
          const detailText = item.available === false
            ? t('dialog.categoryUnavailable')
            : item.summaryReady === true
              ? t('dialog.categoryFileItem', { n: item.fileCount, size: formatSize(item.totalBytes) })
              : item.error !== null && item.error !== undefined
                ? t('dialog.directoryLoadFailedBadge')
                : t('dialog.directoryLoadingShort')
          return h('li', { className: 'sd-picker-row', key: `${item.path}|${item.kind}` },
            h('span', { className: 'sd-picker-name' },
              `${item.path} · ${item.kind === 'delivered' ? t('dialog.directoryDelivered') : t('dialog.directoryDependency')} · ${detailText}`,
              item.available === false ? h('span', { className: 'sd-badge' }, t('dialog.categoryUnavailable')) : null),
            h('span', { className: 'sd-dir-actions' },
              h('button', { type: 'button', className: 'sd-btn sd-btn-small', disabled: dirManager.busy, onClick: () => removeClassification(item) }, t('dialog.directoryRemove'))))
        })
        const addPathButtons = h('div', { className: 'sd-dir-path-row' },
          h('input', {
            type: 'text', className: 'sd-input', value: dirManager.path, placeholder: t('dialog.directoryPath'),
            disabled: dirManager.busy,
            onChange: (event) => setDirManager(current => current === null ? current : { ...current, path: event.target.value }),
          }),
          h('button', { type: 'button', className: 'sd-btn sd-btn-small', disabled: dirManager.busy || dirManager.path.trim().length === 0, onClick: () => addClassification(dirManager.path, 'delivered') }, t('dialog.directoryAddDelivered')),
          h('button', { type: 'button', className: 'sd-btn sd-btn-small', disabled: dirManager.busy || dirManager.path.trim().length === 0, onClick: () => addClassification(dirManager.path, 'dependency') }, t('dialog.directoryAddDependency')))
        const dirBody = h('div', { className: 'sd-body' },
          h('p', { className: 'sd-note' }, t('dialog.directoryDesc')),
          h('p', { className: 'sd-note' }, t('dialog.directoryAutoSave')),
          h('div', { className: 'sd-section' }, t('dialog.directoryExisting')),
          existing.length === 0
            ? h('div', { className: 'sd-empty sd-empty-small' }, t('dialog.directoryEmpty'))
            : h('ul', { className: 'sd-picker-list' }, existingRows),
          h('div', { className: 'sd-section' }, t('dialog.directoryCandidates')),
          candidates.length === 0
            ? h('div', { className: 'sd-empty sd-empty-small' }, t('dialog.directoryNoCandidates'))
            : h('ul', { className: 'sd-picker-list' }, candidateRows),
          h('div', { className: 'sd-section' }, t('dialog.directoryPath')),
          addPathButtons,
          dirManager.busy ? h('div', { className: 'sd-note', role: 'status' }, h('span', { className: 'sd-spinner' }), t('dialog.directorySaving')) : null,
          dirManager.error !== null ? h('div', { className: 'sd-error', role: 'alert' }, errorText(t, dirManager.error)) : null)
        const dirDialog = h('div', {
          className: 'sd-dialog sd-picker', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sd-dir-title',
        },
        h('div', { className: 'sd-head' },
          h('h2', { className: 'sd-title', id: 'sd-dir-title' }, t('dialog.directoryTitle')),
          h('p', { className: 'sd-sub' }, t('dialog.directoryDesc'))),
        dirBody,
        h('div', { className: 'sd-foot' },
          h('button', { type: 'button', className: 'sd-btn', disabled: dirManager.busy, onClick: closeDirManager }, t('dialog.directoryCancel'))))
        dirManagerOverlay = h('div', {
          className: 'sd-backdrop', style: { zIndex: 10010 },
          onMouseDown: (event) => {
            if (event.target === event.currentTarget && !dirManager.busy) setDirManager(null)
          },
        }, dirDialog)
      }

      return h(React.Fragment, null,
        h('style', null, css),
        h('div', {
          className: 'sd-backdrop',
          onMouseDown: (event) => { if (event.target === event.currentTarget) close() },
          onKeyDown,
        },
        h('div', {
          className: 'sd-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sd-dialog-title',
          ref: dialogRef, tabIndex: -1,
        },
        h('div', { className: 'sd-head' },
          h('h2', { className: 'sd-title', id: 'sd-dialog-title' }, t('dialog.title')),
          h('p', { className: 'sd-sub' }, plan === null ? (dialog.phase === 'error' ? '' : t('dialog.loading')) : t('dialog.subtitle', { title }))),
        h('div', { className: 'sd-body' }, body),
        h('div', { className: 'sd-foot' }, footer))),
        pickerOverlay,
        dirManagerOverlay)
    }

    function RecycleIcon({ size = 16 }) {
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      },
      h('path', { d: 'M7.5 8.5A7 7 0 0 1 19 11' }),
      h('path', { d: 'M19 6.5V11h-4.5' }),
      h('path', { d: 'M16.5 15.5A7 7 0 0 1 5 13' }),
      h('path', { d: 'M5 17.5V13h4.5' }))
    }

    function RecyclePage(props) {
      const renderFactorySlot = typeof props?.renderFactorySlot === 'function' ? props.renderFactorySlot : undefined
      const canPickFolder = useDirectoryPickerAvailable(renderFactorySlot)
      const [state, setState] = React.useState({ loading: true, data: null, error: null })
      const [tab, setTab] = React.useState('conversations')
      const [busy, setBusy] = React.useState(null)
      const [notice, setNotice] = React.useState(null)
      const [confirm, setConfirm] = React.useState(null)
      const [settingsDialog, setSettingsDialog] = React.useState(null)
      const [folderPickerOpen, setFolderPickerOpen] = React.useState(false)
      const [, refreshLocale] = React.useReducer(value => value + 1, 0)

      React.useEffect(() => {
        if (localeService === undefined) return undefined
        return localeService.subscribe(refreshLocale)
      }, [])
      React.useEffect(() => {
        let cancelled = false
        api('recycle/list', {}).then((data) => {
          if (!cancelled) setState({ loading: false, data, error: null })
        }).catch((failure) => {
          if (!cancelled) setState({ loading: false, data: null, error: failure })
        })
        return () => { cancelled = true }
      }, [])

      const t = localeService.bind(NS)

      const restoredText = (result) => {
        const f = result.restoredFiles?.length ?? result.restored.length
        const d = result.restoredDirectories?.length ?? 0
        return d > 0 ? t('page.restoredSelection', { f, d }) : t('page.restoredFiles', { n: f })
      }

      async function load() {
        setState(current => ({ ...current, loading: true }))
        try {
          const data = await api('recycle/list', {})
          setState({ loading: false, data, error: null })
        } catch (failure) {
          setState({ loading: false, data: null, error: failure })
        }
      }

      const openSettings = () => {
        const current = state.data?.settings
        if (current === undefined) return
        setFolderPickerOpen(false)
        setSettingsDialog({ path: current.root, busy: null, error: null })
      }

      const closeSettings = () => {
        if (settingsDialog?.busy) return
        setFolderPickerOpen(false)
        setSettingsDialog(null)
      }

      async function applySettings(action) {
        if (settingsDialog === null || settingsDialog.busy !== null) return
        const target = settingsDialog.path.trim()
        if (action === 'save' && target === '') {
          setSettingsDialog(current => current === null ? current : {
            ...current, error: t('page.settingsRequired'),
          })
          return
        }
        setSettingsDialog(current => current === null ? current : {
          ...current, busy: action, error: null,
        })
        try {
          if (action === 'save') await api('recycle/settings/save', { path: target })
          else await api('recycle/settings/reset', {})
          setFolderPickerOpen(false)
          setSettingsDialog(null)
          setNotice({
            kind: 'success',
            text: t(action === 'save' ? 'page.settingsSaved' : 'page.settingsResetDone'),
          })
          await load()
        } catch (failure) {
          setSettingsDialog(current => current === null ? current : {
            ...current,
            busy: null,
            error: `${t('page.settingsFailed')} ${failure?.message ?? ''}`.trim(),
          })
        }
      }

      const openFolderPicker = () => {
        if (!canPickFolder || settingsDialog === null || settingsDialog.busy !== null) return
        setSettingsDialog(current => current === null ? current : { ...current, error: null })
        setFolderPickerOpen(true)
      }

      const handleFolderPicked = (folder) => {
        setFolderPickerOpen(false)
        if (typeof folder !== 'string' || folder.length === 0) return
        setSettingsDialog(current => current === null ? current : { ...current, path: folder, error: null })
      }

      const handleFolderCancel = () => {
        setFolderPickerOpen(false)
      }

      const handleFolderError = (message) => {
        setFolderPickerOpen(false)
        setSettingsDialog(current => current === null ? current : {
          ...current,
          error: `${t('page.settingsPickFailed')} ${message ?? ''}`.trim(),
        })
      }

      async function perform(action, item) {
        setBusy(action)
        setNotice(null)
        setConfirm(null)
        let restoredRoot
        try {
          if (action === 'restore-all') {
            const conversation = await api('recycle/restore-conversation', { itemId: item.id })
            restoredRoot = conversation.rootSessionId
            if (item.filesAvailable) {
              const files = await api('recycle/restore-files', { itemId: item.id })
              setNotice({
                kind: 'success',
                text: `${t('page.restoredConversation')} ${restoredText(files)}`,
                conflicts: files.conflicts,
              })
            } else {
              setNotice({ kind: 'success', text: t('page.restoredConversation') })
            }
          } else if (action === 'restore-conversation') {
            const conversation = await api('recycle/restore-conversation', { itemId: item.id })
            restoredRoot = conversation.rootSessionId
            setNotice({ kind: 'success', text: t('page.restoredConversation') })
          } else if (action === 'restore-files') {
            const files = await api('recycle/restore-files', { itemId: item.id })
            setNotice({
              kind: 'success',
              text: restoredText(files),
              conflicts: files.conflicts,
            })
          } else if (action === 'delete-conversation') {
            await api('recycle/delete-conversation', { itemId: item.id })
            setNotice({ kind: 'success', text: t('page.deleted') })
          } else if (action === 'delete-files') {
            await api('recycle/delete-files', { itemId: item.id })
            setNotice({ kind: 'success', text: t('page.deleted') })
          } else if (action === 'empty') {
            await api('recycle/empty', {})
            setNotice({ kind: 'success', text: t('page.emptyDone') })
          }
        } catch (failure) {
          setNotice({ kind: 'error', text: failure?.message || t('page.loadFailed') })
        } finally {
          await load()
          setBusy(null)
          if (restoredRoot) {
            try { clientContext?.get?.('uiWorkspace')?.openSession(restoredRoot) } catch {}
          }
        }
      }

      const data = state.data
      const items = data?.items ?? []
      const conversationItems = items.filter(item => item.conversationAvailable)
      const fileItems = items.filter(item => item.filesAvailable)
      const visible = tab === 'conversations' ? conversationItems : fileItems
      const confirmText = confirm === null ? ''
        : confirm.action === 'empty' ? t('page.confirmEmpty')
          : confirm.action === 'delete-conversation' ? t('page.confirmDeleteConversation') : t('page.confirmDeleteFiles')
      const confirmLabel = confirm === null ? ''
        : confirm.action === 'empty' ? t('page.emptyTrash')
          : confirm.action === 'delete-conversation' ? t('page.deleteConversation') : t('page.deleteFiles')

      const fileList = (files) => h('ul', { className: 'sd-files' }, files.map((file, index) => h('li', {
        className: 'sd-file', key: `${file.path}-${index}`,
      },
      h('span', { className: 'sd-file-main' },
        h('span', { className: 'sd-path' }, file.path),
        file.type === 'directory' ? h('span', { className: 'sd-badge' }, t('page.directoryBadge')) : null,
        file.provenance === 'delivered-directory'
          ? h('span', { className: 'sd-badge' }, t('page.directoryProvenance'))
          : file.provenance === 'dependency'
            ? h('span', { className: 'sd-badge' }, t('page.dependencyProvenance')) : null,
        file.provenance === 'artifact'
          ? h('span', { className: 'sd-badge' }, t('page.artifactProvenance'))
          : file.provenance === 'history'
            ? h('span', { className: 'sd-badge' }, t('page.historyProvenance')) : null),
      h('span', { className: 'sd-meta' }, file.type === 'directory'
        ? t('dialog.categoryFileItem', { n: file.fileCount, size: formatSize(file.size) })
        : `${formatSize(file.size)}${file.pendingOriginalRemoval ? ` · ${t('page.pendingOriginalRemoval')}` : ''}`))))

      const countText = (item) => item.directoryCount > 0
        ? t('page.directoryFileCount', {
          n: item.containedFileCount ?? item.fileCount,
          d: item.directoryCount,
          size: formatSize(item.totalBytes),
        })
        : t('page.fileCount', { n: item.fileCount, size: formatSize(item.totalBytes) })

      let content
      if (state.loading && data === null) {
        content = h('div', { className: 'sd-note', role: 'status' }, h('span', { className: 'sd-spinner' }), t('page.title'))
      } else if (state.error !== null || data === null) {
        content = h('div', { className: 'sd-error', role: 'alert' },
          `${t('page.loadFailed')}${state.error?.message ? ` ${state.error.message}` : ''}`)
      } else if (data.available === false) {
        content = h('div', { className: 'sd-error', role: 'alert' }, t('page.binUnavailable', { reason: data.error || '' }))
      } else {
        content = h(React.Fragment, null,
          data.corrupt > 0 ? h('div', { className: 'sd-warning sd-notice' }, t('page.corrupt', { n: data.corrupt })) : null,
          h('div', { className: 'sd-tabs', role: 'tablist' },
            h('button', {
              type: 'button', role: 'tab', className: 'sd-tab', 'aria-selected': String(tab === 'conversations'),
              'data-active': String(tab === 'conversations'), onClick: () => setTab('conversations'),
            }, `${t('page.conversations')} (${conversationItems.length})`),
            h('button', {
              type: 'button', role: 'tab', className: 'sd-tab', 'aria-selected': String(tab === 'files'),
              'data-active': String(tab === 'files'), onClick: () => setTab('files'),
            }, `${t('page.files')} (${fileItems.length})`)),
          visible.length === 0
            ? h('div', { className: 'sd-empty' }, tab === 'conversations' ? t('page.emptyConversations') : t('page.emptyFiles'))
            : visible.map(item => {
              const isConversation = tab === 'conversations'
              const actionsDisabled = busy !== null
              return h('div', { className: 'sd-card', key: item.id },
                h('div', { className: 'sd-card-head' },
                  h('h3', { className: 'sd-card-title' }, item.title || item.id),
                  h('span', { className: 'sd-card-time' }, new Date(item.createdAt).toLocaleString())),
                h('div', { className: 'sd-card-meta' },
                  isConversation
                    ? h('span', null, t('page.conversationCount', { n: item.conversationCount }))
                    : h('span', null, countText(item)),
                  isConversation
                    ? h('span', null, item.workspaceTitle !== null ? t('page.workspace', { title: item.workspaceTitle }) : t('page.noWorkspace'))
                    : null,
                  isConversation && item.archived ? h('span', { className: 'sd-badge' }, t('page.archived')) : null,
                  isConversation && item.pinned ? h('span', { className: 'sd-badge' }, t('page.pinned')) : null,
                  isConversation && item.filesAvailable ? h('span', null, countText(item)) : null),
                !isConversation && (item.files?.length ?? 0) > 0
                  ? h('details', { className: 'sd-card-details' },
                    h('summary', null, t('page.showFiles', { n: item.files.length })),
                    h('div', { className: 'sd-card-list' }, fileList(item.files)))
                  : null,
                h('div', { className: 'sd-card-foot' },
                  isConversation
                    ? h(React.Fragment, null,
                      item.filesAvailable
                        ? h(React.Fragment, null,
                          h('button', { type: 'button', className: 'sd-btn primary', disabled: actionsDisabled, onClick: () => { void perform('restore-all', item) } }, t('page.restoreAll')),
                          h('button', { type: 'button', className: 'sd-btn', disabled: actionsDisabled, onClick: () => { void perform('restore-conversation', item) } }, t('page.restoreConversationOnly')))
                        : h('button', { type: 'button', className: 'sd-btn primary', disabled: actionsDisabled, onClick: () => { void perform('restore-conversation', item) } }, t('page.restoreConversation')),
                      h('button', { type: 'button', className: 'sd-btn danger-quiet', disabled: actionsDisabled, onClick: () => setConfirm({ action: 'delete-conversation', item }) }, t('page.deleteConversation')))
                    : h(React.Fragment, null,
                      h('button', { type: 'button', className: 'sd-btn primary', disabled: actionsDisabled, onClick: () => { void perform('restore-files', item) } }, t('page.restoreFiles')),
                      h('button', { type: 'button', className: 'sd-btn danger-quiet', disabled: actionsDisabled, onClick: () => setConfirm({ action: 'delete-files', item }) }, t('page.deleteFiles')))))
            }))
      }

      const settingsOverlay = settingsDialog === null ? null : h('div', {
        className: 'sd-backdrop',
        onMouseDown: (event) => {
          if (event.target === event.currentTarget && settingsDialog.busy === null) closeSettings()
        },
      },
      h('div', {
        className: 'sd-dialog sd-settings-dialog', role: 'dialog', 'aria-modal': 'true',
        'aria-labelledby': 'sd-settings-title',
      },
      h('div', { className: 'sd-head' },
        h('h2', { className: 'sd-title', id: 'sd-settings-title' }, t('page.settingsTitle')),
        h('p', { className: 'sd-sub' }, t('page.settingsSubtitle'))),
      h('div', { className: 'sd-body' },
        data?.settings ? h('p', { className: 'sd-note', style: { marginTop: 0 } },
          t('page.settingsCurrent', { path: data.settings.root })) : null,
        data?.settings ? h('p', { className: 'sd-note' },
          t('page.settingsDefault', { path: data.settings.defaultRoot })) : null,
        data?.available === false && data?.error
          ? h('div', { className: 'sd-warning', role: 'alert' },
            t('page.settingsUnavailable', { reason: data.error }))
          : null,
        items.length > 0
          ? h('p', { className: 'sd-note' }, t('page.settingsManyItems', { n: items.length }))
          : null,
        h('div', { className: 'sd-settings-field' },
          h('label', {
            className: 'sd-adv-label', htmlFor: 'sd-settings-path-input',
          }, t('page.settingsPathLabel')),
          h('div', { className: 'sd-settings-path-row' },
            h('input', {
              id: 'sd-settings-path-input', type: 'text', className: 'sd-input',
              value: settingsDialog.path, placeholder: t('page.settingsPlaceholder'),
              disabled: settingsDialog.busy !== null, 'data-autofocus': 'true', spellCheck: false,
              onChange: (event) => setSettingsDialog(current => current === null ? current : {
                ...current, path: event.target.value, error: null,
              }),
              onKeyDown: (event) => {
                if (event.key === 'Enter') { event.preventDefault(); void applySettings('save') }
              },
            }),
            canPickFolder ? h('button', {
              type: 'button', className: 'sd-btn',
              disabled: settingsDialog.busy !== null,
              onClick: openFolderPicker,
            }, t('page.settingsChooseFolder')) : null)),
        h('p', { className: 'sd-note' }, t('page.settingsHint')),
        settingsDialog.error !== null
          ? h('div', { className: 'sd-error', role: 'alert' }, settingsDialog.error)
          : null),
      h('div', { className: 'sd-foot' },
        h('button', {
          type: 'button', className: 'sd-btn sd-settings-reset',
          disabled: settingsDialog.busy !== null || data?.settings?.custom !== true,
          onClick: () => { void applySettings('reset') },
        }, settingsDialog.busy === 'reset' ? t('page.settingsResetting') : t('page.settingsReset')),
        h('button', {
          type: 'button', className: 'sd-btn', disabled: settingsDialog.busy !== null,
          onClick: closeSettings,
        }, t('page.cancel')),
        h('button', {
          type: 'button', className: 'sd-btn primary', disabled: settingsDialog.busy !== null,
          onClick: () => { void applySettings('save') },
        }, settingsDialog.busy === 'save' ? t('page.settingsSaving') : t('page.settingsSave')))))

      const folderPicker = settingsDialog === null || !canPickFolder ? null
        : renderFactorySlot('directory.browser', {
          open: folderPickerOpen,
          busy: false,
          onPicked: handleFolderPicked,
          onCancel: handleFolderCancel,
          onError: handleFolderError,
        }, { fallback: null })

      return h(React.Fragment, null,
        h('style', null, css),
        h('div', { className: 'sd-page' },
          h('div', { className: 'sd-page-inner' },
            h('div', { className: 'sd-page-head' },
              h('div', null,
                h('h1', { className: 'sd-page-title' }, t('page.title')),
                h('p', { className: 'sd-page-sub' }, t('page.subtitle')),
                data?.root ? h('p', { className: 'sd-page-path' }, t('page.path', { path: data.root })) : null),
              h('div', { className: 'sd-page-actions' },
                data?.settings ? h('button', {
                  type: 'button', className: 'sd-btn', disabled: state.loading || busy !== null,
                  onClick: openSettings,
                }, t('page.settingsButton')) : null,
                h('button', { type: 'button', className: 'sd-btn', disabled: state.loading || busy !== null, onClick: () => { void load() } }, t('page.refresh')),
                items.length > 0 && data?.available ? h('button', {
                  type: 'button', className: 'sd-btn danger-quiet', disabled: busy !== null,
                  onClick: () => setConfirm({ action: 'empty', item: null }),
                }, t('page.emptyTrash')) : null)),
            notice !== null ? h('div', { className: notice.kind === 'success' ? 'sd-success sd-notice' : 'sd-error sd-notice', role: notice.kind === 'success' ? 'status' : 'alert' },
              notice.text,
              notice.conflicts?.length > 0 ? h('div', null,
                h('p', { className: 'sd-note' }, t('page.filesConflicts', { n: notice.conflicts.length })),
                h('ul', { className: 'sd-note' }, notice.conflicts.map((conflict, index) => h('li', { key: index }, `${conflict.path}: ${conflict.reason}`)))) : null) : null,
            busy !== null ? h('div', { className: 'sd-note', role: 'status' }, h('span', { className: 'sd-spinner' }), t('page.busy')) : null,
            content)),
        confirm !== null ? h('div', {
          className: 'sd-backdrop',
          onMouseDown: (event) => { if (event.target === event.currentTarget && busy === null) setConfirm(null) },
        },
        h('div', { className: 'sd-dialog sd-confirm', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sd-confirm-title' },
          h('div', { className: 'sd-head' }, h('h2', { className: 'sd-title', id: 'sd-confirm-title' }, confirmLabel)),
          h('div', { className: 'sd-body' }, h('p', { style: { margin: 0 } }, confirmText)),
          h('div', { className: 'sd-foot' },
            h('button', { type: 'button', className: 'sd-btn', disabled: busy !== null, onClick: () => setConfirm(null), 'data-autofocus': 'true' }, t('page.cancel')),
            h('button', { type: 'button', className: 'sd-btn danger', disabled: busy !== null, onClick: () => { void perform(confirm.action, confirm.item) } }, confirmLabel)))) : null,
        settingsOverlay,
        folderPicker)
    }

    return {
      inject: ['contextMenus', 'slots', 'locale', 'uiSession', 'layout', 'uiWorkspace', 'sessions', 'workspaces'],
      apply(ctx) {
        localeService = ctx.locale
        clientContext = ctx
        ctx.effect(() => ctx.locale.register(NS, {
          en: dictionaries.en,
          zh: dictionaries.zh,
          'zh-CN': dictionaries.zh,
        }), 'session-file-recycle: dictionaries')
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: 'session-file-recycle-dialog', order: 1200,
        }, DeleteDialog))
        ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({
          name: 'contextMenu.icon', key: 'session-file-recycle.trash',
        }, TrashIcon))
        ctx.effect(() => {
          const panel = ctx.slots.register({
            name: 'main', key: 'session-file-recycle-recycle',
          }, RecyclePage)
          const row = ctx.slots.register({
            name: 'sidebar.panellist', id: 'session-file-recycle-recycle', order: 2,
            label: () => localeService.bind(NS)('nav.recycle'),
          }, RecycleIcon)
          return () => {
            if (typeof panel === 'function') panel()
            if (typeof row === 'function') row()
          }
        }, 'session-file-recycle: recycle bin panel')
        ctx.effect(() => ctx.contextMenus.register({
          id: 'session-file-recycle',
          target: 'session',
          order: 700,
          observe: () => [ctx.locale],
          resolve: (target) => {
            const t = ctx.locale.bind(NS)
            return [{
              id: 'delete',
              label: t('menu.delete'),
              icon: { key: 'session-file-recycle.trash' },
              danger: true,
              separatorBefore: true,
              afterContent: true,
              failureLabel: t('dialog.error.menu'),
              run: () => { void openDelete(target.sessionId, target.displayTitle) },
            }]
          },
        }), 'session-file-recycle: native Session menu')
      },
    }
  },
})
