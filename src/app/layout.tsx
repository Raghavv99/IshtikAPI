import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Ishtik API — One key. Every model.",
  description: "A unified AI gateway for your models, keys, and aliases.",
  metadataBase: new URL(process.env.APP_URL?.trim() || "https://ishtik.com"),
  alternates: { canonical: "/" },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
