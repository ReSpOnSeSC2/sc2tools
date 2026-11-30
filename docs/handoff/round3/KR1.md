# KR1 Kick channel-point actions

Kick uses the existing reward editor and action worker. Keep `KICK_REWARDS_ENABLED` off until the live checks are ready. Each streamer grants Kick reward read and write permission separately, chooses an overlay, and enables their mappings. Twitch mappings, credentials and activity stay separate. The agent’s current build-draw settings still decide whether a reroll can run.

The existing Kick signature verification protects the redemption webhook. Only recent version 1 redemption events for the connected broadcaster enter the worker. Receipts deduplicate delivery, and Kick confirms ownership and status before a fulfillment or refund. Dashboard rewards can run actions with manual settlement. Automatic settlement is available for rewards created in these settings with their request queue left on.

Provider requests and webhooks were tested with fixtures. The relevant provider references are [Kick channel rewards](https://github.com/KickEngineering/KickDevDocs/blob/main/apis/channel-rewards.md), [Kick redemption webhooks](https://github.com/KickEngineering/KickDevDocs/blob/main/events/event-types.md#channel-reward-redemption-updated), and [the Kick OpenAPI specification](https://api.kick.com/swagger/doc.yaml).

## Owner checks

- Enable the server gate for testing and connect Kick reward actions. Create a queued reward in the site, enable it in Kick, and verify that the mapping and activity appear under Kick.
- Redeem each action on a live Kick channel. Verify that speech honors Kick audio settings, and that the reroll waits for an eligible matchup with build draws enabled.
- Try an unavailable action with refunds selected. Verify the refund on Kick, then check that an existing dashboard reward still runs its action with manual settlement.
