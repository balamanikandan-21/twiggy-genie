/**
 * Loads apps/api/.env (if present) into process.env before anything reads it.
 * Import this first in every entry point. Variables already set in the real
 * environment (Render, CI) win over the file. Tests skip it to stay hermetic.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const envPath = fileURLToPath(new URL("../.env", import.meta.url));
if (!process.env.VITEST && existsSync(envPath)) process.loadEnvFile(envPath);
