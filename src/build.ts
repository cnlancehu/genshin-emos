import { cp, mkdir, readdir, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import matchedGameIds from "./hoyolab-game-ids.json";

const root = resolve(import.meta.dir, "..");
const dist = join(root, "dist");
const workDir = join(root, ".genshin-emos-build");
const selectionPath = join(root, "emotions.selection.json");

const hoyolabApi =
    "https://bbs-api-os.hoyolab.com/community/pendant/wapi/pendant/list?last_id=0&page_size=999&series_id=70&type=3";
const gameDataUrl = "https://gitlab.com/Dimbreath/animegamedata2/-/raw/main";

// HoYoLAB image IDs matched to game sprites from Ghost and Yatta.
const gameIdsByImage: Readonly<Record<string, number | undefined>> =
    matchedGameIds;
const preferredGameIdsBySlug = new Map([
    ["let-me-see", 49002],
    ["fainting", 49005],
    ["sudden-appearance", 48009],
    ["yummy", 47002],
]);

interface Selection {
    id: number;
    slug?: string;
    index?: number;
}

interface EmotionConfig {
    id: number;
    setID: number;
    contentTextMapHash?: number;
}

interface HoYoLABImage {
    id?: string | number;
    url: string;
}

interface HoYoLABResponse {
    retcode: number;
    message?: string;
    data?: {
        list: {
            title?: string;
            details: HoYoLABImage[];
        }[];
    };
}

interface EmotionSource {
    id: number;
    gameId: number | undefined;
    slug: string | undefined;
    label: string | undefined;
    url: string;
}

interface BuiltEmotion extends EmotionSource {
    file: string;
    reused: boolean;
}

const assetExtensions = ["png", "jpg", "jpeg", "gif", "webp"];
const pngSignature = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

function isPositiveInteger(value: number) {
    return Number.isSafeInteger(value) && value > 0;
}

async function readSelection(): Promise<Selection[] | undefined> {
    const file = Bun.file(selectionPath);
    if (!(await file.exists())) {
        return undefined;
    }

    const selection = (await file.json()) as Selection[];
    if (!Array.isArray(selection) || selection.length === 0) {
        throw new Error(
            "emotions.selection.json must contain a non-empty array of selections.",
        );
    }

    const ids = new Set<number>();
    for (const entry of selection) {
        if (!entry || !isPositiveInteger(entry.id) || ids.has(entry.id)) {
            throw new Error(
                `Invalid or repeated game ID: ${JSON.stringify(entry)}`,
            );
        }
        ids.add(entry.id);

        if (entry.index !== undefined && !isPositiveInteger(entry.index)) {
            throw new Error(
                `Expected a one-based HoYoLAB index for emotion ${entry.id}.`,
            );
        }
        if (
            entry.slug !== undefined &&
            (typeof entry.slug !== "string" ||
                !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.slug))
        ) {
            throw new Error(
                `Invalid slug override for emotion ${entry.id}: ${entry.slug}`,
            );
        }
    }

    return selection.sort((a, b) => a.id - b.id);
}

async function fetchBytes(url: string): Promise<Buffer> {
    for (let attempt = 0; ; attempt++) {
        try {
            const response = await fetch(url, {
                headers: {
                    "User-Agent": "Mozilla/5.0",
                    "Accept-Language": "en-US",
                    "x-rpc-language": "en-us",
                },
                signal: AbortSignal.timeout(60_000),
            });
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }
            return Buffer.from(await response.arrayBuffer());
        } catch (error) {
            if (attempt === 2) {
                throw new Error(`Failed to fetch ${url}: ${error}`, {
                    cause: error,
                });
            }
            await Bun.sleep(1000 * 2 ** attempt);
        }
    }
}

async function fetchJson<T>(url: string): Promise<T> {
    const bytes = await fetchBytes(url);
    try {
        return JSON.parse(bytes.toString("utf8")) as T;
    } catch (error) {
        throw new Error(`Invalid JSON from ${url}`, { cause: error });
    }
}

function slugify(label: string) {
    return label
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
}

async function readCollections(responsePath?: string) {
    const source =
        responsePath === undefined ? hoyolabApi : resolve(responsePath);
    const response: HoYoLABResponse =
        responsePath === undefined
            ? await fetchJson<HoYoLABResponse>(source)
            : await Bun.file(source).json();
    if (response?.retcode !== 0 || !Array.isArray(response.data?.list)) {
        const error = response?.message ?? response?.retcode ?? "missing data";
        throw new Error(`Invalid HoYoLAB response from ${source}: ${error}`);
    }

    const collections = new Map<number, HoYoLABImage[]>();
    for (const collection of response.data.list) {
        const title = collection?.title;
        if (typeof title !== "string") {
            continue;
        }
        const volume = Number(title.match(/Paimon.s Paintings\D*(\d+)/i)?.[1]);
        if (!isPositiveInteger(volume)) {
            continue;
        }
        if (collections.has(volume) || !Array.isArray(collection.details)) {
            throw new Error(
                `Invalid or repeated HoYoLAB collection for volume ${volume}.`,
            );
        }
        collections.set(volume, collection.details);
    }

    if (collections.size === 0) {
        throw new Error(
            `No numbered Paimon's Paintings collections in ${source}. Use the HoYoLAB pendant API response with data.list[].title and details.`,
        );
    }
    return collections;
}

async function resolveSources(
    selection: Selection[] | undefined,
    responsePath?: string,
): Promise<EmotionSource[]> {
    const collections = await readCollections(responsePath);
    const [configs, textMap] = await Promise.all([
        fetchJson<EmotionConfig[]>(
            `${gameDataUrl}/ExcelBinOutput/EmojiDataExcelConfigData.json`,
        ),
        fetchJson<Record<string, string>>(
            `${gameDataUrl}/TextMap/TextMap_MediumEN.json`,
        ),
    ]);

    if (!Array.isArray(configs)) {
        throw new Error("EmojiDataExcelConfigData.json must contain an array.");
    }
    if (!textMap || typeof textMap !== "object" || Array.isArray(textMap)) {
        throw new Error("TextMap_MediumEN.json must contain an object.");
    }

    const configsById = new Map<number, EmotionConfig>();
    for (const config of configs) {
        if (configsById.has(config.id)) {
            throw new Error(`Repeated ID in game metadata: ${config.id}`);
        }
        configsById.set(config.id, config);
    }

    const selected: Selection[] =
        selection ??
        [...collections]
            .flatMap(([setID, images]) => {
                return images.flatMap((image, offset) => {
                    const index = offset + 1;
                    const id = setID * 1000 + index;
                    if (
                        !image?.url ||
                        index >= 1000 ||
                        !isPositiveInteger(id)
                    ) {
                        return [];
                    }
                    return [{ id }];
                });
            })
            .sort((a, b) => a.id - b.id);
    if (selected.length === 0) {
        throw new Error(
            "No images with valid emotion IDs in the numbered HoYoLAB collections.",
        );
    }

    const sources = selected.map(
        ({ id, slug: override, index: indexOverride }) => {
            const setID = Math.floor(id / 1000);
            if (!isPositiveInteger(setID)) {
                throw new Error(`Invalid setID ${setID} for emotion ${id}.`);
            }

            // Package IDs follow image positions within each HoYoLAB set.
            const index = indexOverride ?? id - setID * 1000;
            if (
                !isPositiveInteger(index) ||
                (indexOverride === undefined && index >= 1000)
            ) {
                throw new Error(
                    `ID ${id} does not match set ${setID}. Set its HoYoLAB index explicitly.`,
                );
            }

            const image = collections.get(setID)?.[index - 1];
            if (!image?.url) {
                throw new Error(
                    `Missing HoYoLAB image for emotion ${id}, volume ${setID}, index ${index}.`,
                );
            }
            const url = new URL(image.url);
            if (url.searchParams.has("x-oss-process")) {
                url.searchParams.delete("x-oss-process");
            }

            const gameId =
                image.id === undefined
                    ? undefined
                    : gameIdsByImage[String(image.id)];
            const config =
                gameId === undefined ? undefined : configsById.get(gameId);
            const hash =
                config?.setID === setID ? config.contentTextMapHash : undefined;
            const translation =
                hash === undefined ? undefined : textMap[String(hash)];
            const label =
                typeof translation === "string" && translation.trim()
                    ? translation
                    : undefined;
            if (gameId === undefined) {
                console.warn(
                    `No verified game match for emotion ${id} (HoYoLAB image ${image.id ?? "missing"}).`,
                );
            } else if (config?.setID !== setID) {
                console.warn(
                    `Missing game metadata for emotion ${id} (game ID ${gameId}, expected set ${setID}).`,
                );
            } else if (label === undefined) {
                console.warn(
                    `Missing English label for emotion ${id} (TextMap hash: ${hash ?? "missing"}).`,
                );
            }

            const slug =
                override ?? (label === undefined ? undefined : slugify(label));
            if (slug === "" && selection !== undefined) {
                throw new Error(
                    `Emotion ${id} needs an explicit slug override for label ${JSON.stringify(label)}.`,
                );
            }

            return {
                id,
                gameId,
                slug: slug || undefined,
                label,
                url: url.href,
            };
        },
    );

    const aliases = new Map<string, EmotionSource[]>();
    for (const source of sources) {
        if (source.slug === undefined) {
            continue;
        }
        const group = aliases.get(source.slug);
        if (group) {
            group.push(source);
        } else {
            aliases.set(source.slug, [source]);
        }
    }

    const usedSlugs = new Set(aliases.keys());
    for (const [slug, group] of aliases) {
        if (group.length === 1) {
            continue;
        }
        if (selection !== undefined) {
            const ids = group.map(({ id }) => id).join(", ");
            throw new Error(
                `Slug "${slug}" is shared by emotions ${ids}. Set a slug override.`,
            );
        }
        const preferredGameId = preferredGameIdsBySlug.get(slug);
        const preferred =
            preferredGameId === undefined
                ? undefined
                : group.find((source) => source.gameId === preferredGameId);
        for (const source of group) {
            if (source === preferred) {
                continue;
            }
            let alias = `${slug}-${source.id}`;
            while (usedSlugs.has(alias)) {
                alias += `-${source.id}`;
            }
            usedSlugs.add(alias);
            source.slug = alias;
        }
        console.warn(
            `Shared slug "${slug}" resolved to ${group.map((source) => source.slug).join(", ")}.`,
        );
    }
    return sources;
}

function imageExtension(bytes: Buffer) {
    if (bytes.subarray(0, pngSignature.length).equals(pngSignature)) {
        return "png";
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
        return "jpg";
    }
    const gif = bytes.toString("latin1", 0, 6);
    if (gif === "GIF87a" || gif === "GIF89a") {
        return "gif";
    }
    if (
        bytes.toString("latin1", 0, 4) === "RIFF" &&
        bytes.toString("latin1", 8, 12) === "WEBP"
    ) {
        return "webp";
    }
}

async function buildAsset(
    emotion: EmotionSource,
    previousUrl: string | undefined,
    assetsDir: string,
): Promise<BuiltEmotion> {
    const { id, url } = emotion;
    if (previousUrl === undefined || previousUrl === url) {
        for (const extension of assetExtensions) {
            const existingPath = join(dist, "assets", `${id}.${extension}`);
            const existing = Bun.file(existingPath);
            if (!(await existing.exists())) {
                continue;
            }
            const format = imageExtension(
                Buffer.from(await existing.slice(0, 12).arrayBuffer()),
            );
            if (format !== undefined) {
                const file = `${id}.${format}`;
                await cp(existingPath, join(assetsDir, file), {
                    preserveTimestamps: true,
                });
                return { ...emotion, file, reused: true };
            }
        }
    }

    const bytes = await fetchBytes(url);
    const format = imageExtension(bytes);
    if (!format) {
        throw new Error(
            `Unsupported or invalid image for emotion ${id}: ${url}`,
        );
    }

    const file = `${id}.${format}`;
    await Bun.write(join(assetsDir, file), bytes);
    return { ...emotion, file, reused: false };
}

function renderPackage(emotions: BuiltEmotion[]) {
    const descriptors = emotions.map(
        ({ id, slug, label, file }) => `    ${id}: {
        id: ${id},
        slug: ${JSON.stringify(slug)},
        label: ${JSON.stringify(label)},
        get src() {
            return import(${JSON.stringify(`./assets/${file}`)});
        },
    },`,
    );
    const aliases = emotions.flatMap(({ id, slug }) =>
        slug === undefined ? [] : [`    ${JSON.stringify(slug)}: ${id},`],
    );
    const types = emotions.map(
        ({ id, slug, label }) =>
            `    readonly ${id}: Emotion<${id}, ${JSON.stringify(slug)}, ${JSON.stringify(label)}>;`,
    );
    const aliasTypes = emotions.flatMap(({ id, slug }) =>
        slug === undefined
            ? []
            : [`    readonly ${JSON.stringify(slug)}: ${id};`],
    );

    return {
        js: `const emotions = {
${descriptors.join("\n")}
};

const aliases = {
${aliases.join("\n")}
};

export function getEmotion(key) {
    const id = typeof key === "string" && Object.hasOwn(aliases, key) ? aliases[key] : key;
    if (typeof id !== "number" || !Object.hasOwn(emotions, id)) {
        throw new RangeError(\`Unknown emotion: \${key}\`);
    }
    return emotions[id];
}
`,
        dts: `type ImageMetadata = {
    src: string;
    width: number;
    height: number;
    format: "png" | "jpg" | "gif" | "webp";
};

type Emotion<Id extends number, Name extends string | undefined, Label extends string | undefined> = {
    readonly id: Id;
    readonly slug: Name;
    readonly label: Label;
    readonly src: Promise<{ default: ImageMetadata }>;
};

type Emotions = {
${types.join("\n")}
};

type Aliases = {
${aliasTypes.join("\n")}
};

export type EmotionId = keyof Emotions;
export type EmotionName = keyof Aliases;

type EmotionFor<Key> = Key extends EmotionId ? Emotions[Key]
    : Key extends EmotionName ? Emotions[Aliases[Key]]
    : never;

export declare function getEmotion<Key extends EmotionId | EmotionName>(key: Key): EmotionFor<Key>;
`,
    };
}

async function updatePackageEntries(next: string) {
    const entries = ["index.js", "index.d.ts", ".sources.json"];
    const originals = await Promise.all(
        entries.map(async (name) => {
            const file = Bun.file(join(dist, name));
            const bytes = (await file.exists())
                ? await file.arrayBuffer()
                : undefined;
            return { name, bytes };
        }),
    );
    const started: typeof originals = [];
    try {
        for (const original of originals) {
            started.push(original);
            await Bun.write(
                join(dist, original.name),
                Bun.file(join(next, original.name)),
            );
        }
    } catch (error) {
        const restores = await Promise.allSettled(
            started.map(({ name, bytes }) => {
                const path = join(dist, name);
                return bytes === undefined
                    ? rm(path, { force: true })
                    : Bun.write(path, bytes);
            }),
        );
        const failures = restores.flatMap((result) =>
            result.status === "rejected" ? [result.reason] : [],
        );
        if (failures.length > 0) {
            throw new AggregateError(
                [error, ...failures],
                "Could not restore the previous package entries.",
            );
        }
        throw error;
    }
}

async function build(responsePath?: string) {
    const selection = await readSelection();
    const next = join(workDir, "dist");
    const previous = join(workDir, "previous-dist");

    try {
        await mkdir(workDir);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
            throw new Error(
                "A build is active or left .genshin-emos-build behind.",
                { cause: error },
            );
        }
        throw error;
    }

    let cleanUp = true;
    try {
        const sources = await resolveSources(selection, responsePath);
        const sourcesFile = Bun.file(join(dist, ".sources.json"));
        const previousUrls: Record<string, string> =
            (await sourcesFile.exists()) ? await sourcesFile.json() : {};

        const assetsDir = join(next, "assets");
        await mkdir(assetsDir, { recursive: true });
        const emotions: BuiltEmotion[] = [];
        for (let offset = 0; offset < sources.length; offset += 8) {
            const batch = await Promise.allSettled(
                sources
                    .slice(offset, offset + 8)
                    .map((emotion) =>
                        buildAsset(
                            emotion,
                            previousUrls[emotion.id],
                            assetsDir,
                        ),
                    ),
            );
            for (const result of batch) {
                if (result.status === "rejected") {
                    throw result.reason;
                }
                emotions.push(result.value);
            }
        }

        const { js, dts } = renderPackage(emotions);
        const urls = Object.fromEntries(
            sources.map(({ id, url }) => [id, url]),
        );
        await Bun.write(join(next, "index.js"), js);
        await Bun.write(join(next, "index.d.ts"), dts);
        await Bun.write(
            join(next, ".sources.json"),
            JSON.stringify(urls, null, 4) + "\n",
        );

        const reused = emotions.filter((emotion) => emotion.reused).length;
        if (reused === emotions.length) {
            const currentAssets = await readdir(join(dist, "assets"));
            const plannedAssets = new Set(emotions.map(({ file }) => file));
            if (
                currentAssets.length === plannedAssets.size &&
                currentAssets.every((file) => plannedAssets.has(file))
            ) {
                await updatePackageEntries(next);
                console.log(
                    `Built ${emotions.length} emotions (${reused} reused, 0 downloaded).`,
                );
                return;
            }
        }

        let hadDist = false;
        try {
            await rename(dist, previous);
            hadDist = true;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
                throw error;
            }
        }
        try {
            await rename(next, dist);
        } catch (error) {
            if (hadDist) {
                cleanUp = false;
                await rename(previous, dist);
                cleanUp = true;
            }
            throw error;
        }

        console.log(
            `Built ${emotions.length} emotions (${reused} reused, ${emotions.length - reused} downloaded).`,
        );
    } finally {
        if (cleanUp) {
            await rm(workDir, { recursive: true, force: true });
        }
    }
}

const args = process.argv.slice(2);
if (args.length > 1) {
    throw new Error("Usage: bun run build [hoyolab-response.json]");
}
await build(args[0]);
