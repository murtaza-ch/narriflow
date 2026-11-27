-- The Recipe the upload form starts from. Additive: a new nullable column and
-- its foreign key; no existing row changes. Recipe delete is a soft delete and
-- clears the pointer itself; SET NULL covers only a hard delete.
ALTER TABLE "Workspace" ADD COLUMN "defaultRecipeId" UUID;

ALTER TABLE "Workspace" ADD CONSTRAINT "Workspace_defaultRecipeId_fkey" FOREIGN KEY ("defaultRecipeId") REFERENCES "Recipe"("id") ON DELETE SET NULL ON UPDATE CASCADE;
