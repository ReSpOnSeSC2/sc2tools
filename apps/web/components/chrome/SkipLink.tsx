/**
 * Takes "Skip to content" to the main content as the browser would, but leaves the address alone. Some pages keep
 * their data where the browser would write "#main-content", such as the id and key of a match room.
 *
 * The root layout runs this in <head>. An onClick would be too late: this is the first link on the page, and a viewer
 * can press it before React has loaded. Without JavaScript, or for a new tab, it is an ordinary anchor.
 *
 * The id is written out because a ${} would leave a copy of this text in the JavaScript of every page.
 */
export const SKIP_LINK_SCRIPT = `document.addEventListener('click',function(e){var main=document.getElementById('main-content');if(!main||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey||!e.target.closest?.('a[href="#main-content"]'))return;e.preventDefault();main.scrollIntoView();main.focus({preventScroll:true});});`;

export function SkipLink() {
  return (
    <a
      href="#main-content"
      className="sr-only z-[100] rounded-md bg-bg-surface px-4 py-3 font-semibold text-text shadow-hard focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:outline-none focus:ring-2 focus:ring-accent"
    >
      Skip to content
    </a>
  );
}
