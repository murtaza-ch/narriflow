import Link from "next/link";
import { Finale } from "./finale/finale";
import { FooterDots } from "./footer-dots";
import { FooterLinks } from "./footer-links";
import { FooterWordmark } from "./footer-wordmark";
import { LinkField } from "./link-field";
import { LEGAL_LINKS } from "./routes";
import "./footer.css";

/**
 * The end of the page, after melius.com's (measured in
 * `.scratch/landing-v6/research/melius-footer-spec.md`): a giant grey
 * Narriflow lockup rising from behind a raised card (a pointer lights it with
 * a moving colour field), the card itself (start with a link, link columns,
 * copyright and legal links), and the hidden ending (`finale/`), which appears
 * once when the visitor keeps scrolling past the bottom.
 */
export function Footer({ freeCredits }: { freeCredits: number }) {
  return (
    <footer className="lp-foot">
      <FooterDots className="lp-foot__wrap">
        <FooterWordmark />
        <div className="lp-foot__card">
          <div className="lp-foot__top">
            <div className="lp-foot__start">
              <h2 className="lp-foot__heading">Start with a link</h2>
              <p className="lp-foot__desc">
                Paste a YouTube link and get clips back. Free: {freeCredits} minutes of video a month.
              </p>
              <LinkField size="compact" placeholder="Paste a YouTube link" className="lp-foot__field" />
            </div>
            <FooterLinks />
          </div>
          <div className="lp-foot__bottom">
            <p>© {new Date().getFullYear()} Narriflow</p>
            <ul className="lp-foot__legal">
              {LEGAL_LINKS.map((item) => (
                <li key={item.href}>
                  <Link href={item.href} className="lp-foot__link">
                    {item.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </FooterDots>
      <Finale />
    </footer>
  );
}
