// Package metadata. The version lives in five places that must agree:
// package.json, package-lock.json (root + root package), src-tauri/Cargo.toml,
// src-tauri/Cargo.lock and src-tauri/tauri.conf.json. The last one feeds the
// executable's version resource (FileVersion / ProductVersion in the Windows
// PE) and must be a literal for this project: tauri-build only writes the
// resource when the config carries a version, and the documented
// "path to a package.json" form is resolved by the Tauri CLI - which this
// project does not use (the gate builds with cargo directly).
//
//   node tools/version.mjs             check every place (+ the built exe)
//   node tools/version.mjs bump x.y.z  move every place at once
//
// The gate runs the check (`11-package-metadata`), so a bump that misses a
// file fails the build instead of shipping an executable that reports an
// old version.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generateCredits } from "./gen-credits.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (rel) => readFileSync(join(root, rel), "utf8");
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

/** Every place the version lives: file label -> version found. */
export function versions() {
  const lock = JSON.parse(read("package-lock.json"));
  const cargoToml = read("src-tauri/Cargo.toml");
  const cargoLock = read("src-tauri/Cargo.lock");
  return {
    "package.json": JSON.parse(read("package.json")).version,
    "package-lock.json": lock.version,
    "package-lock.json [\"\"]": lock.packages?.[""]?.version,
    // the first `version =` in Cargo.toml is the [package] version
    "src-tauri/Cargo.toml": /^version\s*=\s*"([^"]+)"/m.exec(cargoToml)?.[1],
    "src-tauri/Cargo.lock": /name = "mermaid-editor"\r?\nversion = "([^"]+)"/.exec(cargoLock)?.[1],
    "src-tauri/tauri.conf.json": JSON.parse(read("src-tauri/tauri.conf.json")).version,
  };
}

/** Places whose version differs from package.json, as readable lines. */
export function versionMismatches() {
  const all = versions();
  const want = all["package.json"];
  if (!SEMVER.test(want ?? "")) return [`package.json: "${want}" is not a semver version`];
  return Object.entries(all)
    .filter(([, got]) => got !== want)
    .map(([where, got]) => `${where}: ${got} (package.json: ${want})`);
}

/** The executable's version resource - a Windows PE property; null on
 *  other platforms (no such resource) or when the file is missing. */
export function exeMetadata(exePath) {
  if (process.platform !== "win32" || !existsSync(exePath)) return null;
  const literal = exePath.replace(/'/g, "''");
  const ps =
    `(Get-Item -LiteralPath '${literal}').VersionInfo | ` +
    "Select-Object FileVersion, ProductVersion, CompanyName, LegalCopyright | ConvertTo-Json -Compress";
  const out = execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], {
    encoding: "utf8",
  }).trim();
  if (!out) return {};
  return JSON.parse(out);
}

/**
 * The gate's check: every place agrees, and the built executable (Windows)
 * carries that version and the configured publisher. null = fine.
 */
export function packageMetadataCheck(exePath = join(root, "src-tauri", "target", "release", "MermaidEditor.exe")) {
  const mismatches = versionMismatches();
  if (mismatches.length > 0) return `version out of sync - run: node tools/version.mjs bump <x.y.z> (${mismatches.join("; ")})`;
  if (process.platform !== "win32") return null;
  const meta = exeMetadata(exePath);
  if (!meta) return `${exePath} not found - build it before checking its metadata`;
  const version = versions()["package.json"];
  const publisher = JSON.parse(read("src-tauri/tauri.conf.json")).bundle?.publisher;
  const wrong = [];
  if (meta.FileVersion !== version) wrong.push(`FileVersion ${meta.FileVersion}`);
  if (meta.ProductVersion !== version) wrong.push(`ProductVersion ${meta.ProductVersion}`);
  if (publisher && meta.CompanyName !== publisher) wrong.push(`CompanyName ${meta.CompanyName} (publisher: ${publisher})`);
  return wrong.length === 0 ? null : `executable metadata differs from the package (${version}): ${wrong.join(", ")}`;
}

/** Replace the first `version = "..."` (Cargo.toml) / the root JSON version. */
function setJsonVersion(rel, pick) {
  const path = join(root, rel);
  const json = JSON.parse(readFileSync(path, "utf8"));
  pick(json);
  writeFileSync(path, `${JSON.stringify(json, null, 2)}\n`);
}

/** Move every place to `next`; throws on a non-semver or on a downgrade. */
export function bumpVersion(next) {
  if (!SEMVER.test(next ?? "")) throw new Error(`"${next}" is not a semver version (x.y.z)`);
  const current = versions()["package.json"];
  const key = (v) => v.split(/[.-]/).map(Number);
  const [a, b] = [key(current), key(next)];
  for (let i = 0; i < 3; i += 1) {
    if ((b[i] ?? 0) > (a[i] ?? 0)) break;
    if ((b[i] ?? 0) < (a[i] ?? 0)) throw new Error(`${next} is older than the current ${current}`);
  }
  setJsonVersion("package.json", (pkg) => {
    pkg.version = next;
  });
  setJsonVersion("package-lock.json", (lock) => {
    lock.version = next;
    if (lock.packages?.[""]) lock.packages[""].version = next;
  });
  setJsonVersion("src-tauri/tauri.conf.json", (cfg) => {
    cfg.version = next;
  });
  const tomlPath = join(root, "src-tauri", "Cargo.toml");
  writeFileSync(
    tomlPath,
    readFileSync(tomlPath, "utf8").replace(/^(version\s*=\s*)"[^"]+"/m, `$1"${next}"`),
  );
  // Cargo.lock follows the manifest: metadata re-resolves (offline, same deps)
  // and rewrites the root package's version.
  execFileSync("cargo", ["metadata", "--offline", "--format-version", "1", "--manifest-path", join(root, "src-tauri", "Cargo.toml")], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  writeFileSync(join(root, "src-tauri", "credits.txt"), generateCredits());
  return versions();
}

const script = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === script) {
  const [verb, arg] = process.argv.slice(2);
  if (verb === "bump") {
    const moved = bumpVersion(arg);
    for (const [where, v] of Object.entries(moved)) console.log(`${where.padEnd(28)} ${v}`);
  }
  const error = packageMetadataCheck();
  for (const [where, v] of Object.entries(versions())) console.log(`${where.padEnd(28)} ${v}`);
  if (process.platform === "win32") {
    const meta = exeMetadata(join(root, "src-tauri", "target", "release", "MermaidEditor.exe"));
    console.log(`exe FileVersion/ProductVersion    ${meta?.FileVersion ?? "-"} / ${meta?.ProductVersion ?? "-"}  CompanyName ${meta?.CompanyName ?? "-"}`);
  }
  if (error) {
    console.log(`FAIL  ${error}`);
    process.exit(1);
  }
  console.log("package metadata in sync");
}
