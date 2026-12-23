import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sourceRoot = path.resolve(__dirname, "..");
const targetRoot = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(sourceRoot, "..", "Patchbay");

const SKIP_WALK_DIRS = new Set([".git", "node_modules", "dist"]);
const PRESERVE_ROOT_ENTRIES = new Set([".git", "node_modules", "dist", "package-lock.json"]);

const OMITTED_FILES = new Set([
  "packages/server/src/master-router.ts",
  "packages/extension/src/sidepanel/components/RouterTab.tsx",
  "packages/extension/src/sidepanel/lib/router-selection.ts",
  "scripts/sync-core.mjs",
  "docs/README.public.md",
  "docs/index.html",
  "README.md",
  "package-lock.json",
]);

const TEXT_EXTS = new Set([".ts", ".tsx", ".js", ".mjs", ".css", ".html", ".md", ".cmd", ".yml", ".yaml"]);

function toPosix(relPath) {
  return relPath.split(path.sep).join("/");
}

function stripMasterRouterMarkers(content, relPosix) {
  const lines = content.split(/\r?\n/);
  const out = [];
  let state = null; // null | "slash" | "jsx"

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    if (state === null) {
      if (trimmed === "// @mr-only:start") {
        state = "slash";
        continue;
      }
      if (trimmed === "{/* @mr-only:start */}") {
        state = "jsx";
        continue;
      }
      if (trimmed === "// @mr-only:end" || trimmed === "{/* @mr-only:end */}") {
        throw new Error(`Stray end marker in ${relPosix}:${i + 1}`);
      }
      const slashCore = line.match(/^(\s*)\/\/ @mr-core:\s?(.*)$/);
      if (slashCore) {
        out.push(`${slashCore[1]}${slashCore[2]}`);
        continue;
      }
      const jsxCore = line.match(/^(\s*)\{\/\* @mr-core:\s?(.*?)\s*\*\/\}$/);
      if (jsxCore) {
        out.push(`${jsxCore[1]}${jsxCore[2]}`);
        continue;
      }
      out.push(line);
    } else if (state === "slash") {
      if (trimmed === "// @mr-only:end") {
        state = null;
      }
    } else if (state === "jsx") {
      if (trimmed === "{/* @mr-only:end */}") {
        state = null;
      }
    }
  }

  if (state !== null) {
    throw new Error(`Unclosed @mr-only:start (${state}) in ${relPosix}`);
  }

  return out.join("\n");
}

function collectSourceFiles(dir, relBase = "", out = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const rel = relBase ? path.join(relBase, entry.name) : entry.name;
    const relPosix = toPosix(rel);
    if (entry.isDirectory()) {
      if (SKIP_WALK_DIRS.has(entry.name)) continue;
      collectSourceFiles(path.join(dir, entry.name), rel, out);
    } else if (entry.isFile()) {
      if (entry.name.endsWith(".tsbuildinfo")) continue;
      out.push(relPosix);
    }
  }
  return out;
}

function pruneStaleTarget(dir, expectedFiles, relBase = "") {
  if (!fs.existsSync(dir)) return 0;
  let removed = 0;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const rel = relBase ? path.join(relBase, entry.name) : entry.name;
    const relPosix = toPosix(rel);
    const full = path.join(dir, entry.name);

    if (relBase === "" && PRESERVE_ROOT_ENTRIES.has(entry.name)) continue;
    if (entry.isDirectory()) {
      if (SKIP_WALK_DIRS.has(entry.name)) continue;
      removed += pruneStaleTarget(full, expectedFiles, rel);
      if (fs.readdirSync(full).length === 0) {
        fs.rmdirSync(full);
      }
    } else if (entry.isFile()) {
      if (entry.name.endsWith(".tsbuildinfo")) continue;
      if (!expectedFiles.has(relPosix)) {
        fs.unlinkSync(full);
        removed += 1;
      }
    }
  }
  return removed;
}

fs.mkdirSync(targetRoot, { recursive: true });
const sourceFiles = collectSourceFiles(sourceRoot);
const emitted = new Set();
let omittedCount = 0;

for (const relPosix of sourceFiles) {
  if (OMITTED_FILES.has(relPosix)) {
    omittedCount += 1;
    continue;
  }

  const srcFile = path.join(sourceRoot, relPosix);
  const dstFile = path.join(targetRoot, relPosix);
  fs.mkdirSync(path.dirname(dstFile), { recursive: true });

  if (relPosix === "package.json") {
    const pkg = JSON.parse(fs.readFileSync(srcFile, "utf8"));
    if (pkg.scripts && typeof pkg.scripts === "object") {
      delete pkg.scripts["sync:core"];
    }
    pkg.description = "Side Panel IDE e servidor MCP local para usar direto no gemini.google.com sem API key.";
    fs.writeFileSync(dstFile, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
  } else if (relPosix === "packages/extension/public/manifest.json") {
    const manifest = JSON.parse(fs.readFileSync(srcFile, "utf8"));
    manifest.description = "Side Panel IDE e acesso local via MCP direto no gemini.google.com sem API key.";
    fs.writeFileSync(dstFile, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  } else if (TEXT_EXTS.has(path.extname(relPosix))) {
    const raw = fs.readFileSync(srcFile, "utf8");
    const stripped = stripMasterRouterMarkers(raw, relPosix);
    fs.writeFileSync(dstFile, stripped, "utf8");
  } else {
    fs.copyFileSync(srcFile, dstFile);
  }
  emitted.add(relPosix);
}

const publicReadmeSrc = path.join(sourceRoot, "docs", "README.public.md");
if (!fs.existsSync(publicReadmeSrc)) {
  throw new Error(`Missing public README template at ${publicReadmeSrc}`);
}
fs.copyFileSync(publicReadmeSrc, path.join(targetRoot, "README.md"));
emitted.add("README.md");

const removedCount = pruneStaleTarget(targetRoot, emitted);
console.log(
  `sync-core done -> ${targetRoot} | synced=${emitted.size} omitted=${omittedCount} removed=${removedCount}`,
);
