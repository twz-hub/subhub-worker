# Parser input-boundary extraction

This change separates import-envelope safety checks from protocol parsing. `src/parser-input.ts` owns semantic line bounds, the larger Base64 envelope bound, HTML/control-character rejection and strict UTF-8 validation of decoded envelopes. `src/parser.ts` retains protocol normalization, URI/YAML parsing and connection fingerprints. Public `MAX_IMPORT_LINES` and `MAX_IMPORT_LINE_LENGTH` imports from `parser.ts` remain supported through re-exports.

## Size and complexity accounting

Measured against commit `3b34028` with `wc -l`:

| File | Before | After |
| --- | ---: | ---: |
| `src/parser.ts` | 346 | 311 |
| `src/parser-input.ts` | 0 | 46 |
| Combined production lines | 346 | 357 |

The main file shrinks by 35 lines (10.1%). Combined lines increase by 11 because explicit module boundaries and exports replace local helpers; this is a responsibility split, not a claim of less total code or better runtime performance.

A simple lexical `if` token count (`rg -o '\bif\b'`) changes from 88 in `parser.ts` to 82 there and 7 in the extracted module. The combined count increases by one because a function returning a rejection flag replaces an inline try/catch return path. This is not a cyclomatic-complexity measurement. The branching rules, validation order, error messages, limits and supported formats remain unchanged.

No dead code is removed: the extracted guards are reachable and public parser exports have consumers. Removing code without evidence of being unused would add compatibility risk rather than improve quality.

## Behavior evidence

`tests/parser-input.test.ts` checks exact line limits, legacy constant exports, rejection categories and valid versus malformed replacement-character UTF-8. Existing malformed-input fuzz, parser/export, fixed-seed protocol roundtrip, export-field audit, TLS, Hysteria pin and bandwidth tests continue to exercise the unchanged parser entry points. This refactor adds no I/O, settings, database writes or deployment changes.
