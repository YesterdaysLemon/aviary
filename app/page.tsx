import type { Metadata } from "next";
import { CanopySliceApp } from "./CanopySliceApp";

export const metadata: Metadata = {
  title: "Weekly generative aviary",
  description:
    "A living 3D glasshouse where a newly generated bird joins the collection every week.",
};

export default function Home() {
  return <CanopySliceApp />;
}
