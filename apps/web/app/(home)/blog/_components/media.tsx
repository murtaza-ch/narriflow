import { LoopVideo } from "./media-client";

export { YouTube } from "./media-client";

/** Media taller than wide (a 9:16 clip) sits in a phone-sized column instead of the full measure. */
function frameClass(base: string, width: number, height: number): string {
  return height > width ? `${base} is-portrait` : base;
}

const isVideo = (src: string) => /\.(?:mp4|webm)$/i.test(src);

/** `<Figure>`: an image with an optional caption. `width` and `height` are the file's own pixels. */
export function Figure({ src, alt, caption, width, height }: { src: string; alt: string; caption?: string; width: number; height: number }) {
  return (
    <figure className={frameClass("lx-media", width, height)}>
      <img className="lx-media__img" src={src} alt={alt} width={width} height={height} loading="lazy" decoding="async" />
      {caption ? <figcaption>{caption}</figcaption> : null}
    </figure>
  );
}

/** `<Video>`: a self-hosted clip. `loop` makes it a muted loop that plays in view; otherwise it has controls. */
export function Video({
  src,
  poster,
  caption,
  loop = false,
  width,
  height,
}: {
  src: string;
  poster: string;
  caption?: string;
  loop?: boolean;
  width: number;
  height: number;
}) {
  return (
    <figure className={frameClass("lx-media", width, height)}>
      {loop ? (
        <LoopVideo src={src} poster={poster} width={width} height={height} label={caption} />
      ) : (
        // biome-ignore lint/a11y/useMediaCaption: post clips carry their captions burned into the picture.
        <video
          className="lx-media__video"
          src={src}
          poster={poster}
          width={width}
          height={height}
          style={{ aspectRatio: `${width} / ${height}` }}
          controls
          playsInline
          preload="none"
        />
      )}
      {caption ? <figcaption>{caption}</figcaption> : null}
    </figure>
  );
}

/**
 * `<Compare>`: two images or clips side by side with a label under each (before and
 * after, style A and style B). Clips loop like `<Video loop>` and need a poster.
 * Stacks on narrow screens.
 */
export function Compare({
  a,
  aAlt,
  aLabel,
  aPoster,
  b,
  bAlt,
  bLabel,
  bPoster,
  caption,
  width,
  height,
}: {
  a: string;
  aAlt: string;
  aLabel: string;
  aPoster?: string;
  b: string;
  bAlt: string;
  bLabel: string;
  bPoster?: string;
  caption?: string;
  width: number;
  height: number;
}) {
  const items = [
    { side: "a", src: a, alt: aAlt, label: aLabel, poster: aPoster },
    { side: "b", src: b, alt: bAlt, label: bLabel, poster: bPoster },
  ];
  return (
    <figure className={frameClass("lx-media lx-compare", width, height)}>
      <div className="lx-compare__grid">
        {items.map((item) => (
          <div key={item.side} className="lx-compare__item">
            {isVideo(item.src) ? (
              <LoopVideo src={item.src} poster={item.poster} width={width} height={height} label={item.alt} />
            ) : (
              <img className="lx-media__img" src={item.src} alt={item.alt} width={width} height={height} loading="lazy" decoding="async" />
            )}
            <p className="lx-compare__label">{item.label}</p>
          </div>
        ))}
      </div>
      {caption ? <figcaption>{caption}</figcaption> : null}
    </figure>
  );
}
