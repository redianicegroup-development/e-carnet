import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import {
  Bricolage_Grotesque,
  Caveat,
  Fredoka,
  JetBrains_Mono,
  Manrope,
  Mooli,
  Quicksand,
  Sora,
} from "next/font/google";
import "@ecarnet/ui/tokens.css";
import "./globals.css";
import "./site-pages.css";
import "./info-pages.css";
import "./info-pages.css";
import { ThemeBootstrap } from "../components/ThemeBootstrap";
import { PwaRegister } from "../components/PwaRegister";
import { GoogleTranslateBootstrap } from "../components/app/GoogleTranslateBootstrap";
import { AnonymousVisitorTracker } from "../components/AnonymousVisitorTracker";
import { LandingFeedbackWidget } from "../components/LandingFeedbackWidget";
import { GooeyFilters } from "../components/ui/GooeyFilters";
import { ConfirmProvider } from "../components/modal/ConfirmProvider";
import { OutcomeProvider } from "../components/modal/OutcomeProvider";
import { CookieConsentBanner } from "../components/CookieConsentBanner";
import { NetworkProvider } from "../components/network/NetworkProvider";
import { OfflineBanner } from "../components/network/OfflineBanner";
import "../components/network/network-banner.css";
import "./cookie-consent.css";
import "./screen-loader.css";
import "../components/modal/modal.css";
import "./soft-skin.css";
import "./goo.css";
import "./mobile-skin.css";
import "./admin-skin.css";
import "./pages-skin.css";

// Polices auto-hébergées par Next au build : une seule paire est utilisée à l’écran,
// sans requête Google Fonts à l’exécution ni préchargement des autres paires.
const manrope = Manrope({ subsets: ["latin"], weight: "400", variable: "--font-manrope", display: "swap", preload: false });
const sora = Sora({ subsets: ["latin"], weight: "400", variable: "--font-sora", display: "swap", preload: false });
const mooli = Mooli({ subsets: ["latin"], weight: "400", variable: "--font-mooli", display: "swap", preload: false });
const quicksand = Quicksand({ subsets: ["latin"], weight: "400", variable: "--font-quicksand", display: "swap", preload: false });
const bricolageGrotesque = Bricolage_Grotesque({ subsets: ["latin"], weight: "400", variable: "--font-bricolage-grotesque", display: "swap", preload: false });
const fredoka = Fredoka({ subsets: ["latin"], weight: "400", variable: "--font-fredoka", display: "swap", preload: false });
const jetbrainsMono = JetBrains_Mono({ subsets: ["latin"], weight: ["400", "600"], variable: "--font-jetbrains-mono", display: "swap", preload: false });
// Écriture manuscrite : uniquement les titres du pied de page public (variable --font-script).
const caveat = Caveat({ subsets: ["latin"], weight: "600", variable: "--font-script", display: "swap", preload: false });
const localFontClasses = [jetbrainsMono, manrope, sora, mooli, quicksand, bricolageGrotesque, fredoka, caveat]
  .map((font) => font.variable)
  .join(" ");

export const metadata: Metadata = {
  title: "Mon E-Carnet",
  description: "Un carnet médical personnel, sous le contrôle du patient.",
  robots: { index: false, follow: false },
  applicationName: "Mon E-Carnet",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/brand/favicon.svg", type: "image/svg+xml" },
      { url: "/brand/favicon-32.png", type: "image/png", sizes: "32x32" },
      { url: "/brand/favicon-16.png", type: "image/png", sizes: "16x16" },
    ],
    apple: [{ url: "/brand/apple-touch-icon.png", type: "image/png", sizes: "180x180" }],
  },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#FFF7E6" };

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <html lang="fr" className={localFontClasses}><body><NetworkProvider><OfflineBanner /><GooeyFilters /><ThemeBootstrap /><AnonymousVisitorTracker /><PwaRegister /><GoogleTranslateBootstrap /><ConfirmProvider><OutcomeProvider>{children}</OutcomeProvider></ConfirmProvider><CookieConsentBanner /><LandingFeedbackWidget /></NetworkProvider></body></html>;
}
