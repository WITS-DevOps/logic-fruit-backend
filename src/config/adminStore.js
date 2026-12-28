import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { getDocClient } from "./dynamo.js";
import { isLocalStorageActive } from "./storageMode.js";

/**
 * Storage for CMS accounts, sessions and the activity log.
 *
 * Kept apart from the website content on purpose: no content route can ever reach a
 * password hash or change someone's role.
 *
 * Every record has a "kind" (user, email, session, activity) and an "id" within that kind.
 */
export const ADMIN_TABLE_NAME = process.env.ADMIN_TABLE_NAME || "logicfruit_cms_admins";

const LOCAL_FILE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../data/local_admins.json"
);

export class ConflictError extends Error {}

function matches(item, expected = {}) {
  return Object.entries(expected).every(([field, value]) => (item[field] ?? null) === value);
}

// --- Local file (USE_LOCAL_STORAGE=true). Synchronous, so changes cannot overlap. ---
function readLocal() {
  try {
    return JSON.parse(fs.readFileSync(LOCAL_FILE, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

function writeLocal(items) {
  fs.mkdirSync(path.dirname(LOCAL_FILE), { recursive: true });
  fs.writeFileSync(`${LOCAL_FILE}.tmp`, JSON.stringify(items, null, 2), { mode: 0o600 });
  fs.renameSync(`${LOCAL_FILE}.tmp`, LOCAL_FILE);
}

const localStore = {
  async get(kind, id) {
    return readLocal().find((i) => i.kind === kind && i.id === id) || null;
  },
  async list(kind, { limit = Infinity, newestFirst = false } = {}) {
    const items = readLocal()
      .filter((i) => i.kind === kind)
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    return (newestFirst ? items.reverse() : items).slice(0, limit);
  },
  async create(item) {
    const items = readLocal();
    if (items.some((i) => i.kind === item.kind && i.id === item.id)) throw new ConflictError();
    writeLocal([...items, item]);
    return item;
  },
  async update(kind, id, changes, expected) {
    const items = readLocal();
    const item = items.find((i) => i.kind === kind && i.id === id);
    if (!item || !matches(item, expected)) throw new ConflictError();
    Object.assign(item, changes);
    writeLocal(items);
    return item;
  },
  async remove(kind, id) {
    writeLocal(readLocal().filter((i) => !(i.kind === kind && i.id === id)));
  },
};

// --- AWS DynamoDB ---
function db() {
  const client = getDocClient();
  if (!client) throw new Error("AWS DynamoDB is not configured");
  return client;
}

async function conditional(command) {
  try {
    return await db().send(command);
  } catch (error) {
    if (error.name === "ConditionalCheckFailedException") throw new ConflictError();
    throw error;
  }
}

const dynamoStore = {
  async get(kind, id) {
    const { Item } = await db().send(
      new GetCommand({ TableName: ADMIN_TABLE_NAME, Key: { kind, id }, ConsistentRead: true })
    );
    return Item || null;
  },
  async list(kind, { limit = Infinity, newestFirst = false } = {}) {
    const items = [];
    let ExclusiveStartKey;
    do {
      const page = await db().send(
        new QueryCommand({
          TableName: ADMIN_TABLE_NAME,
          KeyConditionExpression: "kind = :kind",
          ExpressionAttributeValues: { ":kind": kind },
          ScanIndexForward: !newestFirst,
          ConsistentRead: true,
          ExclusiveStartKey,
          ...(limit < Infinity ? { Limit: limit - items.length } : {}),
        })
      );
      items.push(...page.Items);
      ExclusiveStartKey = page.LastEvaluatedKey;
    } while (ExclusiveStartKey && items.length < limit);
    return items;
  },
  async create(item) {
    await conditional(
      new PutCommand({
        TableName: ADMIN_TABLE_NAME,
        Item: item,
        ConditionExpression: "attribute_not_exists(id)",
      })
    );
    return item;
  },
  async update(kind, id, changes, expected = {}) {
    const names = {};
    const values = {};
    const sets = Object.entries(changes).map(([field, value], n) => {
      names[`#s${n}`] = field;
      values[`:s${n}`] = value;
      return `#s${n} = :s${n}`;
    });
    const conditions = Object.entries(expected).map(([field, value], n) => {
      names[`#e${n}`] = field;
      values[`:e${n}`] = value;
      return `#e${n} = :e${n}`;
    });
    const { Attributes } = await conditional(
      new UpdateCommand({
        TableName: ADMIN_TABLE_NAME,
        Key: { kind, id },
        UpdateExpression: `SET ${sets.join(", ")}`,
        ConditionExpression: ["attribute_exists(id)", ...conditions].join(" AND "),
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
        ReturnValues: "ALL_NEW",
      })
    );
    return Attributes;
  },
  async remove(kind, id) {
    await db().send(new DeleteCommand({ TableName: ADMIN_TABLE_NAME, Key: { kind, id } }));
  },
};

export function adminStore() {
  return isLocalStorageActive() ? localStore : dynamoStore;
}
