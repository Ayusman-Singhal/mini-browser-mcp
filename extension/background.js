// Mini Browser MCP extension: entry point of the Chrome service worker.
// The code lives in bg/ as plain scripts that share one global scope. Firefox and Zen load the same
// files from "background.scripts" in the manifest; build.py checks that both lists match.
importScripts(
  'bg/core.js',
  'bg/tabs.js',
  'bg/activity.js',
  'bg/sites.js',
  'bg/capture.js',
  'bg/helpers.js',
  'bg/input.js',
  'bg/gif.js',
  'bg/commands.js',
  'bg/page.js',
  'bg/start.js',
);
