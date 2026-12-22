// Read-only donation history API over the indexer tables. Plain node:http.
//
//   GET /health
//   GET /v1/campaigns/:id/donations?page&limit   (404 if the campaign is unknown)
//   GET /v1/donors/:address/donations?page&limit
//
// Lists are newest first and shaped as { data, page, limit, total }. Bad
// parameters return 400; unknown routes and unknown campaigns return 404.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { SqlClient } from "../../../database/sql.js";
import { isStellarAddress } from "../../../packages/protocols/src/address.js";
import { campaignExists, donationsByCampaign, donationsByDonor, type DonationPage } from "./queries.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_PAGE = 1_000_000;

class BadRequest extends Error {}

function send(
  response: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): void {
  response
    .writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers })
    .end(JSON.stringify(body));
}

function integerParam(params: URLSearchParams, name: string, fallback: number, max: number): number {
  const raw = params.get(name);
  if (raw === null) return fallback;
  const value = Number(raw);
  if (!/^[0-9]+$/.test(raw) || value < 1 || value > max) {
    throw new BadRequest(`${name} must be an integer from 1 to ${max}`);
  }
  return value;
}

function pagination(url: URL): { page: number; limit: number } {
  return {
    page: integerParam(url.searchParams, "page", 1, MAX_PAGE),
    limit: integerParam(url.searchParams, "limit", DEFAULT_LIMIT, MAX_LIMIT)
  };
}

async function route(client: SqlClient, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url ?? "/", "http://localhost");
  if (url.pathname === "/health") {
    if (request.method !== "GET") {
      send(response, 405, { error: "method not allowed" }, { allow: "GET" });
      return;
    }
    send(response, 200, { status: "ok" });
    return;
  }
  const campaignMatch = /^\/v1\/campaigns\/([^/]+)\/donations$/.exec(url.pathname);
  const donorMatch = /^\/v1\/donors\/([^/]+)\/donations$/.exec(url.pathname);
  if (!campaignMatch && !donorMatch) {
    send(response, 404, { error: "not found" });
    return;
  }
  if (request.method !== "GET") {
    send(response, 405, { error: "method not allowed" }, { allow: "GET" });
    return;
  }

  let body: DonationPage;
  if (campaignMatch) {
    const raw = campaignMatch[1];
    const campaignId = Number(raw);
    if (!/^[0-9]+$/.test(raw) || !Number.isSafeInteger(campaignId) || campaignId < 1) {
      throw new BadRequest("campaign id must be a positive integer");
    }
    const { page, limit } = pagination(url);
    if (!(await campaignExists(client, campaignId))) {
      send(response, 404, { error: "campaign not found" });
      return;
    }
    body = await donationsByCampaign(client, campaignId, page, limit);
  } else {
    const donor = donorMatch![1];
    if (!isStellarAddress(donor, "account") && !isStellarAddress(donor, "contract")) {
      throw new BadRequest("donor must be a valid Stellar address");
    }
    const { page, limit } = pagination(url);
    body = await donationsByDonor(client, donor, page, limit);
  }
  send(response, 200, body);
}

/** Builds the HTTP server. The caller owns the SqlClient and listens on the server. */
export function createHistoryServer(client: SqlClient): Server {
  return createServer((request, response) => {
    route(client, request, response).catch((error: unknown) => {
      if (error instanceof BadRequest) {
        send(response, 400, { error: error.message });
        return;
      }
      console.error("history-api request failed", error);
      send(response, 500, { error: "internal error" });
    });
  });
}
