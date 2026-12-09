# Genshin Emos

An npm package for official Genshin Impact emotion images. Look up an emotion by its image ID or English slug.

**This is a public project intended for private use.** It is maintained primarily for my own projects, with no guarantees of compatibility, stability, or long-term support.

## Installation

As these packages are primarily intended for my own use, I host them on my self-hosted Git server for convenience.

```sh
bun add genshin-emos --registry https://git.lance.hk/api/packages/Lance/npm/
```

## Usage

Image IDs combine the HoYoLAB set number with the image's position in that set. Use the numeric ID when the label and slug are `undefined`. Reading `src` lazily imports the image and requires a build tool with image import support.

Labels are linked through image matching. HoYoLAB images were compared with in-game sprites using pixel similarity, and uncertain matches were reviewed manually. The build uses the resulting mapping to look up each label in the game's English TextMap.

English labels can repeat. The default build uses image IDs to distinguish duplicate slugs. Some images have a preferred alias. For example, `Let me see!` is available as `let-me-see` for image `49011` and `let-me-see-6002` for image `6002`.

### Astro examples

```astro
---
import { Image } from "astro:assets";
import { getEmotion } from "genshin-emos";

const letMeSee = getEmotion("let-me-see"); // Also getEmotion(49011)
const sweating = getEmotion(53007); // Also getEmotion("sweating-53007")
---

<Image src={letMeSee.src} alt={letMeSee.label} width={128} />
<Image src={sweating.src} alt={sweating.label} width={128} />
```

<div style="display: flex">
<img width="80" height="80" alt="49011" src="https://github.com/user-attachments/assets/3155a9eb-fbc3-4a45-8235-22035b889c9c" />
<img width="80" height="80" alt="53007" src="https://github.com/user-attachments/assets/e225022e-b0a1-40b8-9d74-f77bb46c29e0" />
</div>

## Building

Run `bun install` and `bun run build` to build from source. The build fetches the HoYoLAB response automatically. To use a saved response instead, run `bun run build set.json`.

## License

Licensed under the [MIT License](./LICENSE).

COGNOSPHERE (miHoYo) retains copyright in the emotion images downloaded from the HoYoLAB API. **Before using, modifying, or redistributing these images, make sure your intended use is permitted by the rights holder or applicable law.**
