"""Tournament replay pack sources for local viewing."""
from dataclasses import dataclass


@dataclass(frozen=True)
class ReplayPack:
    id: str
    name: str
    event: str
    organizer_url: str
    download_url: str | None
    terms: str


CATALOG = (
    ReplayPack(
        "homestory-cup-29",
        "HomeStory Cup XXIX (July 2026)",
        "HomeStory Cup XXIX",
        "https://drive.google.com/drive/folders/1AV7QLHuVAK5TIueWD_wPnf-LlzqNNgpm",
        None,
        "TaKeTV’s public replays. In Google Drive, select the tournament folders and download them together as one ZIP.",
    ),
    ReplayPack(
        "homestory-cup-28",
        "HomeStory Cup XXVIII (Jan–Feb 2026)",
        "HomeStory Cup XXVIII",
        "https://drive.google.com/drive/folders/1FjGpYfSrMAwFnAQStWFYF6QQUyQyPwtX",
        None,
        "TaKeTV’s public replays. In Google Drive, select the tournament folders and download them together as one ZIP.",
    ),
    ReplayPack(
        "rsl-london-finals-2026",
        "RSL London Finals (Nov 2026, members)",
        "RSL London Offline Finals 2026",
        "https://www.patreon.com/ReviveSC2/posts/london-offline-177023989",
        None,
        "A Patreon membership with RSL is required to download the replay pack.",
    ),
    ReplayPack(
        "issl-premier-playoffs-2026",
        "ISSL Premier Playoffs (Nov 2026, members)",
        "ISSL Premier Playoffs 2026",
        "https://www.patreon.com/CranKyDucklings/posts/replay-pack-issl-175894630",
        None,
        "A Patreon membership with CranKy Ducklings is required to download the replay pack.",
    ),
    ReplayPack(
        "stellar-fest-2-online-qualifier",
        "Stellar Fest 2 Qualifier (Oct 2026, Discord)",
        "Stellar Fest 2 Online Qualifier",
        "https://replayman.com/packs/stellar-fest-2-online-qualifier",
        None,
        "The publisher requires a REPLAYMAN account linked to Discord and membership in UrsaTV’s Discord server.",
    ),
    ReplayPack(
        "wcs-leipzig-2018",
        "WCS Leipzig 2018",
        "2018 WCS Leipzig",
        "https://news.blizzard.com/en-gb/article/21510313/replay-pack-2018-wcs-leipzig",
        "https://bnetcmsus-a.akamaihd.net/cms/content_folder_media/i0/I0SUSYYIUE8Y1517362143803.zip",
        "Blizzard published this pack for public download and personal replay study.",
    ),
    ReplayPack(
        "wcs-austin-2017",
        "WCS Austin 2017",
        "2017 WCS Austin",
        "https://news.blizzard.com/en-us/article/20719815/wcs-austin-2017-replays-available",
        "https://bnetcmsus-a.akamaihd.net/cms/kb_media/eg/EGN44QD7A4PY1494021225497.zip",
        "Blizzard published this pack for public download and in-client viewing.",
    ),
)
