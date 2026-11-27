import { Suspense } from "react";
import RecipeEditorLoading from "../recipe-editor-loading";
import { RecipeEditorScreen } from "../recipe-editor-screen";

// Data-free shell: the starter comes from the URL and every read is a scoped API query in the client screen.
export default function NewRecipePage() {
  return (
    <Suspense fallback={<RecipeEditorLoading />}>
      <RecipeEditorScreen mode="new" />
    </Suspense>
  );
}
