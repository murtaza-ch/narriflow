import type { Metadata } from "next";
import { SupportLanding } from "./support-landing";

export const metadata: Metadata = {
  title: "Support session",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/** Where the staff dashboard opens a support session: `/support#<token>`. */
export default function SupportPage() {
  return <SupportLanding />;
}
