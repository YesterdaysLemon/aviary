import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(
    process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000",
  ),
  title: {
    default: "Canopy Slice",
    template: "%s · Canopy Slice",
  },
  description:
    "A sunlit generative aviary. One carefully curated AI bird arrives every week.",
  applicationName: "Canopy Slice",
  keywords: [
    "3D aviary",
    "generative art",
    "birds",
    "React Three Fiber",
    "digital natural history",
  ],
  authors: [{ name: "YesterdaysLemon" }],
  creator: "YesterdaysLemon",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
  openGraph: {
    type: "website",
    title: "Canopy Slice · Weekly generative aviary",
    description:
      "A living glasshouse where a newly generated bird joins the collection every week.",
    siteName: "Canopy Slice",
    images: [
      {
        url: "/og-aviary.png",
        width: 1200,
        height: 630,
        alt: "Three colorful birds perched in the sunlit Canopy Slice glasshouse",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Canopy Slice · Weekly generative aviary",
    description:
      "A living glasshouse where a newly generated bird joins the collection every week.",
    images: ["/og-aviary.png"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
