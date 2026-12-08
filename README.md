# Genshin Emos

An npm package for official Genshin Impact emotion images. Look up an emotion by its in-game ID or English slug. English labels are available when present in the game data.

**This is a public project intended for private use.** It is maintained primarily for my own projects, with no guarantees of compatibility, stability, or long-term support.

## Installation

As these packages are primarily intended for my own use, I host them on my self-hosted Git server for convenience.

```sh
bun add genshin-emos --registry https://git.lance.hk/api/packages/Lance/npm/
```

## Usage

Use the numeric ID to look up an emotion whose label and slug are `undefined`. Reading `src` lazily imports the image and requires a build tool with image import support.

### Astro example

```astro
---
import { Image } from "astro:assets";
import { getEmotion } from "genshin-emos";

const { id, label, src } = getEmotion(54001);
---

<Image {src} alt={label ?? `Genshin Impact emotion ${id}`} width={128} />
```

## Building

Run `bun install` and `bun run build` to build from source. The build fetches the HoYoLAB response automatically. To use a saved response instead, run `bun run build set.json`.

## License

Licensed under the [MIT License](./LICENSE).

COGNOSPHERE (miHoYo) retains copyright in the emotion images downloaded from the HoYoLAB API. **Before using, modifying, or redistributing these images, make sure your intended use is permitted by the rights holder or applicable law.**
