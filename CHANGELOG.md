# Changelog

## Unreleased

## 0.14.0-beta

- New tool `eos_traceroute`: traces the path from inventory hosts to 1 to 4 destinations (IP literals or DNS names, same parsing, duplicate and `address_family` rules as ping) by running EOS `traceroute [vrf V] ip|ipv6 <destination> [source <address>]`. It needs only Diagnostic Permission, and is read-only/open-world annotated. A completed trace yields a Path Finding: `path` is `reached` when any probe on the last hop was answered by the `resolved_address` (whatever its `!X`-style marker) and `unreached` otherwise, with `hops[].responses[]` of `{ address, name?, rtt_ms, marker? }` or `null` for `*`. No route, unresolvable names and `%` errors are execution failures (`diagnostic_destination_no_route`, `diagnostic_destination_unresolved`, `diagnostic_command_failed`). New settings `diagnostics.tracerouteTimeoutMs` (45000, always sent as `runCmds.requestTimeout`), `maxTracerouteDestinationsPerRequest` (4), `maxTracesPerRequest` (16) and `tracerouteOverallOperationTimeoutMs` (120000), reported under `limits.diagnostics`; new error codes `traceroute_device_time_limit_reached` and `diagnostic_trace_limit_exceeded`. Ping and traceroute now share the destination-lookup failure interpretation. See [ADR 0013](docs/adr/0013-bounded-traceroute.md). Traceroute runs without `enable`, so an EOS role that may trace but not enable can use it.
- `eos_ping` destinations may now be DNS host names as well as IP literals, resolved by the executing device's own resolver and never by the server. Names are syntax-checked as RFC 1123 host names (`diagnostic_address_invalid` otherwise); the unspecified/multicast/reserved/link-local restrictions apply only to literals. New optional `address_family` (`ipv4` | `ipv6`) selects the family for names: it defaults to the `source` family, else IPv4, and a value contradicting `source` is rejected with `diagnostic_address_family_conflict`. Every ping finding gains `resolved_address`, parsed from EOS's ping header (a missing or invalid address is `diagnostic_output_unrecognized`). A name the device cannot resolve, or one without an address of the requested family, fails with the new `diagnostic_destination_unresolved`, and a device with no route (`connect: Network is unreachable`) fails with the new `diagnostic_destination_no_route` instead of `diagnostic_command_failed`. Names are duplicates when equal ignoring case and a trailing dot. See [ADR 0012](docs/adr/0012-dns-name-destinations.md). Legacy numeric IPv4 forms such as `0x7f000001` or `0x7f.1` are rejected, because the device's resolver would read them as addresses and skip the literal restrictions.

## 0.13.1-beta

- Adds optional inventory `mcp_user` in canonical Ansible-style YAML only. Simplified inventories reject `mcp_user` and retain their existing `ansible_user`/server-default username resolution. The MCP connection username resolves from effective `mcp_user`, then effective `ansible_user`, then `defaultConnection.ansibleUser`, so a shared inventory can keep its Ansible account while using a dedicated MCP account. Inventories without `mcp_user` retain their username behavior; supplied `mcp_user` values must be non-empty strings.

## 0.13.0-beta

- `eos_run_show` now runs `show event-monitor` commands (**Event Queries**, **Event SQL Queries** and **Event Monitor Status**) in EOS privileged mode, closing issue #20. No new tool. The server alone decides: a built-in list of **Privileged Show Commands**, currently `show event-monitor`, in `src/show/privilegedShow.ts`, matched on whole words case-insensitively (abbreviations do not match). A request runs with `enable` only when every command is on the list; a mix is rejected with `show_command_privilege_mixed`. Callers have no input that requests privileged mode, and each command result in a privileged request carries `privileged: true`. See [ADR 0011](docs/adr/0011-event-monitor-queries.md).
- New server setting `privilegedShowCommands` (default `["show event-monitor"]`). Operators can narrow it (`[]` turns privileged mode off) but never widen it; any other entry fails config loading. `eos_get_server_info` reports it under `capabilities.privileged_show_commands`.
- `show event-monitor sqlite <statement>` is guarded: one `SELECT` or `WITH` statement, one trailing `;` allowed, no other `;`, no control characters, backticks, `$` or `&`, no single `|` (only `||`), and no `>` followed by a file location such as `flash:`. Abbreviations of `sqlite` (any prefix, such as `sq` or `s`) are treated the same and dispatched as `sqlite`; eAPI on cEOS 4.34.3M already rejects them ("Incomplete token"), so this is defense in depth, and the guard applies even when `privilegedShowCommands` is `[]`. Rejections use `event_monitor_sqlite_rejected`. On cEOS 4.34.3M `ATTACH DATABASE` and `VACUUM INTO` created files on flash even though the event database is read-only. Other event-monitor commands keep the normal metacharacter check, which blocks `| tee flash:x`.
- A stopped **Event Monitor** (EOS default; the server never starts it) now fails with `event_monitor_not_running`, classified in the eAPI client for any tool. Its message adds a hint that an operator must start the **Event Monitor**. Event monitor output is text only, so in `auto` mode privileged requests are sent as text directly, without a JSON attempt. There is no default row limit: add `limit N` or `match-time last-hour`, or SQL `LIMIT`; `maxResponseSizeBytes` bounds output.

## 0.12.0-beta

- **Behaviour change:** `eos_ping` and `eos_packet_capture` are now enabled by default. `mcp_diagnostics_allowed` and `mcp_packet_capture_allowed` default to `true` for read-allowed EOS hosts; set either to `false` (on a host, group or globally) to opt out. `mcp_read_allowed: false` and `mcp_diagnostics_allowed: false` still deny capture. Packet captures can reveal cleartext secrets, so disable `mcp_packet_capture_allowed` where that matters.

## 0.11.2-beta

- Internal: inventory validation now reuses the parsed inventory model for startup connection checks, avoiding a second file read and ensuring both checks use the same inventory snapshot.
- Internal: read tools compose their response types from the shared Target response and discriminated success/failure entries. Successful payload fields are required after narrowing by status; response JSON is unchanged.

## 0.11.1-beta

- A diagnostic call that reaches its deadline now names the setting that controls it: `eos_ping exceeded diagnostics.overallOperationTimeoutMs 60000`, or `diagnostics.captureOverallOperationTimeoutMs` for a capture. Before, both named the top-level `overallOperationTimeoutMs`, which bounds read tools only. The `operation_timeout` code is unchanged.
- Internal: read tools and the diagnostic executor now share one `runTargetOperation`, from Target to finished response, in place of the `readExecution` helpers each assembled itself. The executor no longer copies the server config to set its deadline.
- Internal: server wiring now owns and closes the shared per-device eAPI slots, so the diagnostic executor no longer closes slots that reads share. The executor requires its slots instead of creating a private set when none is passed, and diagnostic connections get their HTTP timeout directly instead of having it overwritten after resolution. There is no user-visible behaviour change.

## 0.11.0-beta

0.10.0-beta was not published to npm, so upgrading from 0.9.0-beta picks up both this section and the 0.10.0-beta section below.

- Cancelling a diagnostic call, or reaching its overall deadline, no longer closes its in-flight eAPI requests. The call still returns `operation_aborted` or `operation_timeout` at once, and each in-flight slot still turns uncertain, but the request keeps running until the device answers, its HTTP timeout, or server shutdown. A confirmed answer now frees the slot early, as ADR 0006 always described. Before, every cancelled ping held its slot for the full `commandTimeoutMs` (30 s by default), even when the device finished in a few seconds. Closing the request never stopped the command on EOS.
- Internal: the diagnostic runner returns one closed outcome (output, device time limit, or a failure that says whether the request was ever dispatched) instead of throwing. `DiagnosticExecutionError` is removed, and raw EOS evidence travels as a typed field rather than in error details.

## 0.10.0-beta

- Adds `eos_packet_capture`, a bounded **Packet Capture** of control-plane traffic on one interface of an inventory host or group. It requires `mcp_packet_capture_allowed` on every resolved host and runs one text-mode `tcpdump interface <INTF> [vrf <VRF>] packet-count <N> [filter <FILTER>]` per host, filter last, always sending EOS `requestTimeout` equal to the window. `interface` must be a full Ethernet, Management, Loopback, Port-Channel, Vlan, Tunnel or Vxlan name, or `any`; `vrf` is accepted only with `any`; `filter` is a pcap-filter expression of up to 4096 characters without control characters. Each host's finding is `complete` with tcpdump's lines verbatim in `packets`. Captures see only traffic sent or received by the device's control plane. New `diagnostics` settings, reported under `limits.diagnostics`: `defaultCapturePacketCount` (10), `maxCapturePacketCount` (1000), `defaultCaptureWindowSeconds` (10), `maxCaptureWindowSeconds` (60), `maxCapturePacketsPerRequest` (2000, hosts × packet count) and `captureOverallOperationTimeoutMs` (90000). The tool advertises `readOnlyHint: true` and `openWorldHint: false`. See [docs/DIAGNOSTICS.md](docs/DIAGNOSTICS.md#packet-capture) and [ADR 0010](docs/adr/0010-bounded-synchronous-packet-capture.md).
- A packet capture that the device timer ends before `packet_count` packets arrive is now a successful entry with an unfilled **Capture Finding**, `capture: "unfilled"` with an empty `packets` array, and frees its slot at once. Unfilled means fewer matching packets than requested arrived within the window, not that none arrived; EOS discards a partial capture. Only a correlated RPC error 1001 in which `enable` succeeded and tcpdump's own result is EOS's "Command exceeded its allowed time limit" is classified this way; a time limit hit during `enable` means no capture ran, so it stays uncertain like any other post-dispatch error, HTTP timeout, transport loss or cancellation. No retries.
- A packet capture whose response is successful but empty, which is how EOS answers when tcpdump rejects the **Capture Filter** or cannot capture on the interface, now fails that host's entry with `packet_capture_filter_rejected` instead of `diagnostic_output_unrecognized`, and frees its slot at once. The message names both likely causes. It is never reported as a complete or unfilled finding, so a malformed filter does not look like "no traffic". EOS does not check pcap-filter syntax itself; `packet_capture_filter_invalid` remains the server's check before dispatch.
- At most `diagnostics.captureDeviceConcurrency` (default 1) packet captures, active or uncertain, now hold slots on one device at a time, so two captures can no longer take both diagnostic slots and block every ping to that device for up to a window. A second capture to the same device queues until the first frees its slot, within `captureOverallOperationTimeoutMs`; pings and reads to that device do not wait behind it, and captures to different devices still run at once. With defaults one capture, one ping and one read can run on a device together. The setting must not exceed `diagnostics.deviceConcurrency`. Each host in the capacity snapshot gains `kinds`, its diagnostic slots split by kind: `active_count`, `uncertain_count` and `queued_count` for each kind holding or awaiting a slot on that host. Server info adds `limits.diagnostics.capture_device_concurrency`.
- A ping that EOS's own request timer stops, the same correlated RPC error 1001 that ends an unfilled capture, now fails its entry with `ping_device_time_limit_reached` and frees its slot at once, instead of holding it as uncertain for `commandTimeoutMs`. EOS returns none of the ping's output, so no reachability is reported. On cEOS 4.34.3M the reply has the same shape as tcpdump's and no ping process remains afterwards. A time limit hit during `enable` stays uncertain.
- An uncertain diagnostic slot is now held for that execution's own budget: `commandTimeoutMs` for ping, as before, and the window plus 2 s for a packet capture.
- Adds **Packet Capture Permission**: the inventory variable `mcp_packet_capture_allowed`, denied by default and inherited like `mcp_diagnostics_allowed`. A host is capture-allowed only when it is read-allowed, diagnostics-allowed and opted in, so read denial or a missing diagnostic opt-in also denies capture. Non-boolean values fail validation. `eos_list_inventory` reports `packet_capture_allowed` per host, and `validate-inventory --json` now includes `hosts` with each host's `read_allowed`, `diagnostics_allowed` and `packet_capture_allowed`. Captures can reveal cleartext secrets in decoded protocols, such as SNMPv1/v2c community strings; see [docs/DIAGNOSTICS.md](docs/DIAGNOSTICS.md) and [ADR 0010](docs/adr/0010-bounded-synchronous-packet-capture.md).
- Read tools (`eos_probe_devices`, `eos_run_show`, `eos_show_logging`, `eos_get_facts`, `eos_get_running_config`) now honour MCP request cancellation. A cancelled read previously kept waiting for its shared per-device eAPI slot and then still ran; it now stops waiting, never dispatches, and frees its queued slot, as [ADR 0009](docs/adr/0009-shared-per-device-eapi-slots.md) describes.

## 0.9.0-beta

- **Breaking:** `diagnostics.deviceConcurrency` now limits each device instead of the whole server process, and its default drops from 5 to 3, the measured cEOS 4.34.3M eAPI concurrency. The new `diagnostics.maxConcurrentDiagnostics` (default 32) caps the whole server; `deviceConcurrency` must not exceed it. Pings to different devices no longer queue behind one another, a ping waiting on a busy device no longer holds up one to a free device, and uncertain slots on one device no longer block others. A configuration that used `deviceConcurrency` to cap the whole server should also set `maxConcurrentDiagnostics`. The capacity snapshot adds `device_limit` and a per-host `devices` breakdown, and server info adds `limits.diagnostics.max_concurrent_diagnostics`. See [ADR 0007](docs/adr/0007-per-device-diagnostic-concurrency.md).
- Every tool now advertises MCP `readOnlyHint: true`, and `eos_ping` also `openWorldHint: true`, so clients such as Claude Code and Codex can run independent EOS calls concurrently. Previously Claude Code ran several pings or show commands issued together one at a time, and Codex needed `supports_parallel_tool_calls = true`, which the README's Codex examples no longer set. Some clients may also prompt less often before a ping; inventory diagnostic permission and server-side limits are unchanged. See [ADR 0008](docs/adr/0008-read-only-tool-annotations.md).
- **Breaking:** reads and diagnostics now share each device's eAPI slots across all calls. Top-level `deviceConcurrency` now limits the requests one device runs at once, reads and diagnostics together, and its default drops from 5 to 3, the measured cEOS 4.34.3M eAPI concurrency. Its old per-call role moves to the new `readFanOut` (default 10, hosts one read call contacts at once). `diagnostics.deviceConcurrency` drops from 3 to 2 and must not exceed the top-level value, so concurrent pings always leave a slot for show commands; on cEOS, three 10-packet pings could otherwise delay every read to that device for about 10 s, the default `readTimeoutMs`. `readTimeoutMs` now starts once a read's slot is granted. The capacity snapshot adds `eapi_device_limit` and per-host `read_active_count` and `read_queued_count`; server info adds `limits.read_fan_out`. A configuration that raised only `diagnostics.deviceConcurrency` must also raise the top-level value. See [ADR 0009](docs/adr/0009-shared-per-device-eapi-slots.md).

## 0.8.1-beta

- **Breaking:** removes the durable diagnostic ledger and its exclusive lock, so several MCP servers (for example two chat sessions, or the desktop app alongside Claude Code) can use the same inventory at once. Previously a second server failed to start whenever any host allowed diagnostics, losing every tool. See [ADR 0006](docs/adr/0006-in-memory-timed-diagnostic-capacity.md), which supersedes ADRs 0002 to 0004.
- When a ping's remote completion is unknown (timeout, cancellation, lost connection, malformed or uncorrelated response), its slot is now held for `diagnostics.commandTimeoutMs` and then freed automatically instead of indefinitely; a late confirmed response frees it sooner. New work queues behind held slots within the overall deadline. Server info reports `releases_at` for each uncertain reservation. `deviceConcurrency` now limits each server process rather than an inventory.
- Ping requests now send EOS's native `runCmds.requestTimeout`, set to `diagnostics.commandTimeoutMs`, so the switch itself interrupts a ping that outlives its budget. On by default; set `diagnostics.nativeRequestTimeout: false` if an EOS version rejects the field. Server info reports it as `limits.diagnostics.native_request_timeout`. Verified on cEOS 4.34.3M only.
- Removes the `inspect-diagnostics` and `release-diagnostics` commands, fencing attestations and release audit, the `diagnostics.stateFile` setting (now rejected with guidance), the `diagnostic_capacity_uncertain` and `diagnostic_state_*` errors, and the capacity snapshot's `scope`, `storage_error_code` and `rpc_request_id` fields (`reservation_id` is the wire RPC ID). Old ledger files under `~/.local/state/eos-mcp-server/` are no longer read and can be deleted.

## 0.8.0-beta

0.7.0-beta was not published to npm, so upgrading from 0.6.1-beta picks up both this section and the 0.7.0-beta section below.

- **Breaking:** `eos_ping` replaces `destination` with `destinations`, an array of 1 to `diagnostics.maxDestinationsPerRequest` (default 16) unique IP literals. Use `destinations: ["<ip>"]` for a single ping; the old field is rejected with guidance. Duplicates are compared by canonical address, so different IPv6 spellings of one address are rejected, while an IPv4 address and its IPv4-mapped IPv6 form stay distinct. Destinations run concurrently within the existing diagnostic concurrency, each with its own reservation. Results always contain one entry per host and destination, each carrying `destination`, and `summary` counts those entries rather than devices. All destinations are validated before dispatch, and `maxProbesPerRequest` now counts hosts × destinations × count. Server info reports `limits.diagnostics.max_destinations_per_request`. See [ADR 0005](docs/adr/0005-multi-destination-ping.md).
- Routes diagnostics through a per-kind `DiagnosticDefinition` (prepare, probe cost, interpret), so the executor no longer contains ping-specific logic.
- Documents the Codex `supports_parallel_tool_calls = true` opt-in in the README's Codex configuration examples. Without it, Codex runs independent EOS tool calls serially.
- Refreshes locked dependencies with `npm audit fix`, including `@modelcontextprotocol/sdk` 1.32.2 and its HTTP-transport dependencies. One advisory remains: zod's memory exhaustion when validating oversized constrained collections is fixed only in zod 4, which needs a separate migration.

## 0.7.0-beta

- Refactors diagnostic queueing and reservation transitions into separate paths, makes pre-/post-dispatch error handling explicit, and shares audit hashing and snapshot normalization. Ledger formats, schema versions, and safety policy are unchanged; adds coverage for queued journal failure without invalidating already-completed work.
- Retains uncertain diagnostic capacity for correlated malformed text results instead of mistaking validation failure for completion. Offline inspection now reads integrity, schema, reservations, and audit in one SQLite transaction, preventing mixed before/after release snapshots.
- Adds offline `release-diagnostics` with exact ID scope, a private bounded fencing-attestation file, explicit confirmation, exclusive ledger ownership, and atomic audit-plus-release. Records actual OS identity separately from the claimed verifier and checks content digests; it does not verify fencing truth or expose an MCP reset. Schema 1 migrates transactionally to schema 2, preserving unresolved work; `inspect-diagnostics` exposes read-only audit history. Exact committed retries are no-ops; changed attestation reuse is rejected.
- Validates JSON-RPC 2.0 response IDs and exclusive result/error envelopes before accepting output or retrying read-only JSON fallback. Missing/stale acknowledgements retain uncertain diagnostic capacity. New ledger reservations persist the exact wire RPC ID before dispatch; offline inspection distinguishes legacy records without one. IDs provide correlation, not an EOS status token or retry/deduplication guarantee.
- Adds `eos_ping`: bounded IPv4/IPv6 diagnostics executed on inventory hosts/groups, optional VRF/source IP, normalized loss/RTT and reachability findings, and opt-in original EOS text. Requires inherited `mcp_diagnostics_allowed: true`; read denial still vetoes execution. No configuration changes, automatic retries, or SSH/shell fallback.
- Fixes read-only auto output fallback for EOS code 1003 (`unconverted command`) and aligns optional read integration hostnames with the checked-in unprefixed topology. Ping's single-execution text path still never retries.
- Adds configurable `diagnostics` limits/timeouts with sensible defaults, ledger-scoped admission across simultaneous calls, and indefinite fail-closed reservations when device completion is unknown. Reports permission in inventory views, effective limits and live reservation state in server info, and a structured `diagnostic_capacity_uncertain` error when uncertainty exhausts capacity. Reservations are committed before dispatch to a private, inventory-keyed SQLite ledger and survive restart as uncertain. A crash-released ownership lock prevents competing owners; storage errors fail closed. Adds optional `diagnostics.stateFile` and offline, read-only `inspect-diagnostics`. Offline operator-attested release is available; a machine-verified native remote deadline/completion facility remains unresolved; post-dispatch RPC interruption errors do not prove completion. Qualified on cEOS 4.34.3M; traceroute and packet capture remain future work.
- Publishes the package to npm as `@aristanetworks/eos-mcp-server` (#14). The installed command is still `eos-mcp-server`. The release workflow publishes through npm trusted publishing, and prerelease tags go to the `next` dist-tag. The release tarball is now named `aristanetworks-eos-mcp-server-<version>.tgz`.
- Upgrading from a `.tgz` install: run `npm uninstall -g eos-mcp-server` before `npm install -g @aristanetworks/eos-mcp-server`. Both packages provide the same `eos-mcp-server` command.

## 0.6.1-beta

- eAPI requests now send `version: "latest"` instead of a hardcoded `version: 1`, so JSON output uses each command's current schema (#10). This changes JSON output from `eos_run_show`, `eos_get_facts`, and `eos_probe_devices`; text output is unaffected.
- Adds the `eapiVersion` config option (`latest` or `1`, default `latest`) to pin the original schema, and exposes it as `capabilities.eapi_version` in server info.

## 0.6.0-beta

- Refactoring EapiDeviceReader to hide connection information

## 0.5.3-beta

- Upgrades Node.js requirement to v24 LTS (Krypton).
- Updates GitHub Actions workflows to use Node 24/26.
- Refactoring how json/text outputs are handled.
- Removes configuration-changing scaffolding; the server is permanently read-only.

## 0.5.2-beta

- Refreshes the `qs` transitive dependency lock to clear the current `npm audit` finding.
- Adds fail-closed validation for known security-sensitive inventory variable types before effective policy evaluation.

## 0.5.1-beta

- Fixes `eos_run_show` being advertised with an empty input schema by moving its `command` XOR `commands` validation from a Zod `.superRefine()` into the tool handler; the wrapping `ZodEffects` was hiding `.shape` from the MCP SDK's schema normalizer, leaving callers unable to pass arguments.
- Adds a stdio smoke regression that asserts every tool with arguments advertises a non-empty `inputSchema.properties` containing `target`.
- Refactors logging request validation and EOS logging command construction into a dedicated Logging Query module.

## 0.5.0-beta

- Adds `eos_show_logging` for bounded, threshold-filtered EOS logging retrieval.
- Adds `maxLoggingMessagesPerRequest` config and exposes it through server info.
- Updates integration tests to resolve containerlab devices by hostname instead of ephemeral IPs.

## 0.4.0-beta

- Hardens eAPI response handling with invalid-JSON errors and runCmds result-count validation.
- Centralizes final read-tool response-size enforcement on the shared result envelope so tool-specific metadata is included in the limit check.
- Refactors inventory model construction into focused effective-vars, graph, and access-policy modules.
- Refactors MCP tool registration into shared tool definitions.
- Improves config file read failures with machine-readable `AppError` details.
- Sanitizes packaged example inventories and release documentation for public distribution.
- Refreshes transitive dependency locks to clear `npm audit` findings.
- Adds regression coverage for shared final-envelope response-size enforcement.

## 0.3.0-alpha

- Ships the Phase 1 read-only MCP server for Arista EOS eAPI.
- Adds read-only MCP tools for server info, inventory listing, probing, show commands, facts, and running-config retrieval.
- Adds strict inventory validation, fail-closed target resolution, startup connection validation, response-size limits, and read-operation timeout handling.
- Adds CLI commands for serving over stdio, validating inventory, printing server info, and probing targets.
