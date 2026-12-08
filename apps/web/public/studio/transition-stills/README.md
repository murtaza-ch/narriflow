# Transition tile stills

The two photos every Transition and Animation tile demos over (`transition-tile-renderer.ts`). Both are AI-generated
(no real people or brands), muted colour with a plain slate backdrop so the effects carry the tile, 640x360 (16:9)
WebP at quality 82:

- `guest-medium-a.webp`: the outgoing medium shot of a male guest.
- `guest-close-b.webp`: the incoming close-up of the same guest, from another angle.

To replace them, keep the 16:9 size and encode with `cwebp -q 82 -resize 640 360 in.png -o out.webp`.
