# Import robustness

Imports accept Clash YAML, supported sharing links and one UTF-8 Base64 envelope. Nested Base64 is intentionally unsupported: the parser never recursively decodes arbitrary input. URL-safe alphabets and whitespace in a single envelope retain their existing compatibility.

HTML document markers and structural HTML tags at the start of a line reject the entire document, including any sharing links embedded on separate lines. This prevents a provider login page, challenge or error page from partially populating the node library. Plaintext containing invalid control characters is also rejected. Base64 text with invalid UTF-8 bytes is rejected rather than silently importing changed credentials; correctly encoded replacement characters remain valid text. These checks produce fixed validation messages without echoing feed content.

Existing limits remain: 200,000 lines, 256 KiB characters per semantic line, 5,000 nodes and an 8 MiB-character Base64 envelope line. Decoded text is checked again against semantic line limits. Ordinary mixed feeds still report invalid lines and expose valid nodes to preview; source-bound imports retain the existing complete-parse requirement.

`tests/parser-malformed-fuzz.test.ts` exercises HTML pages containing valid links, control characters, malformed UTF-8, nested encodings and excessive semantic lines. A fixed seed generates 320 malformed plain/Base64 subscriptions and checks bounded error output and absence of fabricated nodes. These fixtures complement the existing valid protocol round-trip tests and parser size limits.
