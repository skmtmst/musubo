import { describe, expect, it } from 'vitest'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { registerAllTools } from '../src/tools/index.js'

describe('MCP input validation', () => {
  it('preserves defaults, unknown-key stripping, and rejection over the protocol', async () => {
    const server = new McpServer({ name: 'validation', version: '1' })
    const registrations = {
      tool: (name: string, description: string, shape: Parameters<McpServer['tool']>[2]) => {
        server.tool(name, description, shape, async (args: unknown) => ({
          content: [{ type: 'text' as const, text: JSON.stringify(args) }],
        }))
      },
    }
    registerAllTools(registrations as unknown as McpServer)
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'validation', version: '1' })
    try {
      await server.connect(serverTransport)
      await client.connect(clientTransport)
      expect((await client.listTools()).tools).toHaveLength(29)
      const valid = await client.callTool({ name: 'list_friends', arguments: { extra: true } })
      expect(valid.isError).not.toBe(true)
      expect(valid.content).toEqual([{ type: 'text', text: JSON.stringify({ limit: 20, offset: 0 }) }])
      for (const [name, args] of [
        ['list_friends', { limit: '3' }],
        ['send_message', { content: 'hello' }],
        ['send_message', { friendId: 'test', content: 'hello', messageType: 'invalid' }],
        ['manage_ad_platforms', { action: 'create', config: 'invalid' }],
      ] as const) {
        expect((await client.callTool({ name, arguments: args })).isError).toBe(true)
      }
      const record = await client.callTool({ name: 'manage_ad_platforms', arguments: { action: 'create', config: { pixel_id: 'test', nested: { enabled: true } } } })
      expect(record.isError).not.toBe(true)
    } finally {
      await client.close()
      await server.close()
    }
  })
})
