#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  listBoards,
  listCustomFields,
  findCards,
  getCard,
  addComment,
} from "./trello.mjs";

const TOOLS = [
  {
    name: "list_boards",
    description:
      "List all Trello boards you can access. Returns compact {id, name, shortLink, url} — use this instead of dumping full board JSON.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_custom_fields",
    description:
      "List the custom fields defined on a board, including the allowed options for list-type fields. Use this to discover field names and values before calling find_cards.",
    inputSchema: {
      type: "object",
      properties: {
        board: {
          type: "string",
          description: "Board id, 8-char shortLink, board URL, or (unique) name.",
        },
      },
      required: ["board"],
      additionalProperties: false,
    },
  },
  {
    name: "find_cards",
    description:
      "Find cards on a board, optionally filtered by a custom field value, list name, and/or label. This is the main tool: e.g. fieldName='AI Ready', value='Claude kiosk'. Matching is case-insensitive (exact first, then substring). Omit `value` to match cards where the field is simply set.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board id, shortLink, URL, or unique name." },
        fieldName: { type: "string", description: "Custom field name to filter by, e.g. 'AI Ready'." },
        value: { type: "string", description: "Desired value of the custom field, e.g. 'Claude kiosk'." },
        listName: { type: "string", description: "Optional: only cards whose list name contains this." },
        label: { type: "string", description: "Optional: only cards with this label name or color." },
      },
      required: ["board"],
      additionalProperties: false,
    },
  },
  {
    name: "get_card",
    description:
      "Get the full content of one card: description, custom field values, checklists, attachments, comments, members, due date.",
    inputSchema: {
      type: "object",
      properties: {
        card: { type: "string", description: "Card id, 8-char shortLink, or card URL." },
      },
      required: ["card"],
      additionalProperties: false,
    },
  },
  {
    name: "add_comment",
    description: "Post a comment to a card (useful for logging progress while solving a task).",
    inputSchema: {
      type: "object",
      properties: {
        card: { type: "string", description: "Card id, shortLink, or URL." },
        text: { type: "string", description: "Comment body (Markdown supported)." },
      },
      required: ["card", "text"],
      additionalProperties: false,
    },
  },
];

const server = new Server(
  { name: "trello-cf", version: "1.0.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: a = {} } = req.params;
  try {
    let result;
    switch (name) {
      case "list_boards":
        result = await listBoards();
        break;
      case "list_custom_fields":
        result = await listCustomFields(a.board);
        break;
      case "find_cards":
        result = await findCards(a);
        break;
      case "get_card":
        result = await getCard(a.card);
        break;
      case "add_comment":
        result = await addComment(a.card, a.text);
        break;
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  } catch (err) {
    return { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
console.error("trello-cf MCP server running on stdio");
