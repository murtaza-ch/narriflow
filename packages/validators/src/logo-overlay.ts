import type { LogoCenter, LogoPosition } from "./logo-position";
import type { StudioLogo } from "./studio-edits";

/** The logo's placement/opacity/scale as captured in the project brand
 *  snapshot — the ASSET's default presentation. */
export interface LogoSnapshotSettings {
  position: LogoPosition;
  opacity: number;
  scalePct: number;
  /** A free placement; null sits the logo at `position`. */
  center: LogoCenter | null;
}

/** Fully-resolved settings for rendering/previewing a clip's logo, after
 *  merging any per-clip override over the snapshot default. */
export interface EffectiveLogoSettings {
  enabled: boolean;
  position: LogoPosition;
  opacity: number;
  scalePct: number;
  /** Set, the logo's centre lands here and `position` is ignored. */
  center: LogoCenter | null;
}

/**
 * Merge a clip's `studioEdits.logo` override over the project brand
 * snapshot's logo settings (vizard-parity.md Phase A step 6). The snapshot
 * stays the source of truth for the logo ASSET; this only resolves how it's
 * *shown* on this particular clip:
 *  - `null` on `position`/`opacity`/`scalePct` inherits the snapshot value.
 *  - Placement is one choice: an override `center` wins; else an override
 *    `position` wins with no centre (a picked grid cell clears a free spot
 *    inherited from the snapshot); else the snapshot's position and centre.
 *  - `enabled: false` turns the logo off for this clip regardless of the
 *    snapshot (there is no snapshot-level "enabled" — presence of a logo
 *    asset is implied by a non-null `logoStorageKey`).
 *  - No override at all (`overrides` null/undefined) behaves exactly like
 *    the all-null default:
 *    enabled, fully inheriting the snapshot.
 *
 * Shared by the Clip Render Attempt and the Studio preview overlay
 * so export and preview resolve the same settings.
 */
export function resolveEffectiveLogoSettings(
  snapshot: LogoSnapshotSettings,
  overrides: StudioLogo | null | undefined,
): EffectiveLogoSettings {
  const placement = overrides?.center
    ? { position: overrides.position ?? snapshot.position, center: overrides.center }
    : overrides?.position
      ? { position: overrides.position, center: null }
      : { position: snapshot.position, center: snapshot.center };
  return {
    enabled: overrides?.enabled ?? true,
    position: placement.position,
    opacity: overrides?.opacity ?? snapshot.opacity,
    scalePct: overrides?.scalePct ?? snapshot.scalePct,
    center: placement.center,
  };
}
