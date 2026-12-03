# ADR 0119 — One navigation map for the agent window, with stable routes

**Status** Accepted

**Date** 2026-12-03

## Decision

The agent window grew to seven pages with tabs, routes and settings
sections two and three levels down, and no way to search them. One
Qt-free module, `sc2tools_agent/window_navigation.py`, now describes
every destination: the pages, the tabs and Companion routes inside them,
and the Settings sections. The sidebar, the Agent menu, the breadcrumb,
the Dashboard shortcuts and the Ctrl+K search all read that map.

Page keys do not change. `recent` is labelled Replays and `log` is listed
under Help, but both remain pages with their own key, so saved window
state, keyboard shortcuts, health-card actions and help links keep
working. A page that the sidebar nests is named in `PAGE_PARENTS`.

Companion keeps its four destinations and its own console. The sidebar
links to them; it does not replace them. Settings sections are found by
search only, because the Settings page already shows its own index.

Sidebar preferences (icon rail, pinned groups, last tab per page) are
saved in the state file as `window_navigation` and normalized on load.

## Consequences

A new page, tab or section becomes searchable by adding it to the map; a
tab added to the Replays page is picked up from the tab widget itself.
Renaming a page is a one-line change, and the help articles must follow.
Older agents show the previous labels until they update.
