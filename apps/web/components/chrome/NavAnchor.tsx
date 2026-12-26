import Link from "next/link";
import type { ComponentProps } from "react";
import { isStaticPlayPath } from "@/lib/humdingers";

type NavAnchorProps = Omit<ComponentProps<typeof Link>, "href"> & { href: string };

/**
 * A navigation link. Humdingers (/play/) is a plain anchor, because its page
 * needs a full page load (see isStaticPlayPath); everything else is Next's Link.
 */
export function NavAnchor({ href, prefetch, onNavigate, children, ...rest }: NavAnchorProps) {
  if (isStaticPlayPath(href)) return <a href={href} {...rest}>{children}</a>;
  return <Link href={href} prefetch={prefetch} onNavigate={onNavigate} {...rest}>{children}</Link>;
}
