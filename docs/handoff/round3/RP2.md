# Pro replays

**Recent games → Pro replays** lists organizer-published tournament packs. Each pack shows its source and use note. Downloading opens a local tournament library organized by event, with a filter for player, race, or map. **Open in StarCraft** uses the same client version check and Windows opener as RP1.

The initial catalog contains two Blizzard releases. Both organizer articles explicitly invite viewers to download and study or watch the replay files, and both direct links return ZIP content. The agent retrieves the original directly after the viewer selects **Download pack**. [WCS Leipzig 2018 organizer page](https://news.blizzard.com/en-gb/article/21510313/replay-pack-2018-wcs-leipzig) · [WCS Austin 2017 organizer page](https://news.blizzard.com/en-us/article/20719815/wcs-austin-2017-replays-available)

ZIP downloads are capped at 80 MiB. Unpacking accepts 750 entries, at most 160 MiB combined expanded replay data, and 5 MiB per replay. The agent rejects traversal, absolute paths, links, encrypted or unsupported replay entries, and uses generated filenames rather than archive paths. Metadata and files are staged together before the local tournament library becomes visible.

## Verification

Tests constructed their own ZIPs using a checked-in replay fixture. They checked player, race and map extraction, capped reads, path traversal, links, ignored non-replay files, cache reuse and an injected opener. The Qt picker was checked at 360, 425, 768 and 1024 px, using synthetic player names.

The WCS Leipzig download also passed an end-to-end smoke check. The agent cataloged 420 games and reached the injected launcher for a replay from build 60321.

## Live check

Open a downloaded match on a PC with the correct StarCraft II build to verify the Windows file association.
