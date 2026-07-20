import type { Metadata } from "next";
import { CuratorConsole } from "./CuratorConsole";

export const metadata: Metadata = {
  title: "Curator console",
  description: "Local review and publishing tools for the Canopy Slice aviary.",
  robots: { index: false, follow: false },
};

export default function AdminPage() {
  return <CuratorConsole />;
}
