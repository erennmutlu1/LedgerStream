import http from "k6/http";
import { check, sleep } from "k6";
import { Counter } from "k6/metrics";

const BASE_URL = __ENV.BASE_URL || "http://localhost:8080";
const duplicateReplays = new Counter("ledger_duplicate_replays");

export const options = {
  scenarios: {
    ramping_transfers: {
      executor: "ramping-vus",
      startVUs: 2,
      stages: [
        { duration: "15s", target: 20 },
        { duration: "30s", target: 50 },
        { duration: "15s", target: 0 },
      ],
      gracefulRampDown: "5s",
    },
  },
  thresholds: {
    http_req_duration: ["p(99)<150"],
    http_req_failed: ["rate<0.01"],
  },
};

export function setup() {
  const res = http.get(`${BASE_URL}/api/accounts`);
  check(res, { "accounts fetched": (r) => r.status === 200 });

  const accounts = res.json();
  let source = accounts.find((a) => a.code === "TREASURY-USD") || accounts[0];
  let destination = accounts.find((a) => a.code === "SETTLEMENT-USD") || accounts[1];

  if (!source || !destination) {
    throw new Error("Expected at least two seeded accounts (TREASURY-USD, SETTLEMENT-USD).");
  }

  return {
    sourceAccountId: source.id,
    destinationAccountId: destination.id,
  };
}

export default function (data) {
  const uniqueKey = `k6-${__VU}-${__ITER}-${Date.now()}`;
  const payload = JSON.stringify({
    sourceAccountId: data.sourceAccountId,
    destinationAccountId: data.destinationAccountId,
    amountMinorUnits: 100,
    currency: "USD",
    referenceId: `REF-${__VU}-${__ITER}`,
    description: "k6 load test transfer",
  });

  const headers = {
    "Content-Type": "application/json",
    "Idempotency-Key": uniqueKey,
  };

  const primaryRes = http.post(`${BASE_URL}/api/transfers`, payload, { headers });
  check(primaryRes, {
    "unique transfer accepted": (r) => r.status === 200 || r.status === 201,
  });

  // Deliberate duplicate Idempotency-Key spike on every 5th iteration
  if (__ITER % 5 === 0) {
    const dupRes = http.post(`${BASE_URL}/api/transfers`, payload, { headers });
    const isReplay = check(dupRes, {
      "duplicate key safely replayed": (r) =>
        (r.status === 200 || r.status === 201) &&
        r.json("status") === "DuplicateReplayed",
    });
    if (isReplay) {
      duplicateReplays.add(1);
    }
  }

  sleep(0.05);
}
