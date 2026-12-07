/** The bow-tie of a transition: two triangles meeting at the cut. Drawn in `currentColor`, for the rail and the lane. */
export function SeamIcon({ size = 12, strokeWidth = 1.75, filled = true }: { size?: number; strokeWidth?: number; filled?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinejoin="round" aria-hidden="true">
      <path d="M3 5 L12 12 L3 19 Z" fill={filled ? "currentColor" : "none"} />
      <path d="M21 5 L12 12 L21 19 Z" fill={filled ? "currentColor" : "none"} />
    </svg>
  );
}
