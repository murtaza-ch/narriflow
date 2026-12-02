import { Newsreader } from "next/font/google";

/**
 * The landing page's display serif (hero headline, footer heading). `Shell` puts `landingSerif.variable` on the page
 * root, so any landing CSS can use `var(--lp-serif)`. Melius sets a commercial serif at weight 400; Newsreader is the
 * nearest open one, and its optical-size axis gives large headlines the display cut. Body and UI text stay in Geist.
 */
export const landingSerif = Newsreader({
  subsets: ["latin"],
  variable: "--lp-serif",
  axes: ["opsz"],
  style: ["normal"],
  display: "swap",
});
