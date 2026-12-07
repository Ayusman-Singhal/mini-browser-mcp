# Firefox Add-ons (AMO) listing

## Name

Mini Browser MCP

## Summary (at most 250 characters)

Let any AI agent on your computer (Claude Code, Codex, OpenCode, Gemini CLI...) use your own Firefox or Zen, in
its own tab group, with guard rails: agent tabs only, your yes before acting on a new site, a Stop button.

## Description

Use the description from [chrome-web-store.md](chrome-web-store.md), and add:

In Firefox and Zen, extensions have no DevTools protocol, so mouse, keyboard and drag input are sent to the page
as events, and screenshots use tabs.captureTab. Tab groups need Firefox 138 or later; older versions open agent
tabs in a separate window.

## Categories

Developer Tools; Privacy & Security is **not** a fit (it is an automation tool).

## Data collection (manifest: data_collection_permissions)

`websiteContent` and `browsingActivity`, required: the extension reads the content and URL of the agent's own
tabs and passes them to the local server the user runs. Nothing goes to the developers or third parties.

## Notes for reviewers

- The extension talks only to ws://127.0.0.1:8765-8774, the user's own Mini Browser MCP server
  (https://www.npmjs.com/package/mini-browser-mcp).
- No code is minified, bundled or downloaded: the package is the source (`bg/*.js`, `popup.*`).
- To try it: `npx -y mini-browser-mcp` as an MCP server in any MCP client, then ask the agent to open a page.
- Privacy policy: https://github.com/Ayusman-Singhal/mini-browser-mcp/blob/main/PRIVACY.md
