/**
 * This is the root Next.js layout for the entire app shell.
 * It configures global fonts, metadata, and shared body-level styling wrappers.
 */
import type { Metadata } from "next";
import { Suspense } from "react";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { Providers } from "@/components/shell/providers";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "LEAP Control Room",
  description: "Run, watch and steer LEAP agent runs",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        <Providers>
          {/* The shell reads the sidebar cookie, so everything below renders at request time. */}
          <Suspense>{children}</Suspense>
        </Providers>
      </body>
    </html>
  );
}
