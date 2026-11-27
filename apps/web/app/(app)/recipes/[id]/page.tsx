import { Suspense } from "react";
import RecipeEditorLoading from "../recipe-editor-loading";
import { RecipeEditorScreen } from "../recipe-editor-screen";

// Data-free shell: the Recipe id comes from the URL and the Recipe from the scoped list query in the client screen.
export default function RecipePage() {
  return (
    <Suspense fallback={<RecipeEditorLoading />}>
      <RecipeEditorScreen mode="edit" />
    </Suspense>
  );
}
