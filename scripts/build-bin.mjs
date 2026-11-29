import { chmod, rm } from "node:fs/promises";

if (process.argv[2] === "clean") {
  await rm(new URL("../build/", import.meta.url), { recursive: true, force: true });
} else {
  await chmod(new URL("../build/index.js", import.meta.url), 0o755);
}
