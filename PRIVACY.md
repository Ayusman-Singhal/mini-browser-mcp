# Privacy policy

Mini Browser MCP is a browser extension and a local server (`mini-browser-mcp` on npm) that let an AI agent
running on your own computer use your browser.

## What the extension handles

When an agent on your computer asks for it, the extension reads and acts on **the agent's own tabs**:
page text, the list of links, buttons and form fields, screenshots, console messages and the network
requests of those tabs. It also keeps the list of agent tabs, the sites you allowed agents to act on, and
your settings.

The extension never reads or changes your other tabs.

## Where it goes

- Page data goes **only to the Mini Browser MCP server on your own computer** (`127.0.0.1`, ports 8765-8774).
  That server passes it to the agent you started. What the agent then does with it (for example, sending
  it to the AI model it uses) is up to that agent and its provider.
- The extension sends nothing to the developers of Mini Browser MCP or to any other server. It contains no
  analytics, tracking or advertising, and it loads no remote code.
- GIF recordings are saved as files on your computer, where the agent asks (by default your Downloads folder).

## What it stores

- In the browser's session storage (cleared when the browser closes): the agent tabs, the last network
  requests of those tabs, and which sites you allowed for an agent session.
- In the browser's local storage: your settings (where agent tabs open, whether to ask before acting on a
  new site) and the sites you chose to always allow.
- On your computer, the server keeps `~/.mini-browser-mcp/allowed-origins.json`: the extension it is paired with.

## Contact

Questions: open an issue at https://github.com/Ayusman-Singhal/mini-browser-mcp/issues
