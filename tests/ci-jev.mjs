// Keep the two loopback builds in one process, separate from the concurrent
// release-binary tests. Compiling synchronously there would block their stubs.
import "./jev.mjs";
import "./jev-adapters.mjs";
import "./jev-policy.mjs";

if (process.env.BW_JEV_BROWSER === "1") await import("./jev-browser.mjs");
