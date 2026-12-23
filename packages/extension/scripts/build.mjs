import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";
import { build as viteBuild } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "..");

async function main() {
  // 1. Generate PNG icons for MV3
  execFileSync(process.execPath, [path.join(__dirname, "gen-icons.mjs")], {
    cwd: pkgRoot,
    stdio: "inherit",
  });

  // 2. Build Side Panel React UI via Vite
  await viteBuild({
    configFile: path.join(pkgRoot, "vite.config.ts"),
    root: pkgRoot,
  });

  // 3. Bundle MV3 background service worker (ESM)
  await esbuild.build({
    entryPoints: [path.join(pkgRoot, "src", "background", "index.ts")],
    outfile: path.join(pkgRoot, "dist", "background.js"),
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "chrome120",
    sourcemap: false,
    logLevel: "info",
  });

  // 4. Bundle content script (classic IIFE, zero import/export)
  await esbuild.build({
    entryPoints: [path.join(pkgRoot, "src", "content", "index.ts")],
    outfile: path.join(pkgRoot, "dist", "content.js"),
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "chrome120",
    sourcemap: false,
    logLevel: "info",
  });
}

main().catch((err) => {
  console.error("Extension build failed:", err);
  process.exit(1);
});
