# Machine-readable protocol compatibility

`protocolCompatibilityMatrix()` returns version 1 of the implemented backend
conversion matrix. `GET /api/protocols/matrix` exposes this object to administrators without reading
D1. It contains no node inventory, endpoint, credential or runtime probe result.
Each row identifies structured Clash import and the basic representable export
capabilities for Clash, sing-box, links and Base64. A true capability is subject
to option-level conversion guards; it does not promise every combination of
fields or any particular client version works.

Clash retains imported detail fields. sing-box JSON import is limited to
supported node outbounds; routing and selector behavior is not imported as
inventory. Unknown outbound fields or connection-protection settings with
non-null values that cannot be retained reject the affected item instead of
being silently dropped; null values are treated as absent for compatibility.
Sharing links with Shadowrocket or v2rayN does not imply native Surge/Quantumult
X output support.
XHTTP and Hysteria2 certificate pins remain link/Clash capabilities; the current
sing-box converter skips those nodes rather than dropping their protections.

`tests/protocol-matrix.test.ts` checks all twelve advertised protocol types
against actual converters, structured parsing, and link/Base64 fingerprint
round trips wherever advertised. Existing option-specific audits remain in
`export-format-audit.test.ts`, `conversion-safety.test.ts` and the generated
protocol round-trip suite. These checks do not contact clients or the network.
