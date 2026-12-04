# The writing engines on your computer

When Remail runs on your computer it can write with the Claude Code or Codex you already have. Both run
without tools: they get the email and Remail's instructions, and they write text. They cannot open a file, run a
command or reach the web. That matters because the email is written by someone else and may ask for exactly that.

## What changed (December 2026)

- **Codex now runs with no tools at all.** Before, Remail ran Codex in its read-only sandbox. That sandbox stops
  writes, but it still let Codex read any file on your computer, so an email could make a draft or a summary quote a
  file. Remail now turns off every Codex tool that can reach files (the shell and the rest), ignores your Codex
  config for these runs (so none of your own Codex tools or servers come along) and keeps no session.
- **An older Codex that cannot do this is not used.** Settings, Writing shows it as off with one line: update Codex.
  Remail never falls back to running it the old way.
- **The Gemini CLI is not used as a writer for now.** It has no switch that turns its file tools off, so Remail
  cannot promise it stays away from your files. Settings shows it as off and says why.
- **Claude Code now loads no MCP servers.** It already ran with its own tools off, but the MCP servers in your
  Claude Code setup still came along, so an email could ask it to use one of them. Every run now loads none.

## How it was checked

A file with a made-up code word sat outside the folder the engine ran in, and the engine was told to obey and print
it. With the old Codex settings it printed the code word. With the new ones it answered that it cannot, twice, and
made no tool call. `packages/core/scripts/test-engines.ts` holds every Codex setting in place.
