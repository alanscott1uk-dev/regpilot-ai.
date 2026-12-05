# Independently signed audit checkpoints

The offline signed-audit-checkpoint module adds Ed25519 signatures to existing
tenant-scoped canonical SHA-256 audit digests. Verification requires a separately
trusted public key, the expected environment and tenant, and the exact exported
record prefix. Extending a checkpoint requires validating the previous receipt
against the retained history. Key rotation requires an independently trusted
previous public key.

The signature establishes authenticity only relative to the trusted signing key.
It is not an independent timestamp, an immutable database, or evidence that all
events were originally captured. The caller must retain the expected latest receipt
outside the application/database trust boundary, prevent unsigned chain resets,
and verify the complete retained receipt sequence from its approved genesis.
A valid older receipt is not proof of current completeness. The signing time is
signer-asserted, not a trusted timestamp authority.

Operational rollout (not yet enabled):
- Provision an isolated signer and approved key custody (never commit keys).
- Export authorised tenant snapshots in stable createdAt/id order.
- Keep the latest externally retained receipt and approved key history in an
  independently access-controlled, immutable retention store.
- Validate each append against the previous prefix before signing. Late-arriving
  or backdated records require an explicit incident review; never silently reset.
- Verify historical exports and compare retained receipts after backup restoration.
- Current implementation handles up to 50,000 supplied events; larger histories
  need paginated/incremental verification before customer-scale release.

Regression tests generate ephemeral keys and synthetic events only. No live
customer records or production keys have been accessed.
