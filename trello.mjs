// Core Trello REST helpers. No MCP / no deps — importable for self-tests.
import { readFile } from "node:fs/promises";
import { basename } from "node:path";

const BASE = "https://api.trello.com/1";

function creds() {
  const key = process.env.TRELLO_API_KEY;
  const token = process.env.TRELLO_TOKEN;
  if (!key || !token) {
    throw new Error("TRELLO_API_KEY / TRELLO_TOKEN are not set in the environment");
  }
  return { key, token };
}

async function trello(path, params = {}, method = "GET", body = null) {
  const { key, token } = creds();
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }
  url.searchParams.set("key", key);
  url.searchParams.set("token", token);
  const opts = { method };
  if (body !== null) {
    opts.headers = { "Content-Type": "application/json" };
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(url, opts);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Trello API ${res.status} ${res.statusText} on ${method} ${path}: ${body.slice(0, 300)}`);
  }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

const norm = (s) => String(s ?? "").trim().toLowerCase();

// Accept full id, 8-char shortLink, or a board/card URL and pull the slug out.
function shortFromUrl(ref, kind /* "b" | "c" */) {
  const m = String(ref).match(new RegExp(`/${kind}/([^/?#]+)`));
  return m ? m[1] : ref;
}

export async function listBoards() {
  const boards = await trello("/members/me/boards", { fields: "name,shortLink,url,closed", filter: "open" });
  return boards.map((b) => ({ id: b.id, name: b.name, shortLink: b.shortLink, url: b.url }));
}

export async function resolveBoard(ref) {
  const boards = await trello("/members/me/boards", { fields: "name,shortLink,url" });
  const wanted = shortFromUrl(ref, "b");
  let b =
    boards.find((x) => x.id === wanted) ||
    boards.find((x) => x.shortLink === wanted) ||
    boards.find((x) => norm(x.name) === norm(ref));
  if (!b) {
    const matches = boards.filter((x) => norm(x.name).includes(norm(ref)));
    if (matches.length === 1) b = matches[0];
    else if (matches.length > 1)
      throw new Error(`Board "${ref}" is ambiguous: ${matches.map((m) => m.name).join(", ")}`);
  }
  if (!b) throw new Error(`Board not found: "${ref}"`);
  return b;
}

export async function getCustomFields(boardId) {
  return trello(`/boards/${boardId}/customFields`);
}

// Human value of one customFieldItem given its field definition.
function cfValue(item, field) {
  if (!item) return null;
  if (field.type === "list") {
    const opt = (field.options || []).find((o) => o.id === item.idValue);
    return opt ? opt.value.text : null;
  }
  const v = item.value || {};
  if (v.checked !== undefined) return v.checked === "true" || v.checked === true;
  return v.text ?? (v.number !== undefined ? Number(v.number) : undefined) ?? v.date ?? null;
}

async function listNameMap(boardId) {
  const lists = await trello(`/boards/${boardId}/lists`, { fields: "name" });
  return Object.fromEntries(lists.map((l) => [l.id, l.name]));
}

// Collapse a card's customFieldItems into { fieldName: value } for set fields only.
function fieldValues(card, fields) {
  const out = {};
  for (const it of card.customFieldItems || []) {
    const f = fields.find((x) => x.id === it.idCustomField);
    if (!f) continue;
    const val = cfValue(it, f);
    if (val !== null && val !== undefined && val !== "") out[f.name] = val;
  }
  return out;
}

/**
 * Find cards on a board, optionally filtered by:
 *  - fieldName (+ optional value): a custom field. value matched case-insensitively
 *    (exact first, then substring). Omit value to match "field is set".
 *  - listName: substring match against the card's list name
 *  - label: substring match against label name or color
 */
export async function findCards({ board, fieldName, value, values, listName, label } = {}) {
  const b = await resolveBoard(board);
  const [fields, lmap, cards] = await Promise.all([
    getCustomFields(b.id),
    listNameMap(b.id),
    trello(`/boards/${b.id}/cards`, {
      customFieldItems: "true",
      fields: "name,idList,shortUrl,idShort,labels",
      filter: "open",
    }),
  ]);

  let field = null;
  let optionIds = null; // for list-type fields, the option ids that match any wanted value
  let wanted = []; // the value(s) we're filtering on (any-match)
  if (fieldName) {
    field =
      fields.find((f) => norm(f.name) === norm(fieldName)) ||
      fields.find((f) => norm(f.name).includes(norm(fieldName)));
    if (!field) {
      const known = fields.map((f) => f.name).join(", ") || "(none)";
      throw new Error(`Custom field "${fieldName}" not found on board "${b.name}". Available: ${known}`);
    }
    wanted = (Array.isArray(values) && values.length ? values : [])
      .concat(value !== undefined && value !== null && value !== "" ? [value] : [])
      .filter((v) => v !== undefined && v !== null && v !== "");
    if (wanted.length && field.type === "list") {
      const opts = field.options || [];
      const ids = new Set();
      for (const want of wanted) {
        let m = opts.filter((o) => norm(o.value.text) === norm(want));
        if (m.length === 0) m = opts.filter((o) => norm(o.value.text).includes(norm(want)));
        m.forEach((o) => ids.add(o.id));
      }
      if (ids.size === 0) {
        const known = opts.map((o) => o.value.text).join(", ") || "(none)";
        throw new Error(`None of [${wanted.join(", ")}] found for field "${field.name}". Options: ${known}`);
      }
      optionIds = ids;
    }
  }

  const matched = cards.filter((c) => {
    if (field) {
      const items = (c.customFieldItems || []).filter((it) => it.idCustomField === field.id);
      if (items.length === 0) return false;
      if (optionIds) {
        if (!items.some((it) => optionIds.has(it.idValue))) return false;
      } else if (wanted.length) {
        // non-list field: stringify and compare against any wanted value
        const hit = items.some((it) => {
          const v = cfValue(it, field);
          return v !== null && wanted.some((w) => norm(v) === norm(w) || norm(v).includes(norm(w)));
        });
        if (!hit) return false;
      }
    }
    if (listName && !norm(lmap[c.idList]).includes(norm(listName))) return false;
    if (label) {
      const ok = (c.labels || []).some(
        (l) => norm(l.name).includes(norm(label)) || norm(l.color) === norm(label)
      );
      if (!ok) return false;
    }
    return true;
  });

  return {
    board: { id: b.id, name: b.name, shortLink: b.shortLink },
    count: matched.length,
    cards: matched.map((c) => ({
      n: c.idShort,
      name: c.name,
      list: lmap[c.idList] || c.idList,
      url: c.shortUrl,
      labels: (c.labels || []).map((l) => l.name || l.color),
      fields: fieldValues(c, fields),
    })),
  };
}

export async function listCustomFields(board) {
  const b = await resolveBoard(board);
  const fields = await getCustomFields(b.id);
  return {
    board: { id: b.id, name: b.name },
    fields: fields.map((f) => ({
      name: f.name,
      type: f.type,
      options: f.type === "list" ? (f.options || []).map((o) => o.value.text) : undefined,
    })),
  };
}

export async function getCard(card) {
  const ref = shortFromUrl(card, "c");
  const c = await trello(`/cards/${ref}`, {
    fields: "name,desc,url,due,dueComplete,idBoard,labels,closed",
    checklists: "all",
    checklist_fields: "name",
    attachments: "true",
    attachment_fields: "name,url",
    actions: "commentCard",
    members: "true",
    member_fields: "fullName",
    customFieldItems: "true",
  });
  const fields = await getCustomFields(c.idBoard).catch(() => []);
  return {
    name: c.name,
    url: c.url,
    due: c.due || null,
    dueComplete: c.dueComplete || false,
    members: (c.members || []).map((m) => m.fullName),
    labels: (c.labels || []).map((l) => l.name || l.color),
    customFields: fieldValues(c, fields),
    description: c.desc || "",
    checklists: (c.checklists || []).map((cl) => ({
      name: cl.name,
      items: (cl.checkItems || []).map((ci) => ({ name: ci.name, done: ci.state === "complete" })),
    })),
    attachments: (c.attachments || []).map((a) => ({ name: a.name, url: a.url })),
    comments: (c.actions || []).map((a) => ({
      by: a.memberCreator?.fullName,
      date: a.date,
      text: a.data?.text,
    })),
  };
}

export async function addComment(card, text) {
  const ref = shortFromUrl(card, "c");
  const r = await trello(`/cards/${ref}/actions/comments`, { text }, "POST");
  return { ok: true, id: r?.id, card: ref };
}

/**
 * Set (or clear) a custom field on a card.
 *  - list field: `value` is matched against option text (exact then substring).
 *    Pass createOption:true to add the option if it doesn't exist yet.
 *  - text/number/date field: `value` is written as-is.
 *  - checkbox field: truthy `value` -> checked.
 *  - empty/null `value` clears the field.
 */
export async function setCustomField(card, fieldName, value, { createOption = false } = {}) {
  const ref = shortFromUrl(card, "c");
  const c = await trello(`/cards/${ref}`, { fields: "idBoard,name" });
  const fields = await getCustomFields(c.idBoard);
  const field =
    fields.find((f) => norm(f.name) === norm(fieldName)) ||
    fields.find((f) => norm(f.name).includes(norm(fieldName)));
  if (!field) {
    const known = fields.map((f) => f.name).join(", ") || "(none)";
    throw new Error(`Custom field "${fieldName}" not found. Available: ${known}`);
  }

  const clearing = value === "" || value === null || value === undefined;
  let body;
  if (field.type === "list") {
    if (clearing) {
      body = { idValue: "" };
    } else {
      let opt =
        (field.options || []).find((o) => norm(o.value.text) === norm(value)) ||
        (field.options || []).find((o) => norm(o.value.text).includes(norm(value)));
      if (!opt) {
        if (!createOption) {
          const known = (field.options || []).map((o) => o.value.text).join(", ") || "(none)";
          throw new Error(
            `Option "${value}" not found for "${field.name}". Existing: ${known}. Pass createOption:true to add it.`
          );
        }
        opt = await trello(`/customFields/${field.id}/options`, {}, "POST", {
          value: { text: String(value) },
          pos: "bottom",
        });
      }
      body = { idValue: opt.id };
    }
  } else if (field.type === "checkbox") {
    body = { value: { checked: clearing ? "false" : (value === true || norm(value) === "true") ? "true" : "false" } };
  } else if (field.type === "number") {
    body = { value: { number: clearing ? "" : String(value) } };
  } else if (field.type === "date") {
    body = { value: { date: clearing ? "" : String(value) } };
  } else {
    body = { value: { text: clearing ? "" : String(value) } };
  }

  await trello(`/card/${ref}/customField/${field.id}/item`, {}, "PUT", body);
  return { ok: true, card: c.name, field: field.name, value: clearing ? null : value };
}

/**
 * Attach a file to a card — either a local file (`path`, multipart upload) or a
 * remote file (`url`). `name` overrides the displayed attachment name. Useful for
 * posting a result file when finishing a task. (Trello caps attachment size by plan.)
 */
export async function attachFile(card, { path, url, name, mimeType } = {}) {
  const ref = shortFromUrl(card, "c");
  const { key, token } = creds();
  const endpoint = new URL(`${BASE}/cards/${ref}/attachments`);
  endpoint.searchParams.set("key", key);
  endpoint.searchParams.set("token", token);

  let res;
  if (url) {
    endpoint.searchParams.set("url", url);
    if (name) endpoint.searchParams.set("name", name);
    res = await fetch(endpoint, { method: "POST" });
  } else if (path) {
    const data = await readFile(path); // throws a clear error if the file is missing
    const form = new FormData();
    form.append("file", new Blob([data], mimeType ? { type: mimeType } : undefined), name || basename(path));
    if (mimeType) form.append("mimeType", mimeType);
    res = await fetch(endpoint, { method: "POST", body: form });
  } else {
    throw new Error("attach_file: provide either `path` (local file) or `url`");
  }

  if (!res.ok) {
    const t = await res.text().catch(() => "");
    throw new Error(`Trello attach ${res.status} ${res.statusText}: ${t.slice(0, 300)}`);
  }
  const a = await res.json();
  return { ok: true, id: a.id, name: a.name, url: a.url, bytes: a.bytes ?? null };
}
