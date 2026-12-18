# Paimon's Paintings

An npm package for Genshin Impact emotion images extracted from the game. Look up an emotion by its in-game ID or English slug.

**This is a public project intended for private use.** It is maintained primarily for my own projects, with no guarantees of compatibility, stability, or long-term support.

## Installation

Add the `@lance` registry to your project's `.npmrc`.

```ini
@lance:registry=https://git.lance.hk/api/packages/Lance/npm/
```

Install the package with Bun.

```sh
bun add @lance/paimons-paintings
```

## Usage

Each emotion uses the ID and texture name from the game's emoji configuration. Its English label comes from the game's TextMap. If a translation is missing, you can still use the numeric ID. Reading `src` lazily imports the PNG and requires a build tool with image import support.

Use a unique slug such as `pleased-as-punch` directly. When multiple images share a slug, append the in-game ID. For example, the two `Let me see!` images use `let-me-see-49002` and `let-me-see-6002`.

### Astro examples

```astro
---
import { Image } from "astro:assets";
import { getEmotion } from "@lance/paimons-paintings";

const pleasedAsPunch = getEmotion("pleased-as-punch"); // Also getEmotion(53001)
const letMeSee = getEmotion("let-me-see-49002"); // Also getEmotion(49002)
const sweating = getEmotion("sweating-53009"); // Also getEmotion(53009)
---

<Image src={pleasedAsPunch.src} alt={pleasedAsPunch.label} width={128} />
<Image src={letMeSee.src} alt={letMeSee.label} width={128} />
<Image src={sweating.src} alt={sweating.label} width={128} />
```

<div style="display: flex">
<img width="80" height="80" alt="Pleased as Punch" src="https://github.com/user-attachments/assets/e5c5e48b-bbd4-4fdb-a679-5933aec62dd2" />
<img width="80" height="80" alt="Let me see!" src="https://github.com/user-attachments/assets/3155a9eb-fbc3-4a45-8235-22035b889c9c" />
<img width="80" height="80" alt="Sweating" src="https://github.com/user-attachments/assets/e225022e-b0a1-40b8-9d74-f77bb46c29e0" />
</div>

## Building

Run `bun install`, then `bun run build /path/to/Texture2D`. The directory should contain extracted `UI_EmotionIcon<number>.png` files. You can also set `GENSHIN_TEXTURE_DIR` or place `Texture2D` in the project root and run `bun run build`.

The build reads `ExcelBinOutput/EmojiDataExcelConfigData.json` and `TextMap/TextMap_MediumEN.json` alongside `Texture2D`. It fetches any missing metadata files from [Dimbreath's game data](https://gitlab.com/Dimbreath/animegamedata2).

## Credits

- [AnimeStudio](https://github.com/Escartem/AnimeStudio) by Escartem for the texture extraction tools.
- [animegamedata2](https://gitlab.com/Dimbreath/animegamedata2) by Dimbreath for the game configuration and English TextMap.

## License

The library code is open source under the [MIT License](./LICENSE).

COGNOSPHERE (miHoYo) retains copyright in the Genshin Impact emotion images. **Before using, modifying, or redistributing these images, make sure your intended use is permitted by the rights holder or applicable law.**
