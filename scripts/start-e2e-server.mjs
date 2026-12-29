import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const rootDir = process.cwd();
const standaloneDir = path.join(rootDir, ".next", "standalone");
const standaloneServerPath = path.join(standaloneDir, "server.js");

if (!fs.existsSync(standaloneServerPath)) {
  console.error(
    "[CoreCapital E2E] Missing .next/standalone/server.js. Run `npm run build` before running E2E tests."
  );
  process.exit(1);
}

const publicSrc = path.join(rootDir, "public");
const publicDest = path.join(standaloneDir, "public");
if (fs.existsSync(publicSrc)) {
  fs.cpSync(publicSrc, publicDest, { recursive: true, force: true });
}

const staticSrc = path.join(rootDir, ".next", "static");
const staticDest = path.join(standaloneDir, ".next", "static");
if (fs.existsSync(staticSrc)) {
  fs.mkdirSync(path.dirname(staticDest), { recursive: true });
  fs.cpSync(staticSrc, staticDest, { recursive: true, force: true });
}

const migrationsSrc = path.join(rootDir, "src", "db", "migrations");
const migrationsDest = path.join(standaloneDir, "src", "db", "migrations");
if (fs.existsSync(migrationsSrc)) {
  fs.mkdirSync(path.dirname(migrationsDest), { recursive: true });
  fs.cpSync(migrationsSrc, migrationsDest, { recursive: true, force: true });
}

process.env.NODE_ENV = "production";
process.env.PORT = process.env.PORT || "4101";
process.env.HOSTNAME = "127.0.0.1";
process.env.CORECAPITAL_USE_IN_MEMORY = "true";
process.env.NEXT_TELEMETRY_DISABLED = "1";

process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));

process.chdir(standaloneDir);
await import(pathToFileURL(standaloneServerPath).href);
