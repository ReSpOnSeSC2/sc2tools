/**
 * What the landing page's "What's new" section shows. Each card says what a
 * visitor can do once the chain behind it is merged, and where it only works
 * in the Windows desktop app it names the release that carries it.
 *
 * Availability is the honest label, not decoration:
 *   live    - works on the site as soon as it is deployed
 *   desktop - needs the named Windows desktop app release or later
 *   soon    - built, but behind a switch the owner has not turned on
 * Pictures are renders of the real interface with sample data and no names.
 * A picture with a `dark` file has a light and a dark render and follows the
 * site theme; one without is the desktop app, which is dark in both themes.
 */
export type NewFeatureAvailability = "live" | "desktop" | "soon";

export const AVAILABILITY_LABELS: Record<NewFeatureAvailability, string> = {
  live: "Live now",
  desktop: "Desktop app 0.26.0",
  soon: "Coming soon",
};

/**
 * feature - two columns: text beside a portrait picture from the medium breakpoint
 * tile    - one of a row of three, picture above the text
 * wide    - a landscape picture beside the text from the large breakpoint
 */
export type NewFeatureCardSize = "feature" | "tile" | "wide";

export interface NewFeatureImage {
  /** Light-theme file, or the only file when `dark` is absent. */
  src: string;
  dark?: string;
  /** Pixel size of the files, so the frame is reserved before they load. */
  width: number;
  height: number;
  alt: string;
  /** The picture is cut off at the bottom: fade it into the card instead of ending at a hard edge. */
  fade?: boolean;
}

export interface NewFeatureCard {
  id: string;
  size: NewFeatureCardSize;
  availability: NewFeatureAvailability;
  desktopVersion?: string;
  title: string;
  text: string;
  /** A second availability a card also has, such as a part still switched off. */
  note?: string;
  image: NewFeatureImage;
  link: { href: string; label: string };
  openLink?: { href: string; label: string };
}

export interface NewFeatureGroup {
  id: string;
  title: string;
  /** Columns the group's cards share from the large breakpoint up. */
  columns: 1 | 2 | 3;
  cards: readonly NewFeatureCard[];
}

function roundThreeImage(id: string, alt: string, desktop = false): NewFeatureImage {
  const file = `/landing/whats-new-${id}`;
  return {
    src: `${file}${desktop ? "" : "-light"}.webp`,
    dark: desktop ? undefined : `${file}-dark.webp`,
    width: 960,
    height: 600,
    alt,
  };
}

export const NEW_FEATURE_GROUPS: readonly NewFeatureGroup[] = [
  {
    id: "analysis",
    title: "Learn from fights",
    columns: 2,
    cards: [
      {
        id: "fight-calculator",
        size: "tile",
        availability: "live",
        title: "Compare two armies.",
        text: "Pick the units and upgrades on both sides and see which army is more likely to lose less of its starting value. The estimate comes from recorded fights and shows where the data is thin.",
        image: roundThreeImage("fight-calculator", "Fight Calculator with Terran and Zerg army controls, army values and a replay-based outcome estimate"),
        openLink: { href: "/fight-calculator", label: "Open Fight Calculator" },
        link: { href: "/help/fight-calculator#compare-armies", label: "About the Fight Calculator" },
      },
      {
        id: "unit-tier-lists",
        size: "tile",
        availability: "live",
        title: "Make a tier list for your matchup.",
        text: "Rank units for any matchup, then share a link or export an image. Use the recorded-fights list as a starting point and check how often each unit appeared.",
        image: roundThreeImage("unit-tier-lists", "Matchup tier list showing StarCraft II unit icons and the controls to share or export the list"),
        openLink: { href: "/unit-tier-lists", label: "Open Unit Tier Lists" },
        link: { href: "/help/fight-calculator#unit-tier-lists", label: "About Unit Tier Lists" },
      },
    ],
  },
  {
    id: "replays",
    title: "Organize and watch replays",
    columns: 3,
    cards: [
      {
        id: "replay-librarian",
        size: "tile",
        availability: "desktop",
        desktopVersion: "0.26.4",
        title: "Give your replays names you can find.",
        text: "Choose a filename template and organize games into season folders. Preview every change, apply the ones shown, and undo the last run from the desktop app.",
        image: roundThreeImage("replay-librarian", "Windows Replay Librarian showing a filename template and a preview of three sample replay moves", true),
        link: { href: "/help/desktop-replay-librarian", label: "Organize your replays" },
      },
      {
        id: "open-in-starcraft",
        size: "tile",
        availability: "desktop",
        desktopVersion: "0.26.4",
        title: "Open a replay in StarCraft II.",
        text: "Send an available replay from the website to your connected Windows desktop app, then open it now or save it to watch later.",
        image: roundThreeImage("open-in-starcraft", "Replay actions showing the option to open an available StarCraft II replay on a connected computer"),
        link: { href: "/help/desktop-tournament-replays#open-a-replay", label: "Open a replay in StarCraft II" },
      },
      {
        id: "tournament-replays",
        size: "tile",
        availability: "desktop",
        desktopVersion: "0.26.4",
        title: "Keep tournament replays ready to watch.",
        text: "Browse a curated tournament catalog in the desktop app, then save or open a replay in StarCraft II.",
        image: roundThreeImage("tournament-replays", "Windows desktop replay browser with sample tournament entries and replay actions", true),
        link: { href: "/help/desktop-tournament-replays#tournament-replays", label: "Browse tournament replays" },
      },
    ],
  },
  {
    id: "stream-clips",
    title: "Capture and share stream moments",
    columns: 3,
    cards: [
      {
        id: "twitch-game-clips",
        size: "tile",
        availability: "soon",
        title: "Find your Twitch game clips in the Dock.",
        text: "Opt in to clip standout game moments on Twitch. The Stream Dock shows which clips were created so you can open the clip or copy its link.",
        image: roundThreeImage("twitch-game-clips", "Stream Dock Twitch clips panel with a sample replay moment and a copy-link button"),
        link: { href: "/help/twitch-game-clips", label: "About Twitch game clips" },
      },
      {
        id: "clip-wall",
        size: "tile",
        availability: "soon",
        title: "Watch clips streamers choose to share.",
        text: "Browse standout moments from creators who opt in to the Clip Wall. Filter by race or unit and open the original clip on Twitch.",
        image: roundThreeImage("clip-wall", "Public Clip Wall with race and unit filters above a fixture Twitch clip"),
        link: { href: "/help/twitch-game-clips#clip-wall", label: "About the Clip Wall" },
      },
      {
        id: "kick-reward-actions",
        size: "tile",
        availability: "soon",
        title: "Connect Kick channel-point rewards.",
        text: "Let viewers use Kick rewards to trigger the stream actions you choose, from a Randomizer reroll to an overlay or chat response.",
        image: roundThreeImage("kick-reward-actions", "Kick reward configuration with connection status and available reward actions"),
        link: { href: "/help/viewer-engagement#kick-reward-actions", label: "About Kick rewards" },
      },
    ],
  },
  {
    id: "randomizer",
    title: "Randomizer",
    columns: 1,
    cards: [
      {
        id: "randomizer-draws",
        size: "feature",
        availability: "live",
        title: "Draw a build, your opening units, or both.",
        text: "For every race, each matchup has two separate switches: one draws a build order, the other draws your first units. Units are picked from what that matchup's builds actually open with, and a Random player is drawn for the race they got.",
        image: {
          src: "/landing/whats-new-randomizer-light.png", dark: "/landing/whats-new-randomizer-dark.png", width: 336, height: 494, fade: true,
          alt: "Randomizer settings for a Protoss player: three matchup cards, then a Draw a build order switch and a Draw opening units switch, both on, using sample data",
        },
        link: { href: "/help/randomizer", label: "How the Randomizer works" },
      },
      {
        id: "randomizer-loading-card",
        size: "feature",
        availability: "desktop",
        title: "See the draw on your own screen.",
        text: "The loading card shows the build steps and the opening units your Randomizer drew, and keeps them in the Locked in bar. The desktop cards also repaint far less while you play.",
        image: {
          src: "/landing/whats-new-loading-card.png", width: 356, height: 409,
          alt: "Desktop loading card for a game against an opponent with a drawn two gate build, its timed steps and the opening pair of units",
        },
        link: { href: "/help/randomizer#desktop-draw", label: "The draw on your screen" },
      },
    ],
  },
  {
    id: "stream-tools",
    title: "Stream tools",
    columns: 3,
    cards: [
      {
        id: "stream-tags",
        size: "tile",
        availability: "desktop",
        title: "Tags and category, set at game start.",
        text: "Twitch and Kick channel tags (matchup, race, league) and the StarCraft II category update when a game begins. Both switches start off, and tags you set yourself are kept.",
        image: {
          src: "/landing/whats-new-tags.png", width: 640, height: 320,
          alt: "Streams page group of switches that run at each game start: refresh the title, set channel tags, set the category and add an OBS recording chapter",
        },
        link: { href: "/help/desktop-stream-titles#channel-tags", label: "Set up tags" },
      },
      {
        id: "stream-guardian",
        size: "tile",
        availability: "desktop",
        title: "Catch a muted mic before chat does.",
        text: "Four optional warnings: a microphone muted while you are live, dropped frames, a game that starts while OBS is neither streaming nor recording, and a break scene left on. Each is a quiet tray notice and a banner in the Stream Dock.",
        image: {
          src: "/landing/whats-new-guardian.png", width: 760, height: 380,
          alt: "Stream Guardian card with four warning switches: microphone muted, frames dropping, game started with OBS not live or recording, and a break scene left on",
        },
        link: { href: "/help/stream-guardian", label: "About Stream Guardian" },
      },
      {
        id: "game-chapters",
        size: "tile",
        availability: "live",
        title: "A chapter for every game.",
        text: "Show and copy a timestamped list of the day's games from the Stream Dock, ready for a Twitch or Kick description. The desktop app 0.26.0 can also add an OBS recording chapter at each game start.",
        note: "Writing the list into your YouTube archive is coming soon.",
        image: {
          src: "/landing/whats-new-chapters-light.png", dark: "/landing/whats-new-chapters-dark.png", width: 372, height: 186,
          alt: "Stream Dock buttons to show and copy game chapters above a list of three sample games with their start times and results",
        },
        link: { href: "/help/game-chapters", label: "About game chapters" },
      },
    ],
  },
  {
    id: "live",
    title: "Live",
    columns: 1,
    cards: [
      {
        id: "live-streams",
        size: "wide",
        availability: "live",
        title: "Find a StarCraft II stream to watch.",
        text: "Browse StarCraft II channels live on Twitch and Kick. Filter by platform and language, or sort by fewest viewers to find smaller streams.",
        image: {
          src: "/landing/whats-new-live-light.png", dark: "/landing/whats-new-live-dark.png", width: 784, height: 512,
          alt: "Live StarCraft II streams page: platform, language and order filters above cards of sample channels with titles and viewer counts",
        },
        openLink: { href: "/live", label: "Browse live streams" },
        link: { href: "/help/live-streams", label: "About Live streams" },
      },
    ],
  },
];
