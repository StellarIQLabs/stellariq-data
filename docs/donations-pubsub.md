# Live donation pub/sub

After a database transaction commits, the indexer publishes one message for each
newly inserted donation on the Redis channel:

```
stellariq:donations-live
```

Replayed donations that hit `ON CONFLICT DO NOTHING` are not published again.
Redis or subscriber failures do not roll back the committed database transaction.

## Payload

```json
{
  "campaignId": 1,
  "receiptId": 42,
  "donor": "G...",
  "amount": "300000000",
  "txHash": "abc123..."
}
```

| Field | Type | Meaning |
| --- | --- | --- |
| `campaignId` | number | Campaign id from the contract |
| `receiptId` | number | Unique donation receipt id |
| `donor` | string | Stellar donor address |
| `amount` | string | Amount in stroops, not XLM |
| `txHash` | string | Stellar transaction hash |

Convert stroops to XLM by dividing by (10^7). Keep the payload amount as a
string to avoid precision loss.

## Consuming with Redis CLI

```bash
redis-cli --tls -u "$REDIS_URL" SUBSCRIBE stellariq:donations-live
```

For a local Redis instance:

```bash
redis-cli SUBSCRIBE stellariq:donations-live
```

The Redis subscriber receives a JSON string in the message body. Validate the
shape before using it and treat delivery as at-most-once: a subscriber that is
offline can miss a message, and pub/sub does not provide an acknowledgement or
replay log.

## Consuming in TypeScript

```ts
type DonationLiveEvent = {
  campaignId: number;
  receiptId: number;
  donor: string;
  amount: string;
  txHash: string;
};

const raw = await redisSubscriber.getMessage();
const event = JSON.parse(raw.message) as DonationLiveEvent;
if (
  Number.isSafeInteger(event.campaignId) &&
  Number.isSafeInteger(event.receiptId) &&
  typeof event.amount === "string" &&
  typeof event.txHash === "string"
) {
  // Update a cache or notify a connected client.
}
```

Use a separate Redis connection for subscriptions. If a consumer needs durable
delivery, persist the database position or build a queue/outbox on top of the
Postgres source of truth rather than relying on Redis pub/sub alone.
