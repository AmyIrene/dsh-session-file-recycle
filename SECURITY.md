# Security policy

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting for `AmyIrene/dsh-session-file-recycle` instead of opening a public issue with exploit details.

Do not attach real session logs, API keys, tokens, credentials, or unredacted workspace paths. Use a minimal reproduction with temporary test data.

## Supported versions

Security fixes are prepared for the latest released version on the current public 0.8.x line. The plugin targets DSH `^0.4.0-rc.1`.

## Security model

- The plugin runs as a DSH Host plugin with the same operating-system permissions as the DSH process. It is not a sandbox.
- Its browser routes use the DSH Web server with `auth: 'required'`. DSH admission is responsible for source checks and confirming a live authenticated UI peer. The plugin adds no model-callable tools.
- The plugin has no runtime dependencies, install scripts, telemetry, or external network requests. The client communicates only with same-origin DSH routes.
- Automatic file eligibility requires positive ownership evidence and rechecks paths, links, fingerprints, and directory summaries before changes are committed. Explicitly selected manual items are the user's responsibility; the UI warns when a selected item cannot be verified as newly created.
- The plugin-managed recycle bin is not the operating-system recycle bin. Saved session logs and files are stored unencrypted and retain their original content. Permanent deletion and emptying the bin are irreversible and are not a secure erase.
- Recycle-bin locations and all other settings are stored in the plugin's DSH storage. A location is checked before it is activated; changing it never moves or deletes content in the old location.

## Scope

Issues in DSH itself should be reported to the DSH project. Reports about the plugin's path checks, ownership evidence, route authorization, archive integrity, rollback behavior, or handling of untrusted manifests are in scope.
