import {
  ExpectedDomainFailureError,
  type ExpectedDomainFailureCatalog,
} from "./expected-domain-failure";

// Brand Profile failures live apart from the service so the template service
// can refuse a missing profile without importing the profile service.
const brandProfileFailureCatalog = {
  brand_profile_not_found: "missing",
  brand_profile_conflict: "conflict",
  brand_profile_membership_invalid: "unprocessable",
  brand_profile_logo_invalid: "unprocessable",
  brand_profile_still_image_required: "invalid",
  brand_profile_storage_unavailable: "unavailable",
} as const satisfies ExpectedDomainFailureCatalog<string>;

export type BrandProfileFailureCode = keyof typeof brandProfileFailureCatalog;

export class BrandProfileNotFoundError extends ExpectedDomainFailureError<"brand_profile_not_found"> {
  constructor() {
    const code = "brand_profile_not_found" satisfies BrandProfileFailureCode;
    super({ code, kind: brandProfileFailureCatalog[code], message: "Brand Profile not found" });
    this.name = "BrandProfileNotFoundError";
  }
}

export class BrandProfileConflictError extends ExpectedDomainFailureError<"brand_profile_conflict"> {
  constructor(message = "This Brand Profile changed in another session") {
    const code = "brand_profile_conflict" satisfies BrandProfileFailureCode;
    super({ code, kind: brandProfileFailureCatalog[code], message });
    this.name = "BrandProfileConflictError";
  }
}

export class BrandProfileMembershipError extends ExpectedDomainFailureError<"brand_profile_membership_invalid"> {
  constructor() {
    const code = "brand_profile_membership_invalid" satisfies BrandProfileFailureCode;
    super({ code, kind: brandProfileFailureCatalog[code], message: "The selected resource does not belong to this Brand Profile owner" });
    this.name = "BrandProfileMembershipError";
  }
}

/** A kit's thumbnail is drawn as a picture, so an animated image (a stored GIF) cannot be one. */
export class BrandProfileStillImageError extends ExpectedDomainFailureError<"brand_profile_still_image_required"> {
  constructor() {
    const code = "brand_profile_still_image_required" satisfies BrandProfileFailureCode;
    super({ code, kind: brandProfileFailureCatalog[code], message: "Choose a still image." });
    this.name = "BrandProfileStillImageError";
  }
}

export class BrandProfileLogoError extends ExpectedDomainFailureError<"brand_profile_logo_invalid"> {
  constructor() {
    const code = "brand_profile_logo_invalid" satisfies BrandProfileFailureCode;
    super({ code, kind: brandProfileFailureCatalog[code], message: "Upload the logo again: use a PNG, SVG, JPEG or WebP file up to 2 MB" });
    this.name = "BrandProfileLogoError";
  }
}

export class BrandProfileStorageError extends ExpectedDomainFailureError<"brand_profile_storage_unavailable"> {
  constructor() {
    const code = "brand_profile_storage_unavailable" satisfies BrandProfileFailureCode;
    super({ code, kind: brandProfileFailureCatalog[code], message: "Brand storage is temporarily unavailable" });
    this.name = "BrandProfileStorageError";
  }
}
