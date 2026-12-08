# Chrome Web Store and Edge Add-ons listing

## Name

Mini Browser MCP

## Summary (at most 132 characters)

Let any AI agent (Claude Code, Codex, OpenCode, Gemini CLI...) use your own browser, in its own tab group, with guard rails.

## Category

Developer Tools

## Description

Mini Browser MCP lets an AI agent on your computer use your own browser, with your logins, the way
Claude in Chrome does for Claude, but for every MCP client and every model: Claude Code, Codex, OpenCode,
Gemini CLI, Kimi CLI, Cursor, VS Code, Zed, Cline and others.

How it works: the agent starts the Mini Browser MCP server (npx -y mini-browser-mcp) on your computer. This
extension connects to that server on 127.0.0.1 only, and carries out the agent's requests in the agent's own tabs.

What you see:
• Each agent works in its own colored tab group in your window, named after the agent.
• While it works, its tab shows a glowing border, a "Codex is working here" banner with a Stop button, and a
  cursor with the current action.
• The first time an agent wants to click or type on a site, the tab asks you: Allow, Always allow or Block.
• Drag a tab into an agent's group to share it; drag it out to take it back.
• Ask the agent to record its steps as a GIF.

Guard rails, enforced by the extension whatever the model does:
• The agent sees and uses only its own tabs. Your other tabs are never read or changed.
• Submitting forms, paying, deleting, uploading and running scripts need your explicit yes.
• Password fields are never typed into or read. CAPTCHAs make the agent stop and ask you.
• Stop halts an agent at once.

Nothing is sent anywhere except to the server on your own computer. No analytics, no remote code.
Source code: https://github.com/Ayusman-Singhal/mini-browser-mcp

## Single purpose

Lets an AI agent that the user runs on their own computer read and operate web pages in the agent's own
browser tabs, through a local server on 127.0.0.1.

## Permission justifications

- **tabs:** open, list, switch and close the agent's own tabs, and read their URL and title.
- **tabGroups:** put each agent's tabs in a named tab group, so the user sees which tabs an agent uses and can
  share a tab by dragging it into the group.
- **scripting:** read the page (text, links, buttons, form fields) and act on it (click, type) in the agent's
  tabs, and draw the "agent is working here" banner and the site permission prompt.
- **debugger:** real mouse and keyboard input, screenshots of background tabs, file uploads and the page's
  accessibility tree, in the agent's tabs only. Attached only for the duration of one action.
- **webRequest:** show the agent the network requests of its own tabs, for debugging web apps. Read only;
  nothing is blocked or changed, and requests from other tabs are dropped on arrival.
- **webNavigation:** know when a page in an agent tab loads, to keep the banner and console capture in place.
- **storage:** remember the agent tabs, the sites the user allowed and the user's settings.
- **alarms:** reconnect to the local server after the browser suspends the extension.
- **Host permission (all sites):** the agent may need any website the user asks it to use. The extension
  acts only in the agent's own tabs, and asks the user before acting on each new site.

## Remote code

No. All code is in the package. The extension connects only to ws://127.0.0.1 (the local server).

## Data usage

- Collects: website content and web history (URL and title) **of the agent's tabs only**, passed to the local
  server on the user's computer at the user's agent's request.
- Not sold, not transferred to third parties by the extension, not used for anything else, not used for
  creditworthiness or lending.

## Privacy policy

https://github.com/Ayusman-Singhal/mini-browser-mcp/blob/main/PRIVACY.md
