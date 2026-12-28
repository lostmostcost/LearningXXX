// Stand-in for the official CLI in tests: answers `--version` and `auth status`
// in the shape Claude Code 2.1.316 gave on 2026-11-01. Synthetic data only.
const argv = process.argv.slice(2);
const scenario = process.env.FAKE_SCENARIO ?? "ok";

if (argv[0] === "--version") {
  process.stdout.write(`${process.env.FAKE_VERSION ?? "2.1.316"} (Claude Code)\n`);
  process.exit(0);
}
if (argv[0] === "auth" && argv[1] === "status") {
  process.stdout.write(JSON.stringify({
    loggedIn: scenario !== "logged_out",
    authMethod: scenario === "api_key_auth" ? "apiKey" : "claude.ai",
    apiProvider: "firstParty",
    subscriptionType: "pro",
    email: "someone@example.test",
    orgId: "org-synthetic",
  }));
  process.exit(0);
}
// The app sends no other request.
process.exit(3);
