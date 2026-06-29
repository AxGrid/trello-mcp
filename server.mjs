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
  setCustomField,
  attachFile,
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
      "Find cards on a board, optionally filtered by a custom field value, list name, and/or label. This is the main tool: e.g. fieldName='AI Ready', value='Claude kiosk'. Use `values` to match ANY of several values at once, e.g. ['Claude kiosk','Claude Module'] to pull the whole queue, or ['Need response'] to see what's waiting on a human. Matching is case-insensitive (exact first, then substring). Omit value/values to match cards where the field is simply set.",
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Board id, shortLink, URL, or unique name." },
        fieldName: { type: "string", description: "Custom field name to filter by, e.g. 'AI Ready'." },
        value: { type: "string", description: "A single desired value of the custom field, e.g. 'Claude kiosk'." },
        values: {
          type: "array",
          items: { type: "string" },
          description: "Several values; a card matches if it has ANY of them (combined with `value`).",
        },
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
    description: "Post a comment to a card (useful for asking a clarifying question or logging progress while solving a task).",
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
  {
    name: "set_custom_field",
    description:
      "Set (or clear) a custom field on a card — e.g. mark a task done by setting AI Ready to 'Done'. For list-type fields the value is matched to an existing option; pass createOption:true to add a new option. Leave value empty to clear the field.",
    inputSchema: {
      type: "object",
      properties: {
        card: { type: "string", description: "Card id, shortLink, or URL." },
        field: { type: "string", description: "Custom field name, e.g. 'AI Ready'." },
        value: { type: "string", description: "Value to set. Empty/omitted clears the field." },
        createOption: {
          type: "boolean",
          description: "For list fields: create the option if it doesn't exist yet (default false).",
        },
      },
      required: ["card", "field"],
      additionalProperties: false,
    },
  },
  {
    name: "attach_file",
    description:
      "Attach a file to a card — a local file by `path`, or a remote file by `url`. Handy for posting a result file when finishing a task.",
    inputSchema: {
      type: "object",
      properties: {
        card: { type: "string", description: "Card id, shortLink, or URL." },
        path: { type: "string", description: "Absolute path to a local file to upload." },
        url: { type: "string", description: "URL of a remote file to attach (instead of path)." },
        name: { type: "string", description: "Optional display name for the attachment." },
        mimeType: { type: "string", description: "Optional MIME type for an uploaded local file." },
      },
      required: ["card"],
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
      case "set_custom_field":
        result = await setCustomField(a.card, a.field, a.value, { createOption: a.createOption });
        break;
      case "attach_file":
        result = await attachFile(a.card, { path: a.path, url: a.url, name: a.name, mimeType: a.mimeType });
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
