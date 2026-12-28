# Device MCP: a working vision

**Status: exploratory and non-binding.** I’m still figuring out what I want this project to become. These notes capture how I got here and what I’m curious about. The direction can change.

## How it grew

I started with a simple goal: I wanted any agent I used to be able to access my machine. Then I wanted it to work across all my devices.

I already had MCP servers running on those devices, so I started asking agents to use them too. That led to bringing the tools from those servers together behind one MCP endpoint.

Along the way I became a fan of Code Mode. I ended up exposing everything through a single `codemode` tool. An agent can discover what’s available, call tools on different devices, and use the result of one call to decide what to do next, all in one program.

## An idea I’m exploring

What if Device MCP grew into a **portable agent harness over MCP**?

When I switch agents or clients, I’d like to take my working environment with me. My devices, the MCP servers I’ve set up on them, and the way I combine their tools through Code Mode are a starting point.

I’m curious how far that can go. For example, could an agent start a long-running task on one of my devices, leave it running in the background, and find out when it finishes? Could I pick up the result from a different client?

Some of that depends on what MCP can express. Some depends on which parts of the protocol and extensions each client implements. Even if a client can start a task, it might have no way to receive an event when the task finishes.

I’m still exploring what should work across any MCP client, what richer clients could support, and where a separate interface would help.
