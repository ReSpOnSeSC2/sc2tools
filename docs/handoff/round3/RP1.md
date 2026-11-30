# Open in StarCraft

Downloadable originals in game histories, replay archives, shared analysis, and guide examples have an **Open in StarCraft** action. It asks which PC to use. **Open now** requires the selected PC to be online and running a compatible agent. **Send to my PC** queues a copy for the selected PC even when it is offline. **Download replay** remains available.

An explicit open goes to one authenticated socket for the selected device. Watch later is durable for seven days and holds up to 20 requests per device. The agent checks it at connect time and once a minute while online. A retryable fetch waits 15 minutes while other queued originals remain eligible. Each operation saves at most one copy, including after a lost completion receipt.

The agent uses the existing same-owner archive route or the public replay ticket route. It checks the public ticket against the requested replay, caps the download at 5 MiB, and parses its StarCraft II replay metadata before saving. It checks the replay's exact base build against the installed client. Files go into Watch later outside watched roots, and the agent excludes those managed copies if an ancestor folder is later added to sync.

## Verification

The focused Python tests covered an actual replay fixture, a bad file, a mismatched public ticket, a stale owner, and an absent client build. The API tests covered authorized socket dispatch, a durable queue without a broadcast, credential-bound completion, and rejected public references or device identities. Existing download and guide tests passed. The Open in StarCraft dialog was rendered with fixture devices at 360, 768, 960 and 1280 px in light and dark themes, with no horizontal overflow.

## Live check

Use **Open now** on one of your archived games and one public replay from a PC with the matching client. Send a second replay to the same PC while the agent is offline, then restart the agent and inspect Watch later. Tests used an injected launcher.
