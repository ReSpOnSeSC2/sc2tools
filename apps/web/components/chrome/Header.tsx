"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AuthContextLink } from "@/components/auth/AuthContextLink";
import { usePathname } from "next/navigation";
import { SignedIn, SignedOut, UserButton } from "@clerk/nextjs";
import { Menu, Monitor, Settings, Shield } from "lucide-react";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { LinkButton, buttonClasses } from "@/components/ui/Button";
import { ThemeDialog } from "@/components/ui/ThemeChoice";
import { useApi } from "@/lib/clientApi";
import { MobileNav } from "./MobileNav";
import { NavAnchor } from "./NavAnchor";
import { NavAuthGate } from "./NavAuthGate";
import { CoachingBookingAlert } from "./CoachingBookingAlert";
import { NotificationBell } from "@/components/notifications/NotificationBell";
import { reviewsVisible } from "@/lib/reviews";
import { guidesEnabled } from "@/lib/guides/flags";
import { getInstantImportMode } from "@/lib/instant/flag";
import { headerLinkCommands, headerNavLinks } from "./headerNav";
import { signedInCommandNavigation } from "./headerCommandNavigation";
import { LogoMark } from "./LogoMark";
import { Wordmark } from "./Wordmark";
import { useCommandChrome, useCommandSearch } from "./CommandSearchContext";
import { CommandSearchButton } from "./CommandSearchButton";
import { ToolShortcutMenu } from "./ToolShortcutMenu";
import { TOOLS_PATH } from "@/lib/tools/navigation";

/**
 * Header — sticky site chrome shared by every authed and public page.
 *
 *   - 56px tall on mobile and at least 64px from sm, with room for a second row on desktop.
 *   - data-scrolled toggles a denser background + blur once the user
 *     has moved past the very top of the page (purely cosmetic; the
 *     header is sticky regardless).
 *   - The hamburger opens MobileNav (also includes a ThemeToggle so
 *     touch users keep parity with desktop).
 *   - The avatar menu includes Settings and, when /v1/me reports
 *     admin access, Admin.
 *   - Signed-out visitors get the public pages plus Sign in / Get
 *     started; signed-in players get their own links plus an
 *     "Open app" pill to /app.
 */

type MeAdminProbe = { isAdmin?: boolean };

function isActiveLink(href: string, pathname: string): boolean {
  if (href === pathname) return true;
  return pathname.startsWith(href + "/");
}

export function Header() {
  const pathname = usePathname() ?? "/";
  const [scrolled, setScrolled] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const accountRef = useRef<HTMLSpanElement>(null);
  // useApi gates on isSignedIn internally, so this fetch is a no-op
  // for signed-out visitors — they never see the Admin link anyway.
  const { data: me } = useApi<MeAdminProbe>("/v1/me");
  const isAdmin = me?.isAdmin;
  const navLinks = useMemo(() => headerNavLinks({
    guides: guidesEnabled(),
    reviews: reviewsVisible(isAdmin),
    tryPage: getInstantImportMode() === "all",
  }), [isAdmin]);
  const commandSearch = useCommandSearch(), commandOwner = commandSearch?.ownerKey ?? null, signedIn = Boolean(commandOwner);
  // Signed in, the app's own sections (Today, Opponents, ...); for visitors,
  // the header's public links. Registered once per change, not per render:
  // each registration records Recent.
  const commandChrome = useMemo(() => ({ ownerKey: commandOwner, defaultSettingsAvailable: signedIn,
    navigation: commandOwner
      ? signedInCommandNavigation({ isAdmin: isAdmin === true, reviews: reviewsVisible(isAdmin), guides: guidesEnabled() })
      : headerLinkCommands(navLinks, { signedIn: false }) }),
  [commandOwner, signedIn, isAdmin, navLinks]);
  useCommandChrome(commandChrome);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // Close the drawer whenever the route changes — without this a tap
  // on a nav link leaves the overlay stuck open during the transition.
  useEffect(() => {
    setDrawerOpen(false);
  }, [pathname]);

  return (
    <>
      <header
        data-scrolled={scrolled || undefined}
        className={[
          "glass sticky top-0 z-40 w-full border-b border-border",
          "motion-safe:transition-shadow motion-safe:duration-150",
          "data-[scrolled]:shadow-card",
          "pt-[env(safe-area-inset-top,0px)]",
        ].join(" ")}
      >
        <div className="mx-auto flex h-14 max-w-7xl items-center gap-3 px-4 sm:h-16 sm:gap-4 sm:px-6 lg:h-auto lg:min-h-16 lg:flex-wrap lg:gap-x-2 lg:gap-y-1 lg:px-4 lg:py-2 xl:gap-x-3 xl:px-8">
          <Brand />
          <nav
            className="hidden items-center gap-0.5 lg:flex"
            aria-label="Primary"
          >
            {navLinks.map((link) => (
              <NavAuthGate key={`${link.auth}:${link.href}`} auth={link.auth}>
                {link.href === TOOLS_PATH ? <ToolShortcutMenu pathname={pathname} /> : (
                  <NavLink
                    href={link.href}
                    label={link.label}
                    active={isActiveLink(link.href, pathname)}
                    wideOnly={link.wideOnly}
                  />
                )}
              </NavAuthGate>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-2 lg:shrink-0">
            <CommandSearchButton iconOnly className="inline-flex" />
            <SignedIn>
              <CoachingBookingAlert />
              <NotificationBell />
            </SignedIn>
            <div className="hidden lg:block">
              <ThemeToggle />
            </div>
            <SignedOut>
              <div className="hidden items-center gap-2 whitespace-nowrap lg:flex">
                <AuthContextLink kind="sign-in" className={buttonClasses({ variant: "secondary", size: "sm" })}>
                  Sign in
                </AuthContextLink>
                <AuthContextLink kind="sign-up" className={buttonClasses({ variant: "primary", size: "sm" })}>
                  Get started
                </AuthContextLink>
              </div>
            </SignedOut>
            <SignedIn>
              <div className="hidden lg:block">
                <LinkButton href="/app" variant="primary" size="sm">
                  Open app
                </LinkButton>
              </div>
              <span ref={accountRef} className="inline-flex"><UserButton
                afterSignOutUrl="/"
                appearance={{
                  elements: {
                    avatarBox: "h-9 w-9",
                  },
                }}
              ><UserButton.MenuItems>
                <UserButton.Link label="Settings" labelIcon={<Settings className="h-4 w-4" aria-hidden />} href="/settings" />
                {isAdmin === true && (
                  <UserButton.Link label="Admin" labelIcon={<Shield className="h-4 w-4" aria-hidden />} href="/admin" />
                )}
                <UserButton.Action label="Appearance" labelIcon={<Monitor className="h-4 w-4" aria-hidden />} onClick={() => setAppearanceOpen(true)} />
                <UserButton.Action label="manageAccount" />
                <UserButton.Action label="signOut" />
              </UserButton.MenuItems></UserButton></span>
            </SignedIn>
            <button
              type="button"
              aria-label="Open menu"
              aria-expanded={drawerOpen}
              aria-controls="mobile-nav-drawer"
              onClick={() => setDrawerOpen(true)}
              className={[
                "inline-flex h-11 w-11 items-center justify-center rounded-full text-text",
                "motion-safe:transition-colors hover:bg-bg-subtle",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                "lg:hidden",
              ].join(" ")}
            >
              <Menu className="h-5 w-5" aria-hidden />
            </button>
          </div>
        </div>
      </header>
      <ThemeDialog open={appearanceOpen} onClose={() => { setAppearanceOpen(false); queueMicrotask(() => accountRef.current?.querySelector<HTMLButtonElement>("button")?.focus()); }} />
      <MobileNav
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        pathname={pathname}
        links={navLinks}
      />
    </>
  );
}

function Brand() {
  return (
    <Link
      href="/"
      aria-label="SC2 Tools — home"
      className="group flex items-center gap-2 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-bg"
    >
      <LogoMark
        size={28}
        className="motion-safe:transition-shadow motion-safe:duration-150 group-hover:shadow-[0_0_18px_var(--halo-cyan)] group-focus-visible:shadow-[0_0_18px_var(--halo-cyan)]"
        priority
      />
      <Wordmark className="motion-safe:transition-colors motion-safe:duration-150 group-hover:text-accent group-focus-visible:text-accent" />
    </Link>
  );
}

interface NavLinkProps {
  href: string;
  label: string;
  active: boolean;
  /** Hidden below xl, where the row has no room for it. */
  wideOnly?: boolean;
}

function NavLink({ href, label, active, wideOnly = false }: NavLinkProps) {
  return (
    <NavAnchor
      href={href}
      aria-current={active ? "page" : undefined}
      className={[
        "relative h-9 items-center whitespace-nowrap rounded-full px-1.5 text-caption font-medium xl:px-3",
        wideOnly ? "hidden xl:inline-flex" : "inline-flex",
        "motion-safe:transition-colors motion-safe:duration-150",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-bg",
        active
          ? "bg-bg-subtle text-text"
          : "text-text-muted hover:bg-bg-subtle/70 hover:text-text",
      ].join(" ")}
    >
      {label}
    </NavAnchor>
  );
}
