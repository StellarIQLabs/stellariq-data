# Testnet Event Fixtures

Raw Soroban RPC `getEvents` JSON responses for the StellarIQ Give donations
contract (`CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX`) on
Stellar Testnet:

- `campaign_created.json` — `campaign_created` event (schema version 1)
- `donation_made.json` — `donation_made` event (schema version 1)
- `campaign_closed.json` — `campaign_closed` event (schema version 1)

## How to Refresh from Live Testnet RPC

1. Query `getHealth` to find the current `oldestLedger` in the 7-day retention window:

```bash
curl -s https://soroban-testnet.stellar.org \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}'
```

2. Fetch contract events with `getEvents`:

```bash
curl -s https://soroban-testnet.stellar.org \
  -H 'content-type: application/json' \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "getEvents",
    "params": {
      "startLedger": <oldestLedger>,
      "filters": [
        {
          "type": "contract",
          "contractIds": ["CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX"]
        }
      ],
      "pagination": { "limit": 50 }
    }
  }'
```

3. Save the `result` object for one `campaign_created`, one `donation_made`,
   and one `campaign_closed` (or `goal_reached`) event into the corresponding
   JSON file in this directory and run `npm test`.
