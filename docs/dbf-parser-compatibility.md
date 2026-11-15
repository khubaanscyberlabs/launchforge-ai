# DBF Parser Compatibility — Foundation Checkpoint

## Verified capabilities

- Browser-local DBF parsing without transmitting uploaded records.
- Synthetic dBASE III version 0x03 parsing.
- Synthetic version-byte 0x04 parsing using 32-byte descriptors.
- Character, Numeric, Date, Logical and Memo-stub field handling.
- Numeric values retained as strings without floating-point conversion.
- Unsupported field types reported as warnings.
- Unsupported field data excluded from interpreted values.
- Unsupported field bytes preserved in a separate Uint8Array copy.
- Deleted-record detection and empty-table parsing.
- Header, descriptor-terminator and record-width validation.
- Automated malformed-structure regression tests.

## Compatibility limitations

This checkpoint does not establish universal dBASE IV support.

The implementation currently assumes 32-byte field descriptors.

Version identifier 0x04 is ambiguous across published DBF
format references. Some dBASE variants have different layouts,
including 48-byte descriptors.

Other dBASE IV version markers are not currently accepted.

External DBT memo content is not imported.

No real-world production-origin DBF compatibility evidence
has been collected.

## Remaining acceptance work

- Verify representative dBASE III and IV file variants.
- Confirm supported version markers and header layouts.
- Complete property-based tests and round-trip fidelity testing.
- Expand malformed-file and encoding coverage.
- Validate the complete upload-to-migration workflow.
- Update requirements to reflect verified compatibility.

## Checkpoint scope

This commit establishes a tested parser foundation.

It does not certify complete DBF interoperability,
financial reconciliation or production migration readiness.
