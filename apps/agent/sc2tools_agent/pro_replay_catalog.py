"""Organizer-published tournament replay packs approved for local viewing."""
from dataclasses import dataclass


@dataclass(frozen=True)
class ReplayPack:
    id: str
    name: str
    event: str
    organizer_url: str
    download_url: str
    terms: str


CATALOG = (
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
