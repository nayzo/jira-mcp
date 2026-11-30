# Changelog

## 2.0.1

### Fixed

- Comment and worklog previews now redact configured credentials before they are truncated. In 2.0.0, a credential crossing the 1,000 character limit could be partly returned to the MCP client.
- Responses over 5 MB and interrupted responses now return a clear error instead of "invalid JSON from server".

### Added

- Regression tests for preview redaction, the response size limit and the cancellation of Zephyr batches.

## 2.0.0

### Added

- Authenticated, loopback-only MCP Streamable HTTP alongside stdio.
- Typed custom-field aliases and optional creation defaults, user-supplied labels, and configurable linked test issue types and link names.
- A Node 22/24 CI matrix, real SDK integration tests against local HTTP fixtures, and npm Trusted Publishing with provenance.

### Breaking changes

- Install `@nayzo/jira-mcp`; the executable is still `jira-mcp`. Node.js 22.12 or later is required. Pass process environment variables explicitly; `.env` is no longer read automatically.
- Writes are disabled by default. Set `JIRA_ENABLE_WRITES=true` and pass `confirm: true` after user approval for every mutation. Unknown arguments and malformed IDs are rejected.
- No Jira project, custom field IDs, option labels, or linked test behavior are assumed. Set `JIRA_PROJECT_KEY` or pass `project_key`. Move legacy custom field arguments and environment settings to `JIRA_CUSTOM_FIELDS`, `custom_fields`, and optionally `JIRA_CREATE_FIELD_DEFAULTS`. `parent_epic` now uses Jira Cloud's `parent` field. Replace implicit labels with the `labels` argument.
- `link-tickets` requires `link_type`. To request a linked test, set `JIRA_TEST_ISSUE_TYPE` and `JIRA_TEST_LINK_TYPE`, then pass `create_test_ticket: true`. `AUTO_CREATE_TEST_TICKETS` no longer applies.
- Compact `get-ticket` responses show the sprint only when `JIRA_SPRINT_FIELD` is set; the field is no longer discovered automatically.
- Jira and Zephyr responses larger than 5 MB are rejected instead of being loaded in memory.
- Zephyr Squad requires `ZAPI_ACCOUNT_ID` in addition to the access key and secret. `get-test-steps` and `get-ticket` with `raw: true` return JSON text. Create success output no longer echoes the submitted fields; upstream error body details are omitted.
