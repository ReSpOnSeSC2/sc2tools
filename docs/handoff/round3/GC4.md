# GC4 Public clip wall

The `/clip-wall` page shows this week’s confirmed clips from streamers who opted in for their connected Twitch account. It ranks by kills and filters by race and unit. The public query checks current consent on each read. Wide displays can load a Twitch player on request, and every card links directly to Twitch. Twitch requires at least 400 × 300 pixels for embeds, so the narrow layout uses the direct link.

The route has a sitemap entry, a first-load budget and a fixture Playwright spec for mobile, tablet and desktop. The spec covers ranking, filtering, external links, the on-demand player, the disabled state and accessibility. [Twitch video and clip embedding reference](https://dev.twitch.tv/docs/embed/video-and-clips/#non-interactive-iframes-for-clips)

## Owner checks

- Enable the Twitch clips server gate for testing and opt in for a channel with a confirmed clip. Check its link and in-page player, then turn public listing off and verify the channel disappears on refresh.
- Open the wall at phone width and verify the direct Twitch link. At desktop width, play a clip on the production domain and verify its Twitch parent validation.
