import Image from "next/image";

/** A footage poster from the hero ring (`public/landing/v6/orbit/`), covering its positioned parent. */
export function Poster({ name, focus = "50% 30%" }: { name: string; focus?: string }) {
  return (
    <Image
      className="xa-poster"
      src={`/landing/v6/orbit/${name}.webp`}
      alt=""
      fill
      sizes="(max-width: 639px) 60vw, 320px"
      style={{ objectPosition: focus }}
    />
  );
}
