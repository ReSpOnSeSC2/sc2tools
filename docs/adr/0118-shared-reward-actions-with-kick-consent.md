# ADR 0118 — Share reward actions across Twitch and Kick

**Status** Accepted

**Date** 2026-11-30

## Decision

Twitch and Kick use the same reward-action worker. Kick owns its settings,
reward identifiers, grant and delivery receipts. Signed Kick redemption
events enter the shared queue through a provider-specific adapter. A
server switch and a separate Kick rewards connection both gate the feature.

## Consequences

An action can be configured independently on both services. The provider
that delivered a redemption owns its acceptance or refund. A repeat event
does not repeat the action, and a grant from one provider cannot dispatch
the other provider's receipt.
