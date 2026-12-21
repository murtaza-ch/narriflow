import { waveformBars } from "../_landing/demo/waveform";

export function Wave({ seed, bars }: { seed: string | number; bars: number }) {
  return (
    <svg viewBox={`0 0 ${bars * 3} 40`} preserveAspectRatio="none" aria-hidden="true">
      <path
        d={waveformBars(seed, bars)
          .map((level, i) => `M${i * 3 + 1.5} ${20 - Math.round(level * 19)}V${20 + Math.round(level * 19)}`)
          .join("")}
      />
    </svg>
  );
}
