import pkg from "../../package.json" with { type: "json" };
import { hostDirOf, launchApp, startRelay } from "./relay.ts";
import { defaultUserData } from "./wire.ts";

/** `mcp-relay.cjs [--profile=<userData>]`. A named profile is a test app that is already running. */
const profile = process.argv.find((a) => a.startsWith("--profile="))?.slice("--profile=".length);
process.stdout.on("error", () => process.exit(0));
startRelay({
  input: process.stdin, output: process.stdout, userData: profile ?? defaultUserData(), version: pkg.version,
  launch: profile ? undefined : () => launchApp(process.execPath, hostDirOf(__filename)),
});
