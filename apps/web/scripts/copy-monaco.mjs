import { cp, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(scriptDir, "..");
const source = path.resolve(appRoot, "node_modules/monaco-editor/min/vs");
const target = path.resolve(appRoot, "public/monaco/vs");

try {
  await stat(target);
} catch {
  await mkdir(path.dirname(target), { recursive: true });
  await cp(source, target, { recursive: true });
  console.log("Copied Monaco assets to public/monaco/vs");
}

