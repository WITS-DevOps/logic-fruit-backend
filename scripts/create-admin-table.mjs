// Creates the DynamoDB table for CMS accounts, sessions and the activity log.
// Protected against deletion, encrypted, and restorable to any second of the last 35 days.
//   node scripts/create-admin-table.mjs
import "dotenv/config";
import {
  CreateTableCommand,
  DynamoDBClient,
  UpdateContinuousBackupsCommand,
  UpdateTimeToLiveCommand,
  waitUntilTableExists,
} from "@aws-sdk/client-dynamodb";
import { ADMIN_TABLE_NAME as TableName } from "../src/config/adminStore.js";

const client = new DynamoDBClient({ region: process.env.AWS_REGION || "ap-south-1" });

await client.send(
  new CreateTableCommand({
    TableName,
    BillingMode: "PAY_PER_REQUEST",
    AttributeDefinitions: [
      { AttributeName: "kind", AttributeType: "S" },
      { AttributeName: "id", AttributeType: "S" },
    ],
    KeySchema: [
      { AttributeName: "kind", KeyType: "HASH" },
      { AttributeName: "id", KeyType: "RANGE" },
    ],
    SSESpecification: { Enabled: true },
    DeletionProtectionEnabled: true,
  })
);
await waitUntilTableExists({ client, maxWaitTime: 120 }, { TableName });
await client.send(
  new UpdateTimeToLiveCommand({ TableName, TimeToLiveSpecification: { AttributeName: "ttl", Enabled: true } })
);
await client.send(
  new UpdateContinuousBackupsCommand({
    TableName,
    PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
  })
);
console.log(`Table ${TableName} is ready.`);
