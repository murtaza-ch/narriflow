import { planLimits } from "@narriflow/validators";
import { Footer } from "../_components/closing";
import { landingSerif } from "../_components/fonts";
import { Nav } from "../_components/nav";
import "../_components/landing.css";
import "./_components/blog.css";

/**
 * The blog wears the homepage's header, footer, fonts and paper. It stays light
 * whatever the app's colour mode: `chakra-theme light` pins the reused docs
 * components to their light tokens.
 */
export default function BlogLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={`lx lx-blog chakra-theme light ${landingSerif.variable}`}>
      <Nav current="/blog" />
      {children}
      <Footer freeCredits={planLimits("free").monthlyCredits} />
    </div>
  );
}
