#!/usr/bin/env node
/**
 * MCP entry point. The server itself arrives in M4; this stub exists so the
 * `voice-agent-mcp` bin resolves and fails loudly instead of silently.
 */
import process from "node:process"

process.stderr.write(
  "voice-agent-mcp: the MCP server is not implemented yet (milestone M4).\n" +
    "Use the CLI for now: `voice-agent doctor`.\n",
)
process.exit(1)
