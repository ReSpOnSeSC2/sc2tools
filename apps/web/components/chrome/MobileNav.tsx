"use client";

import { useEffect, useRef, type ReactNode } from "react";
import Link from "next/link";
import { AuthContextLink } from "@/components/auth/AuthContextLink";
import { SignedIn, SignedOut } from "@clerk/nextjs";
import { LinkButton } from "@/components/ui/Button";
import { buttonClassName } from "@/components/ui/buttonStyles";
import { Sheet } from "@/components/ui/Sheet";
import { ThemeChoice } from "@/components/ui/ThemeChoice";
import { LogoMark } from "./LogoMark";
import { Wordmark } from "./Wordmark";
import { NavAuthGate } from "./NavAuthGate";
import { ToolShortcutList } from "./ToolShortcutMenu";
import { TOOLS_PATH } from "@/lib/tools/navigation";

/**
 * MobileNav — shared right Sheet for the <lg viewport.
 *
 * Behaviors:
 *   - Esc closes
 *   - Scrim click closes
 *   - Focus trap inside the drawer; focus returns to the trigger on close
 *   - Body scroll locked while open
 *   - Closes when the desktop header becomes available
 *   - ThemeChoice in the footer keeps parity with desktop chrome
 */

export type MobileNavLink = {
  href: string;
  label: string;
  /**
   * "in"    — visible when signed in.
   * "out"   — visible only to signed-out visitors.
   * "any"   — visible to everyone.
   * "admin" — visible when signed in AND the caller is on the admin list
   *           (the parent decides this from the /v1/me payload and only
   *           passes admin links through when the user qualifies).
   */
  auth: "in" | "out" | "any" | "admin";
  /** The desktop header shows it from xl up; the drawer always lists it. */
  wideOnly?: boolean;
};

export interface MobileNavProps {
  open: boolean;
  onClose: () => void;
  pathname: string;
  links: readonly MobileNavLink[];
}

function isActive(href: string, pathname: string): boolean {
  if (href === pathname) return true;
  return pathname.startsWith(href + "/");
}

export function MobileNav({ open, onClose, pathname, links }: MobileNavProps) {
  const closeRef = useRef(onClose); closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    // lg is the marketing header's desktop breakpoint. Closing state here
    // releases the shared focus scope/body lock; CSS hiding alone would not.
    const media = window.matchMedia?.("(min-width:1024px)");
    const closeOnDesktop = () => { if (media?.matches) closeRef.current(); };
    closeOnDesktop(); media?.addEventListener("change", closeOnDesktop);
    return () => media?.removeEventListener("change", closeOnDesktop);
  }, [open]);

  return (
    <Sheet open={open} onClose={onClose} side="right" size="sm" title="Site navigation"
      footer={<div className="w-full pb-[env(safe-area-inset-bottom,0px)]"><ThemeChoice /></div>}>
      <div id="mobile-nav-drawer" className="space-y-4">
          <Link
            href="/"
            onClick={onClose}
            aria-label="SC2 Tools — home"
            className="flex items-center gap-2 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-bg-surface"
          >
            <LogoMark size={28} />
            <Wordmark />
          </Link>
        <nav
          aria-label="Primary"
        >
          <ul className="space-y-1">
            {links.map((link) => (
              <NavAuthGate key={`${link.auth}:${link.href}`} auth={link.auth}>
                <DrawerLink
                  href={link.href}
                  label={link.label}
                  active={isActive(link.href, pathname)}
                  onSelect={onClose}
                >
                  {link.href === TOOLS_PATH ? (
                    <div className="ml-4 border-l border-line pl-2">
                      <ToolShortcutList pathname={pathname} onSelect={onClose} />
                    </div>
                  ) : null}
                </DrawerLink>
              </NavAuthGate>
            ))}
          </ul>
          <SignedIn>
            <div className="mt-4 px-1">
              <LinkButton href="/app" onClick={onClose} size="lg" fullWidth>
                Open app
              </LinkButton>
            </div>
          </SignedIn>
          <SignedOut>
            <div className="mt-4 space-y-2 px-1">
              <AuthContextLink
                kind="sign-in"
                onClick={onClose}
                className={buttonClassName({ variant: "secondary", size: "lg", fullWidth: true })}
              >
                Sign in
              </AuthContextLink>
              <AuthContextLink
                kind="sign-up"
                onClick={onClose}
                className={buttonClassName({ variant: "primary", size: "lg", fullWidth: true })}
              >
                Get started
              </AuthContextLink>
            </div>
          </SignedOut>
        </nav>
      </div>
    </Sheet>
  );
}

interface DrawerLinkProps {
  href: string;
  label: string;
  active: boolean;
  onSelect: () => void;
  children?: ReactNode;
}

function DrawerLink({ href, label, active, onSelect, children }: DrawerLinkProps) {
  return (
    <li>
      <Link
        href={href}
        aria-current={active ? "page" : undefined}
        onClick={onSelect}
        className={[
          "flex h-12 items-center rounded-full px-4 text-body font-medium",
          "motion-safe:transition-colors motion-safe:duration-150",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-bg-surface",
          active
            ? "bg-bg-subtle text-text"
            : "text-text-muted hover:bg-bg-subtle/70 hover:text-text",
        ].join(" ")}
      >
        {label}
      </Link>
      {children}
    </li>
  );
}
