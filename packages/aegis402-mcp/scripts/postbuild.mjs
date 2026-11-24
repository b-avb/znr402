import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const pkgRoot = path.resolve(__dirname, "..");

const srcJson = path.join(pkgRoot, "src/idl/aegis402.json");
const distIdlDir = path.join(pkgRoot, "dist/idl");
const distJson = path.join(distIdlDir, "aegis402.json");
const distCli = path.join(pkgRoot, "dist/cli.js");

fs.mkdirSync(distIdlDir, { recursive: true });
if (fs.existsSync(srcJson)) {
  fs.copyFileSync(srcJson, distJson);
}
if (fs.existsSync(distCli)) {
  fs.chmodSync(distCli, 0o755);
}
