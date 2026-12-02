import localFont from "next/font/local";

// Caption fonts — the SAME files the worker hands to libass for burn-in
// (packages/caption-fonts/fonts), one static face per catalog entry in
// packages/validators/src/caption-font.ts. next/font requires literal options,
// so the metric overrides below are written out; caption-fonts.test.ts checks
// them against the catalog. ascent-override / descent-override force the
// browser onto the faces' OS/2 win metrics, the line box libass uses, so a
// caption line has the same height and baseline in preview and export.
//
// `preload: false` on every face is deliberate: the variables are declared
// on <html> so the studio can resolve them, but the faces are only ever used
// in caption surfaces, and next/font preloads root-layout fonts on every route.

const captionAnton = localFont({
  src: "../../../packages/caption-fonts/fonts/Anton-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-anton",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "140.43%" },
    { prop: "descent-override", value: "32.91%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionArchivoBlack = localFont({
  src: "../../../packages/caption-fonts/fonts/ArchivoBlack-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-archivo-black",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "103.5%" },
    { prop: "descent-override", value: "31.2%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionBebasNeue = localFont({
  src: "../../../packages/caption-fonts/fonts/BebasNeue-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-bebas-neue",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "95%" },
    { prop: "descent-override", value: "35%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionBricolageGrotesque = localFont({
  src: "../../../packages/caption-fonts/fonts/BricolageGrotesque-ExtraBold.ttf",
  weight: "800",
  style: "normal",
  variable: "--font-caption-bricolage-grotesque",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "116%" },
    { prop: "descent-override", value: "40%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionCaprasimo = localFont({
  src: "../../../packages/caption-fonts/fonts/Caprasimo-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-caprasimo",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "91.8%" },
    { prop: "descent-override", value: "22.9%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionChakraPetch = localFont({
  src: "../../../packages/caption-fonts/fonts/ChakraPetch-Bold.ttf",
  weight: "700",
  style: "normal",
  variable: "--font-caption-chakra-petch",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "124.8%" },
    { prop: "descent-override", value: "56.6%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionCourierPrime = localFont({
  src: "../../../packages/caption-fonts/fonts/CourierPrime-Bold.ttf",
  weight: "700",
  style: "normal",
  variable: "--font-caption-courier-prime",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "92.77%" },
    { prop: "descent-override", value: "39.06%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionDelaGothicOne = localFont({
  src: "../../../packages/caption-fonts/fonts/DelaGothicOne-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-dela-gothic-one",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "116%" },
    { prop: "descent-override", value: "28.8%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionDmSerifDisplay = localFont({
  src: "../../../packages/caption-fonts/fonts/DMSerifDisplay-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-dm-serif-display",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "103.6%" },
    { prop: "descent-override", value: "33.5%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionInstrumentSerif = localFont({
  src: "../../../packages/caption-fonts/fonts/InstrumentSerif-Italic.ttf",
  weight: "400",
  style: "italic",
  variable: "--font-caption-instrument-serif",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "99%" },
    { prop: "descent-override", value: "31%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionInter = localFont({
  src: "../../../packages/caption-fonts/fonts/Inter-ExtraBold.ttf",
  weight: "800",
  style: "normal",
  variable: "--font-caption-inter",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "110.79%" },
    { prop: "descent-override", value: "32.23%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionInterRegular = localFont({
  src: "../../../packages/caption-fonts/fonts/Inter-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-inter-regular",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "110.79%" },
    { prop: "descent-override", value: "32.23%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionInterSemiBold = localFont({
  src: "../../../packages/caption-fonts/fonts/Inter-SemiBold.ttf",
  weight: "600",
  style: "normal",
  variable: "--font-caption-inter-semibold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "110.79%" },
    { prop: "descent-override", value: "32.23%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionLilitaOne = localFont({
  src: "../../../packages/caption-fonts/fonts/LilitaOne-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-lilita-one",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "92.3%" },
    { prop: "descent-override", value: "22%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionLuckiestGuy = localFont({
  src: "../../../packages/caption-fonts/fonts/LuckiestGuy-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-luckiest-guy",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "97.95%" },
    { prop: "descent-override", value: "24.61%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionMontserrat = localFont({
  src: "../../../packages/caption-fonts/fonts/Montserrat-Black.ttf",
  weight: "900",
  style: "normal",
  variable: "--font-caption-montserrat",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "110.9%" },
    { prop: "descent-override", value: "45.3%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionOpenSans = localFont({
  src: "../../../packages/caption-fonts/fonts/OpenSans-Bold.ttf",
  weight: "700",
  style: "normal",
  variable: "--font-caption-open-sans",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "112.4%" },
    { prop: "descent-override", value: "31.79%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionOswald = localFont({
  src: "../../../packages/caption-fonts/fonts/Oswald-Bold.ttf",
  weight: "700",
  style: "normal",
  variable: "--font-caption-oswald",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "132.5%" },
    { prop: "descent-override", value: "37.7%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionPoppins = localFont({
  src: "../../../packages/caption-fonts/fonts/Poppins-ExtraBold.ttf",
  weight: "800",
  style: "normal",
  variable: "--font-caption-poppins",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "113.5%" },
    { prop: "descent-override", value: "62.7%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionRighteous = localFont({
  src: "../../../packages/caption-fonts/fonts/Righteous-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-righteous",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "98.49%" },
    { prop: "descent-override", value: "25.68%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionRoboto = localFont({
  src: "../../../packages/caption-fonts/fonts/Roboto-Bold.ttf",
  weight: "700",
  style: "normal",
  variable: "--font-caption-roboto",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "95.02%" },
    { prop: "descent-override", value: "25%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionTitanOne = localFont({
  src: "../../../packages/caption-fonts/fonts/TitanOne-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-titan-one",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "97%" },
    { prop: "descent-override", value: "17.5%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionUnbounded = localFont({
  src: "../../../packages/caption-fonts/fonts/Unbounded-ExtraBold.ttf",
  weight: "800",
  style: "normal",
  variable: "--font-caption-unbounded",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "126.2%" },
    { prop: "descent-override", value: "28.6%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionCaveatBrush = localFont({
  src: "../../../packages/caption-fonts/fonts/CaveatBrush-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-caveat-brush",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "96%" },
    { prop: "descent-override", value: "30%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionInterTightSemiBold = localFont({
  src: "../../../packages/caption-fonts/fonts/InterTight-SemiBold.ttf",
  weight: "600",
  style: "normal",
  variable: "--font-caption-inter-tight-semibold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "110.5%" },
    { prop: "descent-override", value: "31.93%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionInterTightBold = localFont({
  src: "../../../packages/caption-fonts/fonts/InterTight-Bold.ttf",
  weight: "700",
  style: "normal",
  variable: "--font-caption-inter-tight-bold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "110.5%" },
    { prop: "descent-override", value: "31.93%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionInterTightExtraBold = localFont({
  src: "../../../packages/caption-fonts/fonts/InterTight-ExtraBold.ttf",
  weight: "800",
  style: "normal",
  variable: "--font-caption-inter-tight-extrabold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "110.5%" },
    { prop: "descent-override", value: "31.93%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionJetBrainsMonoMedium = localFont({
  src: "../../../packages/caption-fonts/fonts/JetBrainsMono-Medium.ttf",
  weight: "500",
  style: "normal",
  variable: "--font-caption-jetbrains-mono-medium",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "102%" },
    { prop: "descent-override", value: "30%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionJetBrainsMonoBold = localFont({
  src: "../../../packages/caption-fonts/fonts/JetBrainsMono-Bold.ttf",
  weight: "700",
  style: "normal",
  variable: "--font-caption-jetbrains-mono-bold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "102%" },
    { prop: "descent-override", value: "30%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionPermanentMarker = localFont({
  src: "../../../packages/caption-fonts/fonts/PermanentMarker-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-permanent-marker",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "110.94%" },
    { prop: "descent-override", value: "31.74%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionUnboundedMedium = localFont({
  src: "../../../packages/caption-fonts/fonts/Unbounded-Medium.ttf",
  weight: "500",
  style: "normal",
  variable: "--font-caption-unbounded-medium",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "126.2%" },
    { prop: "descent-override", value: "28.6%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionUnboundedBlack = localFont({
  src: "../../../packages/caption-fonts/fonts/Unbounded-Black.ttf",
  weight: "900",
  style: "normal",
  variable: "--font-caption-unbounded-black",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "126.2%" },
    { prop: "descent-override", value: "28.6%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionInterTightRegular = localFont({
  src: "../../../packages/caption-fonts/fonts/InterTight-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-inter-tight-regular",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "110.5%" },
    { prop: "descent-override", value: "31.93%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionInterTightMedium = localFont({
  src: "../../../packages/caption-fonts/fonts/InterTight-Medium.ttf",
  weight: "500",
  style: "normal",
  variable: "--font-caption-inter-tight-medium",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "110.5%" },
    { prop: "descent-override", value: "31.93%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionInstrumentSerifRegular = localFont({
  src: "../../../packages/caption-fonts/fonts/InstrumentSerif-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-instrument-serif-regular",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "99%" },
    { prop: "descent-override", value: "31%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionArchivoExpandedExtraBold = localFont({
  src: "../../../packages/caption-fonts/fonts/Archivo-ExpandedExtraBold.ttf",
  weight: "800",
  style: "normal",
  variable: "--font-caption-archivo-expanded-extrabold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "110%" },
    { prop: "descent-override", value: "41%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionArchivoExpandedExtraBoldItalic = localFont({
  src: "../../../packages/caption-fonts/fonts/Archivo-ExpandedExtraBoldItalic.ttf",
  weight: "800",
  style: "italic",
  variable: "--font-caption-archivo-expanded-extrabold-italic",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "110%" },
    { prop: "descent-override", value: "41%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionArchivoExpandedBlack = localFont({
  src: "../../../packages/caption-fonts/fonts/Archivo-ExpandedBlack.ttf",
  weight: "900",
  style: "normal",
  variable: "--font-caption-archivo-expanded-black",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "110%" },
    { prop: "descent-override", value: "41%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionArchivoExpandedBlackItalic = localFont({
  src: "../../../packages/caption-fonts/fonts/Archivo-ExpandedBlackItalic.ttf",
  weight: "900",
  style: "italic",
  variable: "--font-caption-archivo-expanded-black-italic",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "110%" },
    { prop: "descent-override", value: "41%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionArchivoExtraBoldItalic = localFont({
  src: "../../../packages/caption-fonts/fonts/Archivo-ExtraBoldItalic.ttf",
  weight: "800",
  style: "italic",
  variable: "--font-caption-archivo-extrabold-italic",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "110%" },
    { prop: "descent-override", value: "41%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionRubikBlack = localFont({
  src: "../../../packages/caption-fonts/fonts/Rubik-Black.ttf",
  weight: "900",
  style: "normal",
  variable: "--font-caption-rubik-black",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "106.6%" },
    { prop: "descent-override", value: "46.6%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionYesteryear = localFont({
  src: "../../../packages/caption-fonts/fonts/Yesteryear-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-yesteryear",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "97.71%" },
    { prop: "descent-override", value: "49.02%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionBigShouldersDisplayBlack = localFont({
  src: "../../../packages/caption-fonts/fonts/BigShouldersDisplay-Black.ttf",
  weight: "900",
  style: "normal",
  variable: "--font-caption-big-shoulders-display-black",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "130.7%" },
    { prop: "descent-override", value: "36.5%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionShrikhand = localFont({
  src: "../../../packages/caption-fonts/fonts/Shrikhand-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-shrikhand",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "102.6%" },
    { prop: "descent-override", value: "43.2%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionBarlowCondensedBlackItalic = localFont({
  src: "../../../packages/caption-fonts/fonts/BarlowCondensed-BlackItalic.ttf",
  weight: "900",
  style: "italic",
  variable: "--font-caption-barlow-condensed-black-italic",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "107.5%" },
    { prop: "descent-override", value: "27.4%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionLexendExaLight = localFont({
  src: "../../../packages/caption-fonts/fonts/LexendExa-Light.ttf",
  weight: "300",
  style: "normal",
  variable: "--font-caption-lexend-exa-light",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "120%" },
    { prop: "descent-override", value: "39%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionChango = localFont({
  src: "../../../packages/caption-fonts/fonts/Chango-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-chango",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "99.5%" },
    { prop: "descent-override", value: "21.6%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionAlfaSlabOne = localFont({
  src: "../../../packages/caption-fonts/fonts/AlfaSlabOne-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-alfa-slab-one",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "123.8%" },
    { prop: "descent-override", value: "32.7%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionAbrilFatface = localFont({
  src: "../../../packages/caption-fonts/fonts/AbrilFatface-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-abril-fatface",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "105.8%" },
    { prop: "descent-override", value: "29.1%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionMontserratExtraBold = localFont({
  src: "../../../packages/caption-fonts/fonts/Montserrat-ExtraBold.ttf",
  weight: "800",
  style: "normal",
  variable: "--font-caption-montserrat-extrabold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "110.9%" },
    { prop: "descent-override", value: "45.3%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionRubikExtraBold = localFont({
  src: "../../../packages/caption-fonts/fonts/Rubik-ExtraBold.ttf",
  weight: "800",
  style: "normal",
  variable: "--font-caption-rubik-extrabold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "106.6%" },
    { prop: "descent-override", value: "46.6%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionDmSerifDisplayItalic = localFont({
  src: "../../../packages/caption-fonts/fonts/DMSerifDisplay-Italic.ttf",
  weight: "400",
  style: "italic",
  variable: "--font-caption-dm-serif-display-italic",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "103.6%" },
    { prop: "descent-override", value: "33.5%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionInterTightLight = localFont({
  src: "../../../packages/caption-fonts/fonts/InterTight-Light.ttf",
  weight: "300",
  style: "normal",
  variable: "--font-caption-inter-tight-light",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "110.5%" },
    { prop: "descent-override", value: "31.93%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionInterTightLightItalic = localFont({
  src: "../../../packages/caption-fonts/fonts/InterTight-LightItalic.ttf",
  weight: "300",
  style: "italic",
  variable: "--font-caption-inter-tight-light-italic",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "110.5%" },
    { prop: "descent-override", value: "31.93%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionInterTightMediumItalic = localFont({
  src: "../../../packages/caption-fonts/fonts/InterTight-MediumItalic.ttf",
  weight: "500",
  style: "italic",
  variable: "--font-caption-inter-tight-medium-italic",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "110.5%" },
    { prop: "descent-override", value: "31.93%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionInterTightExtraBoldItalic = localFont({
  src: "../../../packages/caption-fonts/fonts/InterTight-ExtraBoldItalic.ttf",
  weight: "800",
  style: "italic",
  variable: "--font-caption-inter-tight-extrabold-italic",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "110.5%" },
    { prop: "descent-override", value: "31.93%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionBarlowCondensedMedium = localFont({
  src: "../../../packages/caption-fonts/fonts/BarlowCondensed-Medium.ttf",
  weight: "500",
  style: "normal",
  variable: "--font-caption-barlow-condensed-medium",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "107.50%" },
    { prop: "descent-override", value: "27.40%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionBarlowCondensedBold = localFont({
  src: "../../../packages/caption-fonts/fonts/BarlowCondensed-Bold.ttf",
  weight: "700",
  style: "normal",
  variable: "--font-caption-barlow-condensed-bold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "107.50%" },
    { prop: "descent-override", value: "27.40%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionBarlowCondensedExtraBoldItalic = localFont({
  src: "../../../packages/caption-fonts/fonts/BarlowCondensed-ExtraBoldItalic.ttf",
  weight: "800",
  style: "italic",
  variable: "--font-caption-barlow-condensed-extrabold-italic",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "107.50%" },
    { prop: "descent-override", value: "27.40%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionPlayfairDisplayBold = localFont({
  src: "../../../packages/caption-fonts/fonts/PlayfairDisplay-Bold.ttf",
  weight: "700",
  style: "normal",
  variable: "--font-caption-playfair-display-bold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "115.90%" },
    { prop: "descent-override", value: "25.10%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionPlayfairDisplayBoldItalic = localFont({
  src: "../../../packages/caption-fonts/fonts/PlayfairDisplay-BoldItalic.ttf",
  weight: "700",
  style: "italic",
  variable: "--font-caption-playfair-display-bold-italic",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "115.90%" },
    { prop: "descent-override", value: "25.10%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionSpaceGroteskBold = localFont({
  src: "../../../packages/caption-fonts/fonts/SpaceGrotesk-Bold.ttf",
  weight: "700",
  style: "normal",
  variable: "--font-caption-space-grotesk-bold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "115.00%" },
    { prop: "descent-override", value: "29.20%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionDMSansBold = localFont({
  src: "../../../packages/caption-fonts/fonts/DMSans-Bold.ttf",
  weight: "700",
  style: "normal",
  variable: "--font-caption-dm-sans-bold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "101.20%" },
    { prop: "descent-override", value: "31.00%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionDMSansBlack = localFont({
  src: "../../../packages/caption-fonts/fonts/DMSans-Black.ttf",
  weight: "900",
  style: "normal",
  variable: "--font-caption-dm-sans-black",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "101.20%" },
    { prop: "descent-override", value: "31.00%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionManropeBold = localFont({
  src: "../../../packages/caption-fonts/fonts/Manrope-Bold.ttf",
  weight: "700",
  style: "normal",
  variable: "--font-caption-manrope-bold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "106.60%" },
    { prop: "descent-override", value: "30.00%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionManropeExtraBold = localFont({
  src: "../../../packages/caption-fonts/fonts/Manrope-ExtraBold.ttf",
  weight: "800",
  style: "normal",
  variable: "--font-caption-manrope-extrabold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "106.60%" },
    { prop: "descent-override", value: "30.00%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionSpaceMonoBold = localFont({
  src: "../../../packages/caption-fonts/fonts/SpaceMono-Bold.ttf",
  weight: "700",
  style: "normal",
  variable: "--font-caption-space-mono-bold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "112.00%" },
    { prop: "descent-override", value: "36.10%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionSilkscreenBold = localFont({
  src: "../../../packages/caption-fonts/fonts/Silkscreen-Bold.ttf",
  weight: "700",
  style: "normal",
  variable: "--font-caption-silkscreen-bold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "100.00%" },
    { prop: "descent-override", value: "25.00%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionBagelFatOne = localFont({
  src: "../../../packages/caption-fonts/fonts/BagelFatOne-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-bagel-fat-one",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "116.00%" },
    { prop: "descent-override", value: "28.80%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionLobster = localFont({
  src: "../../../packages/caption-fonts/fonts/Lobster-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-lobster",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "100%" },
    { prop: "descent-override", value: "49%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionOleoScriptBold = localFont({
  src: "../../../packages/caption-fonts/fonts/OleoScript-Bold.ttf",
  weight: "700",
  style: "normal",
  variable: "--font-caption-oleo-script-bold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "100.4%" },
    { prop: "descent-override", value: "37.9%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionRacingSansOne = localFont({
  src: "../../../packages/caption-fonts/fonts/RacingSansOne-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-racing-sans-one",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "97.6%" },
    { prop: "descent-override", value: "28.4%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionOrbitronBlack = localFont({
  src: "../../../packages/caption-fonts/fonts/Orbitron-Black.ttf",
  weight: "900",
  style: "normal",
  variable: "--font-caption-orbitron-black",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "101.1%" },
    { prop: "descent-override", value: "24.3%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionPacifico = localFont({
  src: "../../../packages/caption-fonts/fonts/Pacifico-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-pacifico",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "147.8%" },
    { prop: "descent-override", value: "45.7%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionKaushanScript = localFont({
  src: "../../../packages/caption-fonts/fonts/KaushanScript-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-kaushan-script",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "108.4%" },
    { prop: "descent-override", value: "36.7%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionChewy = localFont({
  src: "../../../packages/caption-fonts/fonts/Chewy-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-chewy",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "97.95%" },
    { prop: "descent-override", value: "30.27%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionCaveatBold = localFont({
  src: "../../../packages/caption-fonts/fonts/Caveat-Bold.ttf",
  weight: "700",
  style: "normal",
  variable: "--font-caption-caveat-bold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "97.4%" },
    { prop: "descent-override", value: "31.5%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionBangers = localFont({
  src: "../../../packages/caption-fonts/fonts/Bangers-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-bangers",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "140.1%" },
    { prop: "descent-override", value: "35.6%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionKnewave = localFont({
  src: "../../../packages/caption-fonts/fonts/Knewave-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-knewave",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "116.9%" },
    { prop: "descent-override", value: "38.5%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionGabaritoExtraBold = localFont({
  src: "../../../packages/caption-fonts/fonts/Gabarito-ExtraBold.ttf",
  weight: "800",
  style: "normal",
  variable: "--font-caption-gabarito-extrabold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "99.8%" },
    { prop: "descent-override", value: "29.5%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionSoraExtraBold = localFont({
  src: "../../../packages/caption-fonts/fonts/Sora-ExtraBold.ttf",
  weight: "800",
  style: "normal",
  variable: "--font-caption-sora-extrabold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "122%" },
    { prop: "descent-override", value: "32%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionArchivoExpandedRegular = localFont({
  src: "../../../packages/caption-fonts/fonts/Archivo-ExpandedRegular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-archivo-expanded-regular",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "110%" },
    { prop: "descent-override", value: "41%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionJersey15 = localFont({
  src: "../../../packages/caption-fonts/fonts/Jersey15-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-jersey-15",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "78.0741%" },
    { prop: "descent-override", value: "22.2222%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionRussoOne = localFont({
  src: "../../../packages/caption-fonts/fonts/RussoOne-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-russo-one",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "92.6%" },
    { prop: "descent-override", value: "27.9%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionFugazOne = localFont({
  src: "../../../packages/caption-fonts/fonts/FugazOne-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-fugaz-one",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "104.6%" },
    { prop: "descent-override", value: "42.2%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionRubikMonoOne = localFont({
  src: "../../../packages/caption-fonts/fonts/RubikMonoOne-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-rubik-mono-one",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "93.2%" },
    { prop: "descent-override", value: "30.6%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionAudiowide = localFont({
  src: "../../../packages/caption-fonts/fonts/Audiowide-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-audiowide",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "98.9746%" },
    { prop: "descent-override", value: "28.5156%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionRubikGlitch = localFont({
  src: "../../../packages/caption-fonts/fonts/RubikGlitch-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-rubik-glitch",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "104%" },
    { prop: "descent-override", value: "37.4%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionTekoBold = localFont({
  src: "../../../packages/caption-fonts/fonts/Teko-Bold.ttf",
  weight: "700",
  style: "normal",
  variable: "--font-caption-teko-bold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "95.8%" },
    { prop: "descent-override", value: "47.5%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionGoldmanBold = localFont({
  src: "../../../packages/caption-fonts/fonts/Goldman-Bold.ttf",
  weight: "700",
  style: "normal",
  variable: "--font-caption-goldman-bold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "110%" },
    { prop: "descent-override", value: "70%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionSpaceMonoRegular = localFont({
  src: "../../../packages/caption-fonts/fonts/SpaceMono-Regular.ttf",
  weight: "400",
  style: "normal",
  variable: "--font-caption-space-mono-regular",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "112%" },
    { prop: "descent-override", value: "36.1%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionNewsreaderMedium = localFont({
  src: "../../../packages/caption-fonts/fonts/Newsreader-Medium.ttf",
  weight: "500",
  style: "normal",
  variable: "--font-caption-newsreader-medium",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "116.3%" },
    { prop: "descent-override", value: "26.55%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionNewsreaderSemiBold = localFont({
  src: "../../../packages/caption-fonts/fonts/Newsreader-SemiBold.ttf",
  weight: "600",
  style: "normal",
  variable: "--font-caption-newsreader-semibold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "116.3%" },
    { prop: "descent-override", value: "26.55%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionNewsreaderSemiBoldItalic = localFont({
  src: "../../../packages/caption-fonts/fonts/Newsreader-SemiBoldItalic.ttf",
  weight: "600",
  style: "italic",
  variable: "--font-caption-newsreader-semibold-italic",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "116.3%" },
    { prop: "descent-override", value: "26.55%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionPlusJakartaSansBold = localFont({
  src: "../../../packages/caption-fonts/fonts/PlusJakartaSans-Bold.ttf",
  weight: "700",
  style: "normal",
  variable: "--font-caption-plus-jakarta-sans-bold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "129.6%" },
    { prop: "descent-override", value: "35.6%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionPlusJakartaSansExtraBold = localFont({
  src: "../../../packages/caption-fonts/fonts/PlusJakartaSans-ExtraBold.ttf",
  weight: "800",
  style: "normal",
  variable: "--font-caption-plus-jakarta-sans-extrabold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "129.6%" },
    { prop: "descent-override", value: "35.6%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionFredokaSemiBold = localFont({
  src: "../../../packages/caption-fonts/fonts/Fredoka-SemiBold.ttf",
  weight: "600",
  style: "normal",
  variable: "--font-caption-fredoka-semibold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "99.9%" },
    { prop: "descent-override", value: "25.2%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionFredokaBold = localFont({
  src: "../../../packages/caption-fonts/fonts/Fredoka-Bold.ttf",
  weight: "700",
  style: "normal",
  variable: "--font-caption-fredoka-bold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "99.9%" },
    { prop: "descent-override", value: "25.2%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionPixelifySansBold = localFont({
  src: "../../../packages/caption-fonts/fonts/PixelifySans-Bold.ttf",
  weight: "700",
  style: "normal",
  variable: "--font-caption-pixelify-sans-bold",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "92.2%" },
    { prop: "descent-override", value: "28.9%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

const captionLondrinaSolidBlack = localFont({
  src: "../../../packages/caption-fonts/fonts/LondrinaSolid-Black.ttf",
  weight: "900",
  style: "normal",
  variable: "--font-caption-londrina-solid-black",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: "ascent-override", value: "94.1%" },
    { prop: "descent-override", value: "21.5%" },
    { prop: "line-gap-override", value: "0%" },
  ],
});

/** CSS variable classes for <html>; each variable holds one caption face's family. */
export const captionFontVariables = [
  captionAnton.variable,
  captionArchivoBlack.variable,
  captionBebasNeue.variable,
  captionBricolageGrotesque.variable,
  captionCaprasimo.variable,
  captionChakraPetch.variable,
  captionCourierPrime.variable,
  captionDelaGothicOne.variable,
  captionDmSerifDisplay.variable,
  captionInstrumentSerif.variable,
  captionInter.variable,
  captionInterRegular.variable,
  captionInterSemiBold.variable,
  captionLilitaOne.variable,
  captionLuckiestGuy.variable,
  captionMontserrat.variable,
  captionOpenSans.variable,
  captionOswald.variable,
  captionPoppins.variable,
  captionRighteous.variable,
  captionRoboto.variable,
  captionTitanOne.variable,
  captionUnbounded.variable,
  captionCaveatBrush.variable,
  captionInterTightSemiBold.variable,
  captionInterTightBold.variable,
  captionInterTightExtraBold.variable,
  captionJetBrainsMonoMedium.variable,
  captionJetBrainsMonoBold.variable,
  captionPermanentMarker.variable,
  captionUnboundedMedium.variable,
  captionUnboundedBlack.variable,
  captionInterTightMedium.variable,
  captionInterTightRegular.variable,
  captionInstrumentSerifRegular.variable,
  captionArchivoExpandedExtraBold.variable,
  captionArchivoExpandedExtraBoldItalic.variable,
  captionArchivoExpandedBlack.variable,
  captionArchivoExpandedBlackItalic.variable,
  captionArchivoExtraBoldItalic.variable,
  captionRubikBlack.variable,
  captionYesteryear.variable,
  captionBigShouldersDisplayBlack.variable,
  captionShrikhand.variable,
  captionBarlowCondensedBlackItalic.variable,
  captionLexendExaLight.variable,
  captionChango.variable,
  captionAlfaSlabOne.variable,
  captionAbrilFatface.variable,
  captionMontserratExtraBold.variable,
  captionRubikExtraBold.variable,
  captionDmSerifDisplayItalic.variable,
  captionInterTightLight.variable,
  captionInterTightLightItalic.variable,
  captionInterTightMediumItalic.variable,
  captionInterTightExtraBoldItalic.variable,
  captionBarlowCondensedMedium.variable,
  captionBarlowCondensedBold.variable,
  captionBarlowCondensedExtraBoldItalic.variable,
  captionPlayfairDisplayBold.variable,
  captionPlayfairDisplayBoldItalic.variable,
  captionSpaceGroteskBold.variable,
  captionDMSansBold.variable,
  captionDMSansBlack.variable,
  captionManropeBold.variable,
  captionManropeExtraBold.variable,
  captionSpaceMonoBold.variable,
  captionSilkscreenBold.variable,
  captionBagelFatOne.variable,
  captionSpaceMonoRegular.variable,
  captionNewsreaderMedium.variable,
  captionNewsreaderSemiBold.variable,
  captionNewsreaderSemiBoldItalic.variable,
  captionPlusJakartaSansBold.variable,
  captionPlusJakartaSansExtraBold.variable,
  captionFredokaSemiBold.variable,
  captionFredokaBold.variable,
  captionPixelifySansBold.variable,
  captionLondrinaSolidBlack.variable,
  captionLobster.variable,
  captionOleoScriptBold.variable,
  captionRacingSansOne.variable,
  captionOrbitronBlack.variable,
  captionPacifico.variable,
  captionKaushanScript.variable,
  captionChewy.variable,
  captionCaveatBold.variable,
  captionBangers.variable,
  captionKnewave.variable,
  captionGabaritoExtraBold.variable,
  captionSoraExtraBold.variable,
  captionArchivoExpandedRegular.variable,
  captionJersey15.variable,
  captionRussoOne.variable,
  captionFugazOne.variable,
  captionRubikMonoOne.variable,
  captionAudiowide.variable,
  captionRubikGlitch.variable,
  captionTekoBold.variable,
  captionGoldmanBold.variable,
].join(" ");
