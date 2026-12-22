# Export compatibility phase 2

`src/export-compatibility-v2.ts` provides a bounded, read-only compatibility preview for Clash/Mihomo, sing-box, URI links, and Base64 link subscriptions. It reports `lossless`, `partial`, or `unsupported` per node and format, with stable reason codes and field names only.

The preview is advisory: it does not export credentials, servers, URLs, or raw option values, and it does not mutate nodes. Clash/Mihomo preserve the structured node fields; sing-box and URI formats report protocol or field limitations before export. Base64 uses the same compatibility rules as links. XHTTP VLESS links and Hysteria2 `pinSHA256` links are called out explicitly.

The export preflight checks serialized output by importing it again and compares
target-specific canonical projections, so equivalent encodings and target
defaults do not appear as field loss. This comparison does not change the
global connection identity or persisted deduplication fingerprints.

The subscription parser also accepts supported sing-box node outbounds. It does
not import routing or selector behavior as node inventory, and rejects unknown
outbound fields or connection settings with non-null values it cannot retain
rather than silently discarding them; null values are treated as absent.

Diagnostic field names are limited to 64 ASCII letters, digits, underscores, or hyphens (starting with a letter). Malformed names are rejected with the fixed input error rather than reflected in the response; this bounds metadata and prevents values embedded in attacker-controlled object keys from appearing in diagnostics.

Each node/format diagnostic includes `fieldCoveragePercent`: the percentage of that node's supplied detail keys that the target exporter is expected to preserve, rounded to one decimal place. It is `null` if there are no detail keys. Unsupported nodes report zero when fields are present. This key-count summary supplements the explicit field lists; it is not a semantic-equivalence or client-compatibility guarantee.

Phase 10 adds `fieldCounts: { provided, preserved, dropped }` alongside the
field lists. These bounded counts correspond exactly to the diagnostic's
top-level detail-key lists and let clients summarize coverage without
recounting them. They do not imply that nested values or runtime semantics are
equivalent across targets.

The administrator-only heavy-rate-limited `GET /api/export/compatibility` diagnoses at most 500 nodes per format and optionally accepts one `format` from the documented set. It applies current templates, smart groups, and disabled/dead filtering before analyzing each target; nodes with malformed or missing `server`/`port` remain in the bounded selection so endpoint problems appear in diagnostics and assignments instead of being hidden by pre-filtering. `limits.truncated` identifies inventory overflow. The response is a compatibility report, not byte-for-byte export output or a guarantee of client runtime compatibility. VLESS XHTTP is marked unsupported for sing-box because the current exporter skips that node entirely. Field representability is delegated to the exporter's own whitelist to keep protocol-specific Reality and transport rules aligned.

## Phase 11 TLS validation diagnostic

Persisted non-boolean values for `tls`, `skip-cert-verify`, or `ech-opts.enable` return the fixed `TLS_FLAGS_INVALID` reason code across all formats. Non-boolean `udp` values return `UDP_FLAG_INVALID`; null and absent UDP remain accepted. Reality options without enabled TLS, a nonblank public key, or a valid short ID return `REALITY_FIELDS_INVALID`. These specific errors do not echo supplied values or change the exporter's rejection behavior.

## Phase 12 deterministic ordering

Diagnostic field names, reason codes, and selected formats use locale-independent code-point ordering. Identical reports therefore remain stable across runtimes with different default locale collation; compatibility decisions and export output are unchanged.

## Phase 13 link-specific support codes

`XHTTP_LINK_SUPPORTED` and `PIN_SHA256_SUPPORTED` appear only in URI-link and
Base64-link diagnostics. These codes describe support in those link encoders,
not generic preservation by Clash/Mihomo or sing-box; statuses and exports are
unchanged.

## Phase 14 credential presence diagnostic

`AUTHENTICATION_FIELD_EMPTY` reports when a recognized protocol is missing a
required credential field (for example, a VLESS/VMess UUID or a password for
password-authenticated protocols). It checks for a string with nonzero length
without trimming it, because whitespace can be literal credential data. An
empty Shadowsocks password is supported and is not reported missing. The
diagnostic is advisory only: it does not change export behavior, and no
credential values are returned.

Phase 15 adds `missingCredentialCount`, the count of empty required credential
fields for recognized protocols (at most two). It is zero when credentials are
complete or the protocol has no known credential requirements. The count does
not identify fields or expose values, and does not change compatibility status
or exporter behavior.

Phase 16 adds `credentialCoveragePercent`, the percentage of known required
credential fields present under the diagnostic's credential rules (one decimal
place). It is `null` for protocols without a defined credential requirement
and does not affect status or export behavior.

## Phase 17 per-format summaries

`GET /api/export/compatibility?summary=1&limit=100` returns `summaryOnly: true`
and omits `nodes`, including their IDs and detail field names. Omit `summary`
for the usual node diagnostics. The only accepted value is `1`, once. Both
views accept the same optional `format` and `limit` (1–500 per format, default
500). Both use the same administrator permission, heavy-read limit, inventory
read and diagnostic checks. Summary mode reduces the response size.

Both views include `byFormat` in the order of `formats`. For each format,
`selectedNodes` counts the matches after templates and inventory filters,
before applying `limit`. `evaluatedNodes` counts the nodes actually diagnosed.
`truncated` indicates that some matches for this format were omitted. The
existing `limits.truncated` still compares the entire inventory to `limit`.

`lossless`, `partial` and `unsupported` sum to `evaluatedNodes`. The top-level
`summary` adds these counts across formats, so a node evaluated for five
formats contributes five results. `missingCredentialNodes` counts a node once
per format even when several required fields are missing. `codeCounts` lists
the observed fixed codes and their counts in code-point order. Several codes
may apply to one node, including support notices. An empty selection returns
zero counts and an empty list of codes for each requested format.

The preview now uses the [protocol matrix](protocol-matrix.md) to check base
format support before evaluating individual options. Snell is supported in
Clash and Mihomo, with advisory `psk` presence checks. SSR is unsupported in
sing-box. The actual exporters are unchanged.

## Phase 18 bounded sample coverage

Each `byFormat` row adds `losslessPercent`, `partialPercent`, and
`unsupportedPercent`, each rounded to one decimal place, plus `coverageBand`.
The denominator is that format's `evaluatedNodes`. Independent rounding can
make the percentages sum to 99.9 or 100.1. All three are `null` for an empty
sample. The band uses counts before rounding.

## Phase 26 fallback recommendations

`fallbackRecommendations` includes formats with at least one issue in the
bounded evaluation sample. Each alternative is ordered by most recovered
blocked nodes, fewest currently-ready nodes lost, then format name. The three
counts compare only nodes evaluated in both formats: `recoveredNodes` becomes
directly exportable in the alternative, `blockedInBoth` remains blocked, and
`lostReadyNodes` was directly exportable in the original but not the
alternative. An empty list means no selected format has blocked nodes or only
one format was evaluated. These are compatibility estimates, not claims that
the resulting client configurations are semantically equivalent.

## Phase 27 ready-only export selection

`filterExportReadyNodes(nodes, format)` applies the same concrete diagnostic
used by the preview and returns only nodes whose status is `lossless` and
whose known required credentials are present. This helper is intended for
explicit opt-in export paths, not as a change to default exports. It validates
the format and each node using the same bounded field/identifier rules and
accepts at most 5,000 inventory rows. The result contains the original node
objects for eligible entries and mutually exclusive exclusion counts: an
`unsupported` diagnostic is counted first, then missing credentials, then
`partial` loss. The three counts plus returned node count equal the input
length. It does not alter inventory or make client-runtime compatibility
claims.

## Phase 28 lossless format assignment

`planExportFormatAssignments(nodes, formats)` plans a bounded assignment of
each node to the first caller-ordered format whose diagnostic is `lossless`
and has no missing known credentials. Nodes with no qualifying format appear
in `unassignedNodeIds`; they are never silently assigned to a lossy format.
The result groups node IDs by the requested formats and preserves input node
order within each group. It accepts at most 500 nodes and one to five unique
supported formats, validates node IDs and detail fields using the preview's
existing rules, and rejects duplicate node IDs. It returns no node values or
credentials and does not perform an export or mutate inventory. The caller's
format order is meaningful: put the preferred output first, followed by
acceptable fallbacks.

The administrator-only compatibility endpoint exposes this as
`GET /api/export/compatibility?assignment=1&formatOrder=singbox,clash,links`.
`formatOrder` is a comma-separated, unique list of supported formats with at
most five entries; when omitted, the endpoint's default format order is used.
The plan covers the same bounded active selection and returns IDs only. It
applies the template for the preferred first format to that selection before
planning; per-format templates remain evaluated separately in the regular
preview. It is advisory and does not guarantee byte-for-byte output.

| `coverageBand` | Evaluated sample |
| --- | --- |
| `no_samples` | Empty |
| `all_lossless` | Every node rated lossless |
| `all_exportable_with_loss` | At least one partial result and no unsupported nodes |
| `mostly_exportable` | Some unsupported nodes, fewer than `lossless + partial` |
| `evenly_split` | Unsupported and `lossless + partial` counts equal and positive |
| `mostly_unsupported` | More than half but fewer than all nodes unsupported |
| `all_unsupported` | Every node unsupported |

Check `truncated` before comparing formats. Omitted nodes could change the
overall distribution. `missingCredentialNodes` remains a separate advisory.
The band does not verify credentials or change export behavior.

### Finding nodes that need attention

`GET /api/export/compatibility?issues=1` returns `issuesOnly: true` and only
the node/format diagnostics rated `partial` or `unsupported` or missing a
required credential. A `lossless` diagnostic can therefore qualify. Support
notices alone do not qualify. A node with issues in several formats appears
once with just the affected diagnostics. If none qualify, `nodes` is empty.

`byFormat[].issueNodes` counts each affected node once per format, including
when several problems apply. All views use the same `summary`, `byFormat`
and `limits`. The per-format limit applies before filtering issues, so an
empty list on a truncated sample leaves later nodes unchecked. Use `issues=1`
once, optionally with `format` and `limit`. Combining it with `summary=1`
returns 400.

Phase 19 adds `nodes[].diagnostics[].issues`, which lists actionable issue codes
with `fields`, the safe field names associated with that issue. It never
includes field values. Missing-credential issues identify the required keys
that are absent or blank; empty-field issues list the omitted keys. Protocol
support notices such as `PIN_SHA256_SUPPORTED` remain in `codes` but are not
issues and do not qualify a node for issue filtering. Protocol-level failures
without a safe field-level cause have an empty `fields` list. The existing
`preservedFields`, `droppedFields`, and `codes` keep their prior shapes and
meaning.

Each `byFormat` row adds `issueCounts`, unique node-format occurrences for
each actionable code, sorted by code. The denominator is `issueNodes`, not
`evaluatedNodes`; support notices are excluded. Thus counts may exceed
`issueNodes` because a node can have multiple problems, while an empty issue
sample always returns an empty list. Existing `codeCounts` still covers all
diagnostic codes and uses `evaluatedNodes` as its sample.

## Phase 20 actionable readiness

Each per-format summary now partitions the evaluated sample into:

- `readyNodes`: lossless diagnostics with all known required credentials present.
- `degradedNodes`: partial diagnostics with all known required credentials present.
- `blockedNodes`: unsupported diagnostics or any diagnostic missing a known required credential.

The three counts sum to `evaluatedNodes`, including in summary and issues-only
views. Unknown protocols have no known credential schema and are blocked when
their format status is unsupported. These counts summarize the current
filtered, bounded sample only; they do not inspect credential validity or
guarantee client acceptance. They do not alter exporter output.

## Phase 21 readiness issue breakdown

Each format summary adds `blockedIssueCounts` and `degradedIssueCounts`.
They partition actionable `issueCounts` by the mutually exclusive readiness
class of the affected node-format diagnostic: blocked means unsupported or
missing a required credential; degraded means partial with known credentials
present. Each row is a fixed diagnostic code and its node-format occurrence
count, sorted by code. One diagnostic may contribute multiple codes, so sums
may exceed `blockedNodes` or `degradedNodes`. Their combined code counts equal
`issueCounts`; support notices remain excluded. These counts expose no field
values and do not alter status or export behavior.

## Phase 22 single and multiple issues on blocked nodes

For each format's evaluated sample, `singleBlockedIssueCounts` groups blocked
nodes with exactly one actionable issue code by that code, in code-point
order. `multipleBlockedIssueNodes` counts blocked nodes with two or more
distinct issue codes once each. Adding this count to the sum of the single
issue counts gives `blockedNodes`. An empty sample returns `[]` and `0`.

Support notices do not count as issues. One issue code can identify several
fields. For example, missing both a TUIC UUID and password produces one
`AUTHENTICATION_FIELD_EMPTY` code. Check the affected fields and rerun the
preview after edits, since resolving one issue may reveal another.

## Phase 23 dropped-field profile

Each format adds `droppedFieldCategories`, a list of `{ category, count }`
pairs sorted by category. `count` measures nodes that drop at least one
top-level field in that category. Categories can overlap. For example, losing
both host and port counts once under `endpoint`. Unsupported diagnostics count
all provided fields as dropped. Samples with no drops return `[]`.

The fixed categories cover `authentication` (credentials and cipher),
`endpoint` (host and port), `protocol` (type), `tls` (TLS options), `transport`
(network, UDP and transport options), and `other` (all remaining fields,
including custom keys). The summary omits field names, values and node IDs.
This preview does not change compatibility status or exporter behavior.

## Phase 24 blocked node triage

`byFormat[].blockedCauses` counts each blocked node once. The following four
counts sum to `blockedNodes`. An empty sample has four zero counts.

- `credentialsOnly` counts missing required credentials with `lossless` status.
- `credentialsWithLoss` counts missing required credentials with `partial`
  status. Review the omitted fields as well as the credential warning.
- `unsupportedOnly` counts `unsupported` nodes with no known missing credentials.
  This includes unknown protocols with no known credential schema.
- `both` counts `unsupported` nodes that also lack required credentials.

An `unsupported` result can indicate invalid host or port data as well as a
format limitation. Check the issue codes before switching formats and rerun
the preview after corrections. The preview checks presence only.

`byFormat[].multipleMissingCredentialNodes` counts the subset of
`missingCredentialNodes` missing at least two required fields. A TUIC node
missing both UUID and password contributes one to this count even though it
has a single credential issue code. All views use the same bounded sample
and the new counts expose no field names or values.

## Phase 25 cross-format readiness comparison

`formatReadinessComparisons` compares every requested format pair over the
intersection of their evaluated node IDs, in stable code-point format
order. `from` and `to` name the compared formats. A node is ready only when
its diagnostic is `lossless` and it has no missing known credential fields.
`bothReady` counts common nodes ready in both formats; `fromOnlyReady` and
`toOnlyReady` count common nodes ready only in the named format;
`neitherReady` counts common nodes ready in neither. These four counts sum
to the shared node count. `fromOnlyEvaluated` and `toOnlyEvaluated` count
evaluations without a counterpart in the other format, so all six counts
sum to the union of the evaluated node IDs for that pair. One requested
format produces an empty list; an empty sample returns zero counts for each
pair.

The comparison is available in full, summary-only, and issues-only responses,
uses the already bounded diagnostics, and does not expose node metadata or
change export behavior. It helps estimate the node-level impact of changing
formats, but is not a client acceptance or semantic-equivalence guarantee.

## Phase 4 endpoint validation

All structured and link exports now share one endpoint-port guard. Only integer ports from 1 through 65535 (including decimal strings from persisted legacy data) are emitted. Empty hosts, fractional values, zero, and out-of-range or malformed ports are skipped rather than serialized into YAML, sing-box JSON, or share links. This is a conservative output-only check: it does not rewrite stored node details or change parser acceptance, and the compatibility preview continues to report the affected node as unexportable.

## Phase 5 endpoint diagnostics

The compatibility preview uses the same port validator as the exporter and returns fixed `HOST_INVALID` or `PORT_INVALID` codes for those failures. It includes no host or port value in the diagnostic. A decimal string remains compatible with persisted legacy data; invalid endpoints are `unsupported` for every selected format, matching the actual export skip.
