import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: {
    default: "Nexora",
    template: "%s · Nexora",
  },
  description: "Billing, stock, dues and daily closing for Indian retail and wholesale shops.",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f7f9fc" },
    { media: "(prefers-color-scheme: dark)", color: "#0b1220" },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en-IN" className={`${inter.variable} h-full`} suppressHydrationWarning>
      <head>
        {/* Applies the saved theme before first paint (public/theme-init.js). A plain blocking script that loads a file: no inline
            script and no framework script loader, whose per-request nonce caused a dev-only hydration warning (docs/csp-investigation.md). */}
        {/* eslint-disable-next-line @next/next/no-sync-scripts -- must block rendering so dark mode applies before first paint */}
        <script src="/theme-init.js" />
      </head>
      <body className="min-h-full">{children}</body>
    </html>
  );
}
