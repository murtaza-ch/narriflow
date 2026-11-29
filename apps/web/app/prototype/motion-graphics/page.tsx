import { notFound } from "next/navigation";
import { findMotionGraphicTemplate } from "@narriflow/validators";
import { GraphicPreviewFrame } from "./preview-frame";

export const metadata = {
  title: "Motion graphic preview renderer",
  robots: { index: false, follow: false },
};

// One motion graphic template's Graphics panel preview, drawn by its family program and the Studio's scene painter and
// stepped frame by frame from `window.__graphic.set(seconds)`, for `apps/web/scripts/motion-graphic-previews/render.ts`
// to record.
//   ?template=<template id>
export default async function Page({ searchParams }: { searchParams: Promise<{ template?: string }> }) {
  if (process.env.NODE_ENV === "production") notFound();
  const { template } = await searchParams;
  if (!template || !findMotionGraphicTemplate(template)) notFound();
  return <GraphicPreviewFrame templateId={template} />;
}
