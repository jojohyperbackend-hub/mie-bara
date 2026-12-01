import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import type { ReactNode } from "react";
import "@fontsource/unbounded/700.css";
import "@fontsource/unbounded/900.css";
import "@fontsource/work-sans/400.css";
import "@fontsource/work-sans/500.css";
import "@fontsource/work-sans/600.css";
import { QueueStatusButton } from "../components/QueueStatus";
import "./globals.css";

export const metadata: Metadata = {
  title: "Mie Bara, pesan mie pedas tanpa antre lama",
  description: "Pesan Mie Bara, Es Teh, dan Milk Tea dari HP, dapat potongan acak dari bara, lalu bayar lewat QR DANA.",
  applicationName: "Mie Bara",
  robots: { index: true, follow: true },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: "#EDE7DD",
};

interface RootLayoutProps {
  readonly children: ReactNode;
}

export default async function RootLayout({ children }: RootLayoutProps) {
  await headers();
  return (
    <html lang="id">
      <body className="bg-asap font-sans text-arang">
        <div className="mx-auto flex min-h-dvh w-full max-w-kasir flex-col px-[clamp(1rem,4vw,2rem)] pt-[max(1rem,env(safe-area-inset-top))]">
          <header className="flex h-12 items-center">
            <span className="font-display text-base font-bold tracking-[0.08em] text-arang">Mie Bara</span>
            <QueueStatusButton />
          </header>
          {children}
        </div>
      </body>
    </html>
  );
}
