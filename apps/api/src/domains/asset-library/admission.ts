import type { AdmissionTable } from "../platform/admission-table";

/**
 * Admission of the Asset Library routes, keyed by `METHOD /path` under `/api` (plan section 4). Every `GET` is a
 * read a viewer may make, signed access URLs and usage included; every write needs `brand.manage`.
 */
export const assetLibraryAdmission = {
  "GET /asset-library/summary": { kind: "workspace", capability: "content.view", support: true },
  "GET /asset-library/media": { kind: "workspace", capability: "content.view", support: true },
  "GET /asset-library/media/:id": { kind: "workspace", capability: "content.view", support: true },
  "GET /asset-library/media/:id/access": { kind: "workspace", capability: "content.view" },
  "GET /asset-library/media/:id/usage": { kind: "workspace", capability: "content.view", support: true },
  "DELETE /asset-library/media/:id": { kind: "workspace", capability: "brand.manage" },
  "POST /asset-library/uploads": {
    kind: "workspace",
    capability: "brand.manage",
    rate: { scope: "actor", prefix: "asset-library-upload-offer", limit: 60, windowSeconds: 60 },
  },
  "POST /asset-library/uploads/:id/complete": { kind: "workspace", capability: "brand.manage" },
  "DELETE /asset-library/uploads/:id": { kind: "workspace", capability: "brand.manage" },
  "GET /asset-library/fonts/:id/access": { kind: "workspace", capability: "content.view" },
  "GET /asset-library/fonts/:id/usage": { kind: "workspace", capability: "content.view", support: true },
} as const satisfies AdmissionTable;
