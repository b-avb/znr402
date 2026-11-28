import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const pkgRoot = path.resolve(__dirname, "..");

const srcZnrJson = path.join(pkgRoot, "src/idl/znr402.json");
const srcLegacyJson = path.join(pkgRoot, "src/idl/aegis402.json");
const distIdlDir = path.join(pkgRoot, "dist/idl");
const distZnrJson = path.join(distIdlDir, "znr402.json");
const distLegacyJson = path.join(distIdlDir, "aegis402.json");
const distCli = path.join(pkgRoot, "dist/cli.js");

fs.mkdirSync(distIdlDir, { recursive: true });
const sourcePath = fs.existsSync(srcZnrJson) ? srcZnrJson : srcLegacyJson;
if (fs.existsSync(sourcePath)) {
  fs.copyFileSync(sourcePath, distZnrJson);
  fs.copyFileSync(sourcePath, distLegacyJson);
}
if (fs.existsSync(distCli)) {
  fs.chmodSync(distCli, 0o755);
}
