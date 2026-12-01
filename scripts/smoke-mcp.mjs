import path from "node:path"

import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"

const env = { ...process.env }
if (process.argv[2]) env.VOICE_AGENT_INPUT = process.argv[2]
if (process.env.LANG === undefined || process.env.LANG.trim() === "") env.LANG = "es_ES.UTF-8"

const client = new Client({ name: "smoke", version: "0.0.0" })
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [path.join(import.meta.dirname, "..", "dist", "mcp.js")],
    env,
    stderr: "inherit",
  }),
)

const { tools } = await client.listTools()
console.log("tools:", tools.map((tool) => tool.name).join(", "))

const text = (result) => JSON.parse(result.content[0].text)

if (process.argv[2]) {
  const dictated = await client.callTool({ name: "voice_dictate", arguments: { maxSeconds: 10 } })
  console.log("dictate:", JSON.stringify(text(dictated), null, 1))
}

const spoken = await client.callTool({
  name: "voice_speak",
  arguments: { text: "Esto es una prueba del servidor M C P." },
})
console.log("speak:", text(spoken).playing, text(spoken).voice?.id, text(spoken).durationMs)

const stopped = await client.callTool({ name: "voice_stop", arguments: {} })
console.log("stop:", JSON.stringify(text(stopped)))

const doctor = await client.callTool({ name: "voice_doctor", arguments: {} })
console.log(
  "doctor:",
  text(doctor).ok,
  text(doctor).dictation.binaryInstalled,
  text(doctor).dictation.modelInstalled,
)

await client.close()
