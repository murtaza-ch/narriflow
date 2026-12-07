import type { Metadata } from "next";
import { Suspense } from "react";
import { AssetLibraryLoading } from "./_components/asset-library-loading";
import { AssetLibraryScreen } from "./_components/asset-library-screen";

export const metadata: Metadata = { title: "Asset library" };

// Data-free shell: the summary, fonts and media are scoped API reads in the client screen.
export default function AssetLibraryPage() {
  return (
    <Suspense fallback={<AssetLibraryLoading />}>
      <AssetLibraryScreen />
    </Suspense>
  );
}
