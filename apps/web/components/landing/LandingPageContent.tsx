import type { ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";
import {
  ArrowRight,
  BarChart3,
  CheckCircle2,
  Cloud,
  Download,
  Fingerprint,
  Gamepad2,
  MonitorSmartphone,
  Shield,
  Swords,
  Tv,
  Users,
  Wand2,
} from "lucide-react";
import {
  HeroCarousel,
  type HeroCarouselSlide,
} from "@/components/landing/HeroCarousel";
import { HeroAuthCtas } from "@/components/landing/HeroAuthCtas";
import { BarcodeShowcase } from "@/components/landing/BarcodeShowcase";
import { InstallPrompt } from "@/components/pwa/InstallPrompt";
import { RealGameShowcase } from "@/components/landing/RealGameShowcase";
import { HumdingersShowcase } from "@/components/landing/HumdingersShowcase";
import { WhatsNewShowcase } from "@/components/landing/WhatsNewShowcase";
import { GuidesStrip } from "@/components/landing/GuidesStrip";
import { StreamManagerShowcase } from "@/components/landing/StreamManagerShowcase";
import { ReplayDemo } from "@/components/landing/ReplayDemo";
import {
  PracticePreview,
  ReplayTheaterPreview,
  StreamStudioPreview,
  VirtualSetStrip,
} from "@/components/landing/ProductShowcases";
import { getInstantImportMode } from "@/lib/instant/flag";
import { PRODUCT_FACTS } from "@/lib/productFacts";
import { CompanionShowcase } from "@/components/landing/CompanionShowcase";
import { LiveFromTheLadder } from "@/components/landing/LiveFromTheLadder";
import { LinkButton } from "@/components/ui/Button";

const TOOL_LINK = "flex min-h-11 items-center justify-between gap-2 border-t border-line px-3 text-caption transition-colors hover:bg-bg-subtle/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent first:border-t-0";
// A long landing label may grow past one line on a phone.
const WRAPPING_CTA = "h-auto min-h-12 py-2 text-center";
const HOME_TOOL_LINKS = [
  { href: "/arcade", label: "SC2 Daily" },
  { href: "/match", label: "Match Rooms" },
  { href: "/balance", label: "Ladder Balance" },
  { href: "/wrapped", label: "Wrapped" },
  { href: "/career", label: "Replay Career" },
  { href: "/changelog", label: "Release notes" },
] as const;

export function LandingPageContent({ supportDetails }: { supportDetails?: ReactNode } = {}) {
  return (
    <>
      <LandingHero />
      <BarcodeShowcase />
      <RealGameShowcase />
      <OutcomeRail />
      <LiveFromTheLadder />
      <ImprovementChapter />
      <CompanionShowcase />
      <PracticeChapter />
      <ReplaySection />
      <StreamChapter />
      <IncludedChapter />
      <WhatsNewShowcase />
      <HumdingersShowcase />
      <LandingHowItWorks />
      <MobileInstallSection />
      <SupportTeaser>{supportDetails}</SupportTeaser>
      <LandingFinalCta />
    </>
  );
}

/* =============================================================== */
/* CURRENT LANDING — one product story across Analyze / Practice /  */
/* Stream, with real and clearly-labelled illustrative examples.     */
/* =============================================================== */

function LandingHero() {
  return (
    <section className="relative isolate pt-10 md:pt-16">
      <div aria-hidden className="pointer-events-none absolute -top-24 left-1/2 -z-10 h-80 w-[48rem] max-w-full -translate-x-1/2 rounded-full bg-aurora opacity-10 blur-3xl" />
      <div className="grid grid-cols-1 items-start gap-x-10 gap-y-10 lg:grid-cols-12">
        <div className="min-w-0 lg:col-span-5 lg:pr-2">
          {/* The kicker line is part of the H1 so the page's main heading
              carries the terms people search for ("sc2 replay analyzer",
              "starcraft 2 overlay"); visually it stays a kicker above the
              tagline. */}
          <h1>
            <span className="hud-label inline-block rounded-full border border-accent-cyan/30 bg-accent-cyan/10 px-3 py-1">StarCraft II replay analyzer &amp; stream overlays</span>
            <span className="mt-5 block font-display text-[2.75rem] font-extrabold leading-[1.05] tracking-[-0.04em] text-text md:text-display-xl">
              Built for ladder players,{" "}
              <span className="aurora-text">by ladder players.</span>
            </span>
          </h1>
          <p className="mt-6 max-w-prose text-body-lg text-text-muted">
            Play normally. SC2 Tools reads every replay, reconstructs the
            match, learns the opponents you face, coaches the builds you
            practice, and powers a complete stream production suite.
          </p>
          <HeroCtas />
          <LandingToolLinks />
          <LandingTrustStrip />
          <Link
            href="#barcode-matching"
            className="mt-5 flex min-h-11 w-fit items-center gap-2 rounded-lg text-caption font-semibold text-accent-cyan underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <Fingerprint className="h-5 w-5 shrink-0" aria-hidden />
            New · See how barcode matching works
            <ArrowRight className="h-4 w-4 shrink-0" aria-hidden />
          </Link>
          <Link
            href="#stream-sessions"
            className="inline-flex min-h-11 items-center gap-2 rounded-full text-caption font-semibold text-text-muted underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-bg"
          >
            Explore shared stream titles and two YouTube formats
            <ArrowRight className="h-4 w-4 shrink-0" aria-hidden />
          </Link>
        </div>
        <div className="min-w-0 lg:col-span-7">
          <LandingCarousel />
        </div>
      </div>
    </section>
  );
}

function LandingToolLinks() {
  const browserPublic = getInstantImportMode() === "all";
  const links = HOME_TOOL_LINKS.filter(({ href }) => browserPublic || (href !== "/wrapped" && href !== "/career"));

  return (
    <nav aria-label="More SC2 Tools" className="mt-5 grid grid-cols-2 overflow-hidden rounded-xl border border-line bg-bg-surface/60">
      <Link href="/tools" prefetch={false} className={`${TOOL_LINK} col-span-2 font-semibold text-accent`}>
        Explore all tools <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
      </Link>
      {links.map(({ href, label }) => (
        <Link
          key={href}
          href={href}
          prefetch={false}
          className={`${TOOL_LINK} text-text-muted hover:text-text`}
        >
          {label}
          <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
        </Link>
      ))}
    </nav>
  );
}

function HeroCtas() {
  const browserPublic = getInstantImportMode() === "all";
  const download = (
    <LinkButton
      href="/download"
      variant={browserPublic ? "secondary" : "primary"}
      size="lg"
      className={WRAPPING_CTA}
      iconLeft={<Download className="h-5 w-5" aria-hidden />}
      iconRight={<ArrowRight className="h-5 w-5" aria-hidden />}
    >
      Download the free agent
    </LinkButton>
  );
  return (
    <HeroAuthCtas>
      {browserPublic ? (
        <>
          <LinkButton
            href="/try"
            size="lg"
            iconLeft={<MonitorSmartphone className="h-5 w-5" aria-hidden />}
            className={`${WRAPPING_CTA} max-w-full text-balance`}
          >
            No download — analyze your replays in your browser
          </LinkButton>
          {download}
        </>
      ) : (
        <>
          {download}
          <LinkButton href="#replay-demo" variant="secondary" size="lg" className={WRAPPING_CTA}>
            Try a replay
          </LinkButton>
        </>
      )}
    </HeroAuthCtas>
  );
}

function LandingCarousel() {
  const slides: ReadonlyArray<HeroCarouselSlide> = [
    {
      id: "hero",
      label: "Your opponent's build, before they build it",
      content: <HeroBannerSlide />,
    },
    ...HERO_PEEK_SLIDES.map((peek) => ({
      id: peek.id,
      label: peek.eyebrow,
      content: <HeroPeekSlide {...peek} />,
    })),
  ];

  return <HeroCarousel slides={slides} ariaLabel="SC2 Tools product highlights" />;
}

function HeroBannerSlide() {
  return (
    <HeroPeekSlide
      id="opponent-dna"
      eyebrow="Opponent DNA"
      title="Every opponent's openings and timings before the game"
      body="Scouting built from your replay history."
      imageSrc="/landing/opponent-dna.png"
      imageAlt="Opponent DNA showing opening strategies and unit timings"
      imageWidth={3839}
      imageHeight={1918}
      imageCropTop={-25}
    />
  );
}

interface HeroPeek {
  id: string;
  eyebrow: string;
  title: string;
  body: string;
  imageSrc: string;
  imageAlt: string;
  imageWidth: number;
  imageHeight: number;
  /** Vertical offset within the frame for wide dashboard captures with empty gutters. */
  imageCropTop?: number;
}

const HERO_PEEK_SLIDES: ReadonlyArray<HeroPeek> = [
  {
    id: "builds",
    eyebrow: "Your build library",
    title: "Build orders you can practice",
    body: "Keep your custom builds together and practice your next opening.",
    imageSrc: "/landing/builds.png",
    imageAlt: "Custom build library with matchup filters and saved build orders",
    imageWidth: 3825,
    imageHeight: 2024,
    imageCropTop: -33,
  },
  {
    id: "peek-overlay-live",
    eyebrow: "Live in OBS",
    title: "Broadcast-ready overlays — copy and paste",
    body: `${PRODUCT_FACTS.overlayWidgets} widgets behind one URL. Add it as a Browser Source and your stream is ready.`,
    imageSrc: "/landing/overlay-live.png",
    imageAlt:
      "StarCraft II gameplay with the SC2 Tools live OBS overlay showing opponent identity, session record, and rematch status",
    imageWidth: 2000,
    imageHeight: 1124,
  },
  {
    id: "peek-overlay-rematch",
    eyebrow: "Know the rematch",
    title: "Familiar-opponent intel, on stream",
    body: "See your record against this player, the openings they favor, and what happened the last time you met.",
    imageSrc: "/landing/overlay-rematch.png",
    imageAlt:
      "SC2 Tools rematch overlay showing opponent MMR, familiar-opponent status, and recent games",
    imageWidth: 2000,
    imageHeight: 1114,
  },
  {
    id: "peek-build-editor",
    eyebrow: "Build your playbook",
    title: "Save any replay as a custom build",
    body: "Promote the moments that define the opening and your replay history reclassifies safely in the background.",
    imageSrc: "/landing/build-editor.png",
    imageAlt:
      "SC2 Tools custom build editor with a replay timeline and one-click rule controls",
    imageWidth: 1848,
    imageHeight: 952,
  },
];

function HeroPeekSlide({
  eyebrow,
  title,
  body,
  imageSrc,
  imageAlt,
  imageWidth,
  imageHeight,
  imageCropTop,
}: HeroPeek) {
  const cropImage = imageCropTop !== undefined;
  const imageSizes = cropImage
    ? "(min-width: 1280px) 1110px, (min-width: 1024px) 99vw, 170vw"
    : "(min-width: 1280px) 650px, (min-width: 1024px) 58vw, 100vw";

  return (
    <figure>
      <div className={cropImage ? "relative aspect-[3/2] overflow-hidden" : undefined}>
        <Image
          src={imageSrc}
          alt={imageAlt}
          width={imageWidth}
          height={imageHeight}
          sizes={imageSizes}
          className={cropImage ? "absolute left-1/2 block h-auto w-[170%] max-w-none -translate-x-1/2" : "block h-auto w-full"}
          style={cropImage ? { top: `${imageCropTop}%` } : undefined}
        />
      </div>
      <figcaption className="space-y-2 border-t border-border px-5 py-4 sm:px-6">
        <p className="hud-label">{eyebrow}</p>
        <h2 className="font-display text-h4 font-bold leading-tight tracking-tight text-text">
          {title}
        </h2>
        <p className="text-body text-text-muted">{body}</p>
      </figcaption>
    </figure>
  );
}

const LANDING_TRUST = [
  { icon: Shield, label: "Free to start" },
  { icon: Wand2, label: "No manual tagging" },
  { icon: Cloud, label: "Private cloud sync" },
  { icon: Tv, label: "Built for OBS" },
] as const;

function LandingTrustStrip() {
  return (
    <ul className="mt-6 flex flex-wrap items-center gap-2 text-text-muted">
      {LANDING_TRUST.map(({ icon: Icon, label }) => (
        <li key={label} className="flex items-center gap-1.5 rounded-full border border-line bg-bg-surface/60 px-3 py-1.5 text-caption">
          <Icon className="h-4 w-4 text-accent-cyan" aria-hidden />
          <span>{label}</span>
        </li>
      ))}
    </ul>
  );
}

const OUTCOMES = [
  {
    href: "#analyze",
    num: "01",
    kicker: "Analyze",
    title: "See the match you actually played.",
    body: "3D replay theater, opponent dossiers, Skill Fingerprints, trends, maps, macro and loss analysis.",
    icon: BarChart3,
  },
  {
    href: "#practice",
    num: "02",
    kicker: "Practice",
    title: "Turn plans into repeatable timings.",
    body: "Ghost Build coaching, custom build rules, community builds, Build Roulette and replay-powered Arcade modes.",
    icon: Swords,
  },
  {
    href: "#stream",
    num: "03",
    kicker: "Stream",
    title: "Run the whole show from one dock.",
    body: `${PRODUCT_FACTS.overlayWidgets} OBS widgets, four-platform chat, official alerts, scenes, B-roll, goals, polls and clips.`,
    icon: Tv,
  },
] as const;

function OutcomeRail() {
  return (
    <nav aria-label="Explore SC2 Tools features" className="mt-16 md:mt-24">
      <div className="grid gap-4 md:grid-cols-3">
        {OUTCOMES.map(({ href, num, kicker, title, body, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            className="group lift surface-sheen rounded-2xl border border-line bg-bg-surface/70 p-5 shadow-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:p-6"
          >
            <div className="flex items-center justify-between gap-3">
              <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-accent-cyan/10 text-accent-cyan ring-1 ring-accent-cyan/30">
                <Icon className="h-5 w-5" aria-hidden />
              </span>
              <span className="rounded-full border border-line px-2.5 py-0.5 font-mono text-caption text-text-dim">{num}</span>
            </div>
            <p className="hud-label mt-5">{kicker}</p>
            <p className="mt-2 font-display text-h4 font-bold tracking-tight text-text">{title}</p>
            <p className="mt-2 text-caption text-text-muted">{body}</p>
            <span className="mt-4 inline-flex items-center gap-1.5 text-caption font-semibold text-accent-cyan">
              Explore {kicker.toLowerCase()} <ArrowRight className="h-3.5 w-3.5 motion-safe:transition-transform group-hover:translate-x-0.5" aria-hidden />
            </span>
          </Link>
        ))}
      </div>
    </nav>
  );
}

function ImprovementChapter() {
  return (
    <section id="analyze" className="scroll-mt-24 pt-20 md:pt-28">
      <EditorialHead
        folio="A"
        kicker="Analyze"
        title="Watch the whole match unfold—not just the final score."
        standfirst="Replay Theater reconstructs the game on the real map with 3D units, fog, exact spell casts, terrain-following paths, production rails, music and fullscreen controls—then keeps the original replay ready in your private vault."
      />
      <div className="mt-10">
        <ReplayTheaterPreview />
      </div>
      <div className="mt-6 grid gap-4 sm:grid-cols-3">
        <ChapterNote title="One opponent, every identity" body="Name changes, alternate characters and revealed barcodes stay in one dossier with a complete head-to-head history." />
        <ChapterNote title="Review from anywhere" body="Original .SC2Replay files archive privately, with downloads and timestamped Twitch or YouTube VOD jumps." />
        <ChapterNote title="Filters that answer real questions" body="Game length, map, matchup, build and MMR bands follow every relevant chart instead of resetting between views." />
      </div>
    </section>
  );
}

function ChapterNote({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded-2xl border border-line bg-bg-surface/60 p-5">
      <p className="font-display text-h4 font-bold tracking-tight text-text">{title}</p>
      <p className="mt-2 text-caption text-text-muted">{body}</p>
    </div>
  );
}

function PracticeChapter() {
  return (
    <section id="practice" className="scroll-mt-24 pt-20 md:pt-28">
      <EditorialHead
        folio="B"
        kicker="Practice"
        title="Build-order practice that stays with you in game."
        standfirst="Save any replay as a reusable build, define the moments that make it yours, and let your history reclassify in the background. Ghost Build keeps the next timing visible—or reads it aloud—while you play."
      />
      <div className="mt-10">
        <PracticePreview />
      </div>
      <ArcadeStrip />
      <GuidesStrip />
    </section>
  );
}

const ARCADE_ICONS = [
  { src: "/arcade/icons/buildle.png", label: "Buildle" },
  { src: "/arcade/icons/macro-memory.png", label: "Macro Memory" },
  { src: "/arcade/icons/bingo-ladder.png", label: "Ladder Bingo" },
  { src: "/arcade/icons/stock-market.png", label: "Build Stock Market" },
  { src: "/arcade/icons/rivalry-ranker.png", label: "Rivalry Ranker" },
] as const;

function ArcadeStrip() {
  return (
    <div className="surface-sheen mt-8 grid gap-6 rounded-2xl border border-line bg-bg-surface/70 p-5 shadow-card sm:p-6 lg:grid-cols-[1fr_auto] lg:items-center">
      <div>
        <p className="hud-label">Arcade · {PRODUCT_FACTS.arcadeModes} modes</p>
        <h3 className="mt-2 font-display text-h3 font-bold tracking-tight text-text">Your replay history, turned into daily challenges.</h3>
        <p className="mt-2 max-w-2xl text-caption text-text-muted">Quizzes, streak hunts, weekly bingo, build portfolios, score cards and season recaps—made from games you actually played.</p>
      </div>
      <ul className="flex flex-wrap gap-2" aria-label="Example Arcade modes">
        {ARCADE_ICONS.map((item) => (
          <li key={item.label} title={item.label} className="flex h-12 w-12 items-center justify-center rounded-xl border border-accent-cyan/30 bg-accent-cyan/10">
            <Image src={item.src} alt="" width={32} height={32} className="h-8 w-8" unoptimized />
            <span className="sr-only">{item.label}</span>
          </li>
        ))}
        <li className="flex h-12 min-w-12 items-center justify-center rounded-xl border border-line bg-bg-elevated px-3 text-caption font-bold text-text-muted">+{PRODUCT_FACTS.arcadeModes - ARCADE_ICONS.length}</li>
      </ul>
    </div>
  );
}

function StreamChapter() {
  return (
    <section id="stream" className="scroll-mt-24 pt-20 md:pt-28">
      <EditorialHead
        folio="C"
        kicker="Stream Studio"
        title="From queue screen to highlight reel, without leaving OBS."
        standfirst="Merge Twitch, Kick, YouTube and TikTok chat; connect official creator accounts for follows, subs, gifts, rewards, cheers and raids; then run scenes, polls, alerts, viewer counts and clip markers from the Stream Dock."
      />
      <div className="mt-10">
        <StreamStudioPreview />
      </div>
      <StreamManagerShowcase className="mt-10" />
      <div className="mt-8">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="hud-label">Built-in virtual sets</p>
            <h3 className="mt-2 font-display text-h3 font-bold tracking-tight text-text">{numberWord(PRODUCT_FACTS.virtualSets)} broadcast backdrops, ready at 1080p and 4K.</h3>
          </div>
          <p className="max-w-md text-caption text-text-muted">One-click OBS layouts, automatic scene switching, and synchronized landscape or portrait B-roll keep every canvas in step.</p>
        </div>
        <VirtualSetStrip />
      </div>
      <p className="mt-8">
        <Link
          href="/stream-studio"
          className="inline-flex min-h-[44px] items-center gap-2 rounded-full font-semibold text-accent underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-bg"
        >
          See every StarCraft II overlay in Stream Studio
          <ArrowRight className="h-4 w-4" aria-hidden />
        </Link>
      </p>
    </section>
  );
}

const INCLUDED_GROUPS = [
  {
    title: "Analyze",
    stat: `${PRODUCT_FACTS.knownBuilds}+ detected openings`,
    icon: BarChart3,
    items: [
      "3D map replay with spells, paths, fog and fullscreen",
      "Opponent identity grouping and head-to-head dossiers",
      `Matchup-specific Skill Fingerprint across ${PRODUCT_FACTS.fingerprintArchetypes} archetypes`,
      "MMR, playtime, map, macro, composition and loss analysis",
      "Global game-length and ladder filters",
      "Private replay archive, downloads and VOD seek links",
    ],
  },
  {
    title: "Practice",
    stat: `${PRODUCT_FACTS.arcadeModes} replay-powered Arcade modes`,
    icon: Gamepad2,
    items: [
      "Ghost Build visual and voice coach",
      "Custom rules with durable background reclassification",
      "Build Roulette plus one- or two-unit Gateway rolls",
      "Named or anonymous Community publishing",
      "Daily challenges, replay quizzes and season recaps",
      "Touch-friendly army, cost and upgrade inspection",
    ],
  },
  {
    title: "Stream",
    stat: `${PRODUCT_FACTS.overlayWidgets} copy-and-paste OBS widgets`,
    icon: Tv,
    items: [
      "Unified Twitch, Kick, YouTube and TikTok chat",
      "Official follows, subs, gifts, rewards, cheers and raids",
      "Stream Dock with live viewers, polls, scenes and clip flags",
      "Automatic scene switching and one-click OBS layouts",
      `${PRODUCT_FACTS.virtualSets} virtual sets with synchronized B-roll`,
      "TTS, chat bot, goals, ticker, countdown and VOD timestamps",
    ],
  },
] as const;

function IncludedChapter() {
  return (
    <section className="pt-20 md:pt-28">
      <EditorialHead
        folio="D"
        kicker="Everything included"
        title="One replay pipeline. A whole ladder toolkit."
        standfirst="The headline features are only the start. Everything below ships in the same free product and stays fed by the same automatic replay sync."
      />
      <div className="mt-10 grid gap-4 lg:grid-cols-4">
        {INCLUDED_GROUPS.map(({ title, stat, icon: Icon, items }, index) => (
          <article
            key={title}
            className={`surface-sheen relative rounded-2xl bg-bg-surface/70 p-5 shadow-card sm:p-6 ${index === 0 ? "aurora-ring lg:col-span-2 lg:row-span-2" : "border border-line lg:col-span-2"}`}
          >
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="hud-label">{title}</p>
                <p className="mt-2 font-display text-h4 font-bold tracking-tight text-text">{stat}</p>
              </div>
              <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent-cyan/10 text-accent-cyan ring-1 ring-accent-cyan/30">
                <Icon className="h-5 w-5" aria-hidden />
              </span>
            </div>
            <ul className={`mt-5 grid gap-3 ${index === 0 ? "" : "sm:grid-cols-2"}`}>
              {items.map((item) => (
                <li key={item} className="flex gap-2.5 text-caption text-text-muted">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </article>
        ))}
      </div>
    </section>
  );
}

function LandingHowItWorks() {
  return (
    <section className="mt-20 md:mt-28">
      <EditorialHead
        folio="E"
        kicker="Getting started"
        title="Install once. Then just play."
      />
      <div className="relative mt-10 grid gap-x-10 gap-y-8 md:grid-cols-3">
        <div aria-hidden className="absolute left-[8%] right-[8%] top-5 hidden h-px bg-gradient-to-r from-transparent via-border-strong to-transparent md:block" />
        {[
          { num: "01", title: "Install the agent", body: "Sign in and install the small Windows agent. Setup takes about a minute." },
          { num: "02", title: "Play normally", body: "Every finished replay is read, classified and synced automatically in the background." },
          { num: "03", title: "Review, practice, stream", body: "Your dashboard, coaching views and OBS sources update between games." },
        ].map((step) => (
          <div key={step.num} className="relative">
            <span className="relative inline-flex h-10 w-10 items-center justify-center rounded-full bg-bg ring-1 ring-accent-cyan/30 shadow-glow">
              <span className="absolute inset-0 rounded-full bg-accent-cyan/10" />
              <span className="relative font-display text-caption font-bold text-accent-cyan">{step.num}</span>
            </span>
            <h3 className="mt-4 font-display text-h3 font-bold tracking-tight text-text">{step.title}</h3>
            <p className="mt-2 text-body text-text-muted">{step.body}</p>
            {step.num === "01" && getInstantImportMode() === "all" ? <p className="mt-2 text-caption text-text-muted">On a Mac or Chromebook? <Link href="/try" className="font-semibold text-accent-cyan underline underline-offset-2">Analyze replays in your browser</Link></p> : null}
          </div>
        ))}
      </div>
    </section>
  );
}

function SupportTeaser({ children }: { children?: ReactNode }) {
  return (
    <section className="mt-20">
      <div className="aurora-ring surface-sheen relative overflow-hidden rounded-2xl bg-bg-surface/80 p-6 shadow-card sm:p-8">
        <div aria-hidden className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full bg-aurora opacity-10 blur-3xl" />
        <div className="relative flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="max-w-2xl">
            <p className="hud-label">Free and community-supported</p>
            <h2 className="mt-2 font-display text-h3 font-bold tracking-tight text-text">No paywall between you and your replays.</h2>
            <p className="mt-2 text-caption text-text-muted">SC2 Tools publishes its real infrastructure costs and keeps support optional.</p>
          </div>
          <LinkButton href="/donate" variant="secondary" size="md" className="h-auto min-h-11 py-2 text-center">See costs or chip in</LinkButton>
        </div>
        <div className="relative">{children}</div>
      </div>
    </section>
  );
}

function LandingFinalCta() {
  return (
    <section className="mt-20 md:mt-24">
      <div className="aurora-ring surface-sheen relative overflow-hidden rounded-2xl bg-bg-surface/80 px-6 py-12 shadow-pop md:px-12 md:py-16">
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(60%_80%_at_85%_0%,rgb(var(--aurora-2)/0.18),transparent_70%),radial-gradient(50%_70%_at_0%_100%,rgb(var(--aurora-1)/0.12),transparent_70%)]" />
        <div className="relative">
          <p className="hud-label">Ready for the next game?</p>
          <h2 className="mt-4 max-w-3xl font-display text-[2.5rem] font-extrabold leading-[1.05] tracking-[-0.04em] text-text md:text-display-lg">
            Your replay already has the answers.{" "}
            <span className="aurora-text">Put them to work.</span>
          </h2>
          <p className="mt-5 max-w-2xl text-body-lg text-text-muted">Free to start, no card needed. Sync privately across devices and add OBS whenever you are ready.</p>
          <HeroAuthCtas>
            <LinkButton href="/download" size="lg" className={WRAPPING_CTA} iconLeft={<Download className="h-5 w-5" aria-hidden />} iconRight={<ArrowRight className="h-5 w-5" aria-hidden />}>Download the agent</LinkButton>
            <LinkButton href="/community" variant="secondary" size="lg" className={WRAPPING_CTA} iconLeft={<Users className="h-5 w-5" aria-hidden />}>Browse community builds</LinkButton>
          </HeroAuthCtas>
        </div>
      </div>
    </section>
  );
}

function ReplaySection() {
  return (
    <section id="replay-demo" className="scroll-mt-24 mt-20 md:mt-28">
      <ReplayDemo />
    </section>
  );
}

function MobileInstallSection() {
  return (
    <section className="relative mt-24 md:hidden">
      <InstallPrompt />
    </section>
  );
}

interface EditorialHeadProps {
  folio: string;
  kicker: string;
  title: ReactNode;
  standfirst?: string;
}

function EditorialHead({ folio, kicker, title, standfirst }: EditorialHeadProps) {
  return (
    <div className="max-w-3xl">
      <div className="flex items-center gap-3">
        <span aria-hidden className="select-none rounded-full border border-line bg-bg-surface/60 px-2.5 py-0.5 font-mono text-caption text-text-dim">
          {folio}
        </span>
        <p className="hud-label">{kicker}</p>
      </div>
      <hr className="ed-rule my-5" />
      <h2 className="font-display text-h2 font-bold leading-tight tracking-tight text-text md:text-[2.5rem]">
        {title}
      </h2>
      {standfirst ? (
        <p className="mt-3 max-w-2xl text-body-lg text-text-muted">
          {standfirst}
        </p>
      ) : null}
    </div>
  );
}

function numberWord(value: number): string { return ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"][value] ?? String(value); }
