# LP2 What’s new, part two

The landing page leads with the Fight Calculator and Unit Tier Lists, followed by desktop replay tools and stream clips. Each new card has one availability label and a distinct help destination. Desktop badges name the version that first includes the feature. The original Randomizer, existing stream tools, and Live directory still have their own groups.

The new cards use real fixture renders. Web screens have light and dark pictures, and the Windows pages use their native desktop skin. The WebP files reserve their dimensions and lazy-load through the server-rendered showcase.

The showcase, landing page, and Help registry passed 54 focused tests. Production browser checks passed at 360, 768, and 1280 px in both themes. Each run checked the 14 visible images, lazy loading, 44 px links, overflow, and placement above Humdingers. [Responsive contact sheet](../screenshots/round3-LP2-contact-sheet.jpg)

Owner checks

- Leave **Coming soon** on Twitch clips and the Clip Wall until the `TWITCH_CLIPS_ENABLED` gate and the Twitch clip connection are operational. Public listing also requires a streamer’s opt-in.
- Leave **Coming soon** on Kick rewards until `KICK_REWARDS_ENABLED` is on and Kick reward authorization and delivery work on a live channel.
- Keep `/live` marked **Coming soon** until its provider credentials are ready. Keep the YouTube chapters note until `YOUTUBE_CHAPTERS_ENABLED` is on.
- Confirm the replay tools against the Windows 0.26.2 release. Publish the release through the agent release process.
