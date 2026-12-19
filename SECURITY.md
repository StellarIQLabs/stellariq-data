# Security policy

## Scope

This policy covers the stellariq-data repository, the indexer process, its database
schema, deployment configuration, and documentation. The indexed contract data is
public blockchain data; database credentials, provider credentials, and deployment
configuration are not public.

## Supported versions

Security fixes are applied to the latest `main` branch and the latest released
container or artifact. Older revisions may not receive fixes.

## Reporting a vulnerability

Please do not open a public issue for an unpatched vulnerability. Contact the
maintainers privately through the repository's GitHub security advisory flow. Include:

- a short description and impact;
- affected commit, component, or deployment;
- reproduction steps or a minimal proof of concept;
- logs or samples with secrets removed;
- a suggested mitigation, if known.

Allow maintainers reasonable time to investigate and release a fix before public
disclosure. Do not test against production infrastructure or other users' data.

## Secrets and configuration

- Never commit `.env` files, passwords, private keys, seed phrases, or provider tokens.
- Use the platform secret manager for `DATABASE_URL`, `REDIS_URL`, and private RPC
  credentials.
- Rotate credentials after accidental exposure and invalidate the exposed value.
- Keep the network passphrase, contract id, and endpoint on the same network.
- Treat logs and database dumps as sensitive if connection strings or operational
  metadata are included.

## Deployment hardening

- Use TLS for managed Postgres and Redis connections.
- Restrict database and Redis network access to the indexer workload.
- Run the container as the non-root `stellariq` user.
- Keep the application filesystem and image immutable where the platform supports it.
- Pin base images and review dependency updates.
- Apply least-privilege database permissions; the indexer needs migration and row
  write access, but operators should use separate read-only credentials for reports.
- Keep automated backups and test restoration procedures.

## Data handling

The indexer stores campaign, donor, amount, ledger, and transaction-hash fields
from public contract events. Do not add personal data to event payloads or logs.
When exporting data, remove credentials and avoid combining public addresses with
private customer information.

## Incident response

1. Isolate the affected credential, workload, or database network path.
2. Preserve relevant logs and the deployment image without publishing secrets.
3. Rotate credentials and revoke exposed provider tokens.
4. Check for unauthorized schema or row changes.
5. Restore from a known-good backup if integrity is uncertain.
6. Record the timeline and notify maintainers through the private reporting channel.
