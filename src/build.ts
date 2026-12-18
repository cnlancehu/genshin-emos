import {
    existsSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    renameSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const dist = join(root, "dist");
const workDir = join(root, ".paimons-paintings-build");
const selectionPath = join(root, "emotions.selection.json");
const gameDataUrl = "https://gitlab.com/Dimbreath/animegamedata2/-/raw/main";
const pngSignature = Buffer.from("89504e470d0a1a0a", "hex");

interface EmotionConfig {
    id: number;
    icon: string;
    contentTextMapHash?: number;
}

interface Selection {
    id: number;
    slug?: string;
}

interface Emotion {
    id: number;
    icon: string;
    label: string | undefined;
    slug: string | undefined;
}

async function readGameData<T>(textureDir: string, path: string): Promise<T> {
    const local = Bun.file(resolve(textureDir, "..", path));
    if (await local.exists()) {
        return local.json();
    }

    const url = `${gameDataUrl}/${path}`;
    for (let attempt = 0; ; attempt++) {
        try {
            const response = await fetch(url, {
                signal: AbortSignal.timeout(60_000),
            });
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }
            return (await response.json()) as T;
        } catch (error) {
            if (attempt === 2) {
                throw new Error(`Failed to load ${url}`, { cause: error });
            }
            await Bun.sleep(1000 * 2 ** attempt);
        }
    }
}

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

        if ("index" in entry) {
            throw new Error(
                `Remove the obsolete index for emotion ${entry.id} and select it by game ID.`,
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

function slugify(label: string) {
    return label
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
}

function resolveEmotions(
    files: Set<string>,
    configs: EmotionConfig[],
    textMap: Record<string, string>,
    selection: Selection[] | undefined,
): Emotion[] {
    if (!Array.isArray(configs)) {
        throw new Error("EmojiDataExcelConfigData.json must contain an array.");
    }
    if (!textMap || typeof textMap !== "object" || Array.isArray(textMap)) {
        throw new Error("TextMap_MediumEN.json must contain an object.");
    }

    const byId = new Map<number, EmotionConfig>();
    const matched = new Set<string>();
    for (const config of configs) {
        if (!isPositiveInteger(config.id) || byId.has(config.id)) {
            throw new Error(`Invalid or duplicate game ID: ${config.id}`);
        }
        byId.set(config.id, config);
        if (files.has(config.icon)) {
            matched.add(config.icon);
        }
    }
    for (const icon of files) {
        if (!matched.has(icon)) {
            console.warn(`Skipping ${icon}.png without a matching game ID.`);
        }
    }

    const selected: Selection[] =
        selection ??
        configs
            .filter(({ icon }) => files.has(icon))
            .map(({ id }) => ({ id }))
            .sort((a, b) => a.id - b.id);
    if (selected.length === 0) {
        throw new Error("No extracted textures matched the game metadata.");
    }

    const emotions = selected.map(({ id, slug: override }) => {
        const config = byId.get(id);
        if (!config) {
            throw new Error(`Unknown game emotion ID: ${id}`);
        }
        const { icon, contentTextMapHash: hash } = config;
        if (!files.has(icon)) {
            throw new Error(`Missing texture ${icon}.png for emotion ${id}.`);
        }

        const translation =
            hash === undefined ? undefined : textMap[String(hash)];
        const label =
            typeof translation === "string" && translation.trim()
                ? translation
                : undefined;
        if (label === undefined) {
            console.warn(
                `Missing English label for emotion ${id} (TextMap hash: ${hash ?? "missing"}).`,
            );
        }

        const slug =
            override ?? (label === undefined ? undefined : slugify(label));
        return { id, icon, label, slug: slug || undefined };
    });

    const groups = Map.groupBy(emotions, ({ slug }) => slug);
    const used = new Set(groups.keys());
    for (const [slug, group] of groups) {
        if (slug === undefined || group.length === 1) {
            continue;
        }
        for (const emotion of group) {
            let alias = `${slug}-${emotion.id}`;
            while (used.has(alias)) {
                alias += `-${emotion.id}`;
            }
            emotion.slug = alias;
            used.add(alias);
        }
    }
    return emotions;
}

function renderPackage(emotions: Emotion[]) {
    const descriptors = emotions.map(
        ({ id, slug, label }) => `    ${id}: {
        id: ${id},
        slug: ${JSON.stringify(slug)},
        label: ${JSON.stringify(label)},
        get src() {
            return import("./assets/${id}.png");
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
    format: "png";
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

// Stage only changed files. Replacing individual files also works when an
// editor has the dist directory open on Windows.
function stagePackage(textureDir: string, emotions: Emotion[]) {
    const staged = join(workDir, "next");
    const backup = join(workDir, "previous");
    mkdirSync(join(staged, "assets"), { recursive: true });
    mkdirSync(join(backup, "assets"), { recursive: true });
    mkdirSync(join(dist, "assets"), { recursive: true });

    const changed: string[] = [];
    function stage(name: string, data: Buffer) {
        const current = join(dist, name);
        if (existsSync(current) && readFileSync(current).equals(data)) {
            return;
        }
        writeFileSync(join(staged, name), data);
        changed.push(name);
    }

    const assets = new Set<string>();
    for (const { id, icon } of emotions) {
        const bytes = readFileSync(join(textureDir, `${icon}.png`));
        if (
            !bytes.subarray(0, 8).equals(pngSignature) ||
            bytes.subarray(-8, -4).toString("latin1") !== "IEND"
        ) {
            throw new Error(`Invalid or truncated PNG: ${icon}.png`);
        }
        const file = `${id}.png`;
        assets.add(file);
        stage(join("assets", file), bytes);
    }
    const updated = changed.length;
    const { js, dts } = renderPackage(emotions);
    stage("index.js", Buffer.from(js));
    stage("index.d.ts", Buffer.from(dts));

    // Old generated assets and the previous URL manifest have no staged replacement.
    for (const file of readdirSync(join(dist, "assets"))) {
        if (/^\d+\.(png|jpe?g|webp|gif)$/i.test(file) && !assets.has(file)) {
            changed.push(join("assets", file));
        }
    }
    if (existsSync(join(dist, ".sources.json"))) {
        changed.push(".sources.json");
    }

    return { changed, updated };
}

async function build(textureDir: string) {
    const files = new Set(
        readdirSync(textureDir, { withFileTypes: true })
            .filter(
                (file) =>
                    file.isFile() && /^UI_EmotionIcon\d+\.png$/.test(file.name),
            )
            .map((file) => file.name.slice(0, -4)),
    );
    if (files.size === 0) {
        throw new Error(
            `No UI_EmotionIcon<number>.png files found in ${textureDir}.`,
        );
    }

    const selection = await readSelection();
    const [configs, textMap] = await Promise.all([
        readGameData<EmotionConfig[]>(
            textureDir,
            "ExcelBinOutput/EmojiDataExcelConfigData.json",
        ),
        readGameData<Record<string, string>>(
            textureDir,
            "TextMap/TextMap_MediumEN.json",
        ),
    ]);
    const emotions = resolveEmotions(files, configs, textMap, selection);

    mkdirSync(workDir);
    const applied: string[] = [];
    let cleanUp = true;
    try {
        const { changed, updated } = stagePackage(textureDir, emotions);
        for (const name of changed) {
            const target = join(dist, name);
            if (existsSync(target)) {
                renameSync(target, join(workDir, "previous", name));
            }
            applied.push(name);
            const next = join(workDir, "next", name);
            if (existsSync(next)) {
                renameSync(next, target);
            }
        }
        console.log(
            `Built ${emotions.length} emotions (${emotions.length - updated} reused, ${updated} copied).`,
        );
    } catch (error) {
        // Keep the backup if restoring the last successful build also fails.
        cleanUp = false;
        for (const name of applied.reverse()) {
            const previous = join(workDir, "previous", name);
            const target = join(dist, name);
            if (existsSync(previous)) {
                renameSync(previous, target);
            } else {
                rmSync(target, { force: true });
            }
        }
        cleanUp = true;
        throw error;
    } finally {
        if (cleanUp) {
            rmSync(workDir, { recursive: true, force: true });
        }
    }
}

const args = process.argv.slice(2);
if (args.length > 1) {
    throw new Error("Usage: bun run build [Texture2D-directory]");
}
const textureDir =
    args[0] ?? process.env.GENSHIN_TEXTURE_DIR ?? join(root, "Texture2D");
await build(resolve(textureDir));
