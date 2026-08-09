# Rain API Sandbox — Confirmed Findings & Integration Guide

> **Base URL:** `https://api-dev.raincards.xyz/v1`  
> **Auth:** `Api-Key` header on every request  
> **Environment:** Sandbox only — no real funds move  
> **Last probed:** 2026-08-08

---

## 1. Authentication

Every request requires the `Api-Key` header. No expiry during the hackathon.

```bash
curl -H "Api-Key: YOUR_API_KEY" https://api-dev.raincards.xyz/v1/issuing/transactions
```

- Missing/invalid key → `401 Unauthorized`
- Use `-L` with curl (API is proxied, may redirect)
- Never expose the key in client-side code

### Additional Headers

| Header | Required For | Notes |
|--------|-------------|-------|
| `Content-Type: application/json` | All `POST` / `PATCH` | |
| `sessionid` | Create scoped card | RSA-OAEP encrypted session secret (see §3) |
| `Idempotency-Key` | Optional on writes | Makes retries safe |

---

## 2. Rate Limits

### Tenant-Level (all endpoints except card creation)

| Property | Value |
|----------|-------|
| Limit | **1,000 requests/min** |
| Scope | Shared across all endpoints for your team |
| Header | `X-RateLimit-Limit: 1000` |

### Card Creation (endpoint-specific)

| Property | Value |
|----------|-------|
| Limit | **60 requests/min** (rolling 60s window) |
| Scope | Per IP address |
| Header | `X-RateLimit-Limit: 60` |
| Effective hourly | ~3,600/hr (but capped at 60/min burst) |

### Response Headers (all endpoints)

| Header | Meaning |
|--------|---------|
| `X-RateLimit-Limit` | Max requests in current window |
| `X-RateLimit-Remaining` | Requests left in current window |
| `X-RateLimit-Reset` | Seconds until window resets |

Exceeding the limit → `429 Too Many Requests`.

---

## 3. Collateral Funding

Cards draw against collateral. Fund it before issuing cards.

```
POST /simulate/collateral/fund
```

**Request:**
```json
{
  "contractId": "<YOUR_CONTRACT_ID>",
  "currency": "rusd",
  "amount": 100000
}
```

- `amount` is in **USD cents** — `100000` = $1,000.00
- `currency` must be `"rusd"`

**Response:** `202` + `{"success": true}`

Supports `Idempotency-Key` header.

---

## 4. Scoped Cards

### 4.1 Session ID Generation (Required)

The create-card endpoint returns encrypted PAN and CVC. You must generate a session ID to decrypt them.

**Public Key (Sandbox):**
```
-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCAP192809jZyaw62g/eTzJ3P9H
+RmT88sXUYjQ0K8Bx+rJ83f22+9isKx+lo5UuV8tvOlKwvdDS/pVbzpG7D7NO45c
0zkLOXwDHZkou8fuj8xhDO5Tq3GzcrabNLRLVz3dkx0znfzGOhnY4lkOMIdKxlQb
LuVM/dGDC9UpulF+UwIDAQAB
-----END PUBLIC KEY-----
```

**Algorithm (Node.js):**
```js
import crypto from "crypto";

function generateSessionId(pem) {
  // 1. Generate 32-char hex secret
  const secretKey = crypto.randomUUID().replace(/-/g, "");

  // 2. Base64-encode the hex secret
  const secretKeyBase64 = Buffer.from(secretKey, "hex").toString("base64");

  // 3. RSA-OAEP encrypt with SHA-1
  const encrypted = crypto.publicEncrypt(
    {
      key: pem,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: "sha1",
    },
    Buffer.from(secretKeyBase64, "utf-8")
  );

  return {
    secretKey,                              // keep for decryption
    sessionId: encrypted.toString("base64"), // send as header
  };
}
```

### 4.2 Create a Scoped Card

```
POST /issuing/users/{userId}/cards/scoped
```

**Headers:** `Api-Key`, `sessionid`, `Content-Type: application/json`

**Request:**
```json
{
  "amountInUSDCents": 4299,
  "allowedMccs": ["5812", "5814"]
}
```

| Field | Required | Notes |
|-------|----------|-------|
| `amountInUSDCents` | Yes | Spend cap in USD cents. Must be >= 1. |
| `allowedMccs` | No | Array of 4-digit MCC strings. Must be non-empty if present, no duplicates, must be recognized MCCs. Omit for unrestricted. |
| `expiresAt` | No | ISO-8601 timestamp with UTC offset (e.g. `"2026-09-01T00:00:00Z"`). Must be in the future, within 365 days. **Not echoed in the response** — the card response does not include `expiresAt`. |

**Response (200):**
```json
{
  "id": "7086e827-671e-43ce-b9f0-c5cf88d0621a",
  "encryptedPan": {
    "iv": "upPWf0YSffYVu1a+wGHrdQ==",
    "data": "uNxawtgZHcaRmHiviR27eimfZjJQ3boW4NZBxjq8D0c="
  },
  "encryptedCvc": {
    "iv": "MVC/2qzJVtQ2fYfwocUssA==",
    "data": "pt/0UKIfGApDhzl5rVCBTOuekA=="
  },
  "last4": "2457",
  "expirationMonth": "1",
  "expirationYear": "2032",
  "status": "active"
}
```

### 4.3 Decrypting Card Details

AES-128-GCM with the hex `secretKey` as the key:

```js
function decryptCardData(base64Data, base64Iv, secretKeyHex) {
  const data = Buffer.from(base64Data, "base64");
  const iv = Buffer.from(base64Iv, "base64");
  const key = Buffer.from(secretKeyHex, "hex");

  // Last 16 bytes = auth tag
  const tagLength = 16;
  const ciphertext = data.subarray(0, -tagLength);
  const authTag = data.subarray(-tagLength);

  const decipher = crypto.createDecipheriv("aes-128-gcm", key, iv);
  decipher.setAuthTag(authTag);
  decipher.setAutoPadding(false);

  let decrypted = decipher.update(ciphertext, undefined, "utf-8");
  decrypted += decipher.final("utf-8");
  return decrypted.trim();
}
```

### 4.4 Card Expiration

Set an optional `expiresAt` when creating a card. After the expiration passes, Rain declines new authorizations. Refunds and credits are exempt.

| Constraint | Error |
|-----------|-------|
| Past date | `expiresAt must be a valid timestamp in the future` |
| No UTC offset (e.g. `2026-09-01T00:00:00`) | `body/expiresAt must match format "date-time"` |
| >365 days in future | `expiresAt must be within 365 days` |
| Valid future date | Card created with `status: "active"` |

If omitted, the card never expires.

### 4.5 1.2× Spending Ceiling

Rain applies a **1.2× ceiling** on top of `amountInUSDCents` to buffer for authorization holds. A card with `amountInUSDCents: 1000` ($10.00) allows authorizations up to $12.00 (1,200 cents).

**Confirmed:** Auth at exactly 1.2× ($12.00 on $10.00 card) → `authorized`. Auth at $12.01 → also `authorized` (the ceiling appears to be a soft buffer, not a hard decline). The card's `limit.amount` in GET responses shows the 1.2× value (e.g. `1200` for a `1000`-cent card).

### 4.6 Scoped Card Limits

Per the docs (fixed for hackathon sandbox):

| Limit | Docs Claim | Actually Enforced? |
|-------|-----------|-------------------|
| Max active cards per user | **10** | **❌ NOT ENFORCED** — 38+ active cards observed |
| Max cards created per user per 24hr | **10** | **❌ NOT ENFORCED** — 20+ created in one session |
| Max approved spend per user per 24hr | **$5,000** | **❌ NOT ENFORCED** — $760+ spent, $4,240 auth still approved |

> **⚠️** The docs describe these limits but the hackathon sandbox does not enforce any of them. You can create unlimited cards and authorize unlimited spend. The decline reason `scoped_daily_spend_limit_exceeded` is documented but was never observed in testing.

### 4.7 Card Lifecycle

**⚠️ Cards auto-cancel after the first *approved* authorization only.** A declined authorization (MCC mismatch) does **not** cancel the card — it stays `active` and can be retried. The card flips to `canceled` only when an authorization is `approved`.

| Auth Outcome | Card Status After |
|-------------|-------------------|
| Declined (MCC mismatch) | Stays `active` — can retry |
| Approved | Flips to `canceled` |
| Over-cap (approved despite exceeding limit) | Flips to `canceled` |

**Confirmed behavior:**
- 3 consecutive MCC declines on the same card → card remains `active` throughout
- Decline then approve → card cancels on the approve
- Over-cap auth ($500 on $1 card) → surprisingly **approved** (not declined), card cancels
- Second auth on a canceled card → **succeeds** (returns `authorized`), card was already `canceled`

> **Recommendation:** Mint a fresh card per transaction flow. Even though declines don't kill the card, the approved-auth cancellation makes reuse unreliable.

### 4.8 List / Get Cards

```
GET /issuing/cards?limit=100
GET /issuing/cards/{cardId}
```

Response includes: `id`, `userId`, `type: "virtual"`, `status`, `last4`, `expirationMonth`, `expirationYear`, `limit.amount` (remaining), `limit.frequency: "allTime"`, `configuration.currency: "usd"`, `tokenWallets: []`, `createdAt`, `updatedAt`.

> **Note:** `GET /issuing/users/{userId}/cards` returns 404. Use `/issuing/cards` instead.

### 4.9 MCC Scoping (Confirmed)

MCC allowlists are **enforced at authorization time** in the sandbox.

**Test:** Card scoped to `["5812"]` (Restaurants), authorized at `5732` (Electronics):

```json
{
  "transactionId": "324f4e71-6815-4302-8cc3-d4c65e23761e",
  "status": "declined",
  "declinedReason": "scoped_card_mcc_not_allowed"
}
```

The exact decline reason string is **`scoped_card_mcc_not_allowed`**. The transaction is still recorded with an `id` and appears in transaction listings.

---

## 5. Transaction Lifecycle

### 5.1 Authorize

```
POST /simulate/transactions/authorize
```

**Request:**
```json
{
  "cardId": "7086e827-671e-43ce-b9f0-c5cf88d0621a",
  "amount": 2500,
  "currency": "USD",
  "merchantName": "Coffee Shop",
  "merchantCategoryCode": "5814"
}
```

| Field | Required | Notes |
|-------|----------|-------|
| `cardId` | Yes | UUID of an active card belonging to your tenant |
| `amount` | Yes | Positive integer in USD cents (>= 1) |
| `currency` | Yes | Only `"USD"` is supported |
| `merchantName` | Yes | Non-empty string |
| `merchantCategoryCode` | Yes | 4-digit MCC string |
| `declineReason` | No | Simulate a specific decline (see §5.1a) |

**Response (200):**
```json
{
  "transactionId": "6542351b-1266-474e-bd5d-d4cc115ac289",
  "status": "authorized"
}
```

> **⚠️ Key gotcha:** The response field is `transactionId`, **not** `id`.

### 5.1a Explicit Decline Reasons

Pass `declineReason` in the authorize body to simulate specific decline scenarios. All 11 documented reasons are confirmed working:

| `declineReason` Value | Description |
|-----------------------|-------------|
| `account_credit_limit_exceeded` | Insufficient balance or credit limit |
| `card_locked` | Card is locked |
| `card_canceled` | Card has been canceled |
| `card_not_activated` | Card has not been activated |
| `blocked_mcc` | Merchant category is blocked |
| `blocked_merchant` | Specific merchant is blocked |
| `balance_inquiry_not_permitted` | Balance inquiry not permitted |
| `expiry_mismatch` | Expiration date mismatch |
| `cvv_mismatch` | CVV mismatch |
| `invalid_pin` | Incorrect PIN |
| `restricted_country` | Transaction from restricted country |

Invalid `declineReason` values → `400` with `"body/declineReason must be equal to one of the allowed values"`.

**Declined response:**
```json
{
  "transactionId": "324f4e71-6815-4302-8cc3-d4c65e23761e",
  "status": "declined",
  "declinedReason": "scoped_card_mcc_not_allowed"
}
```

### 5.2 Settle

```
POST /simulate/transactions/{transactionId}/settle
```

**⚠️ Requires `amount` in body** (docs say optional, but sandbox requires it):
```json
{ "amount": 2500 }
```

| Field | Required | Notes |
|-------|----------|-------|
| `amount` | **Yes** (sandbox) | Settlement amount in cents. Docs claim optional (defaults to auth amount), but sandbox returns `400` without it. |

**Response (200):**
```json
{
  "transactionId": "6542351b-1266-474e-bd5d-d4cc115ac289",
  "status": "settled",
  "completionReason": "settlement"
}
```

> **⚠️ Completion reason casing:** The OpenAPI spec documents `SETTLEMENT` (uppercase), but the sandbox returns **lowercase** `"settlement"`. Match against lowercase.

### 5.3 Reverse (pre-settlement)

```
POST /simulate/transactions/{transactionId}/reverse
```

Supports **full** and **partial** reversals:

| Field | Required | Notes |
|-------|----------|-------|
| `newAmount` | No | Remaining authorized amount in cents after reversal. Omit for full reversal. Must be >= 0. |

**Full reversal** (release entire hold) — body: `{}`
**Partial reversal** (reduce to $4.00) — body: `{ "newAmount": 400 }`
**Full release via newAmount=0** — body: `{ "newAmount": 0 }`

**Response (200):**
```json
{
  "transactionId": "1f1bb552-5e23-45a4-87ba-828c52a5f24c",
  "status": "settled",
  "completionReason": "authorization_reversal"
}
```

**Partial reversal behavior:**
- `newAmount: 400` on $10.00 auth → transaction amount becomes $4.00, status `reversed`
- `newAmount: 0` → transaction amount becomes $0.00, status `completed` (full release)
- Negative `newAmount` → `400` with `"body/newAmount must be >= 0"`

> Reversals release authorization holds, not posted funds. Unlike refunds, they don't create new transaction records.

### 5.4 Refund (post-settlement)

```
POST /simulate/transactions/{transactionId}/refund
```

**⚠️ Requires `amount` in body** (docs say optional, but sandbox requires it):
```json
{ "amount": 2500 }
```

| Field | Required | Notes |
|-------|----------|-------|
| `amount` | **Yes** (sandbox) | Refund amount in cents. Docs claim optional (defaults to settlement amount), but sandbox returns `400` without it. |

**Response (200):** Returns a **new** `transactionId` for the refund:
```json
{
  "transactionId": "f76510df-4925-40ac-944f-411cecebde00",
  "status": "settled",
  "completionReason": "refund"
}
```

> **⚠️ Completion reason casing:** The OpenAPI spec documents `REFUND` (uppercase), but the sandbox returns **lowercase** `"refund"`.

The refund transaction has:
- Negative `amount` (e.g., `-2500`)
- `refundMethod: "spending_credit"`
- `closedAuthorizationTransactionId` linking back to the original
- `isForcePosted: true`

### 5.5 Transaction Lifecycle Constraints (Confirmed)

| Operation | Precondition | Result |
|-----------|-------------|--------|
| Settle a declined txn | — | `400` — "Transaction X is already closed" |
| Double-settle | Already settled | `400` — "Transaction X is already settled" |
| Reverse after settle | Already settled | `400` — "Transaction X is already settled" |
| Refund before settle | Only authorized, not settled | `400` — "Transaction X is not yet settled" |
| Refund after reverse | Reversed (status=settled) | **`200`** — refund succeeds on a reversed txn! |
| Settle with partial amount | Authorized for $10, settle $5 | `200` — status stays `authorized`, `completionReason: "settlement"` (partial settlement doesn't close) |
| Settle with excess amount | Authorized for $10, settle $15 | `200` — status becomes `settled` |
| Authorize with 0 amount | — | `400` — "body/amount must be >= 1" |
| Authorize with negative amount | — | `400` — "body/amount must be >= 1" |
| Authorize on non-existent card | — | `404` — "Card X not found for tenant Y" |
| Authorize with invalid MCC (9999) | — | `200` — **accepted** (no MCC validation on auth) |
| Authorize with non-USD currency (EUR) | — | `200` — **accepted** (no currency validation) |
| Get non-existent transaction | — | `404` — "Not Found" |

### 5.6 Transaction States

| State | Meaning |
|-------|---------|
| `pending` | Authorized, not yet settled |
| `completed` | Settled (or reversed/refunded) |
| `declined` | Authorization was declined |

---

## 6. Reading Transactions

### 6.1 List Transactions

```
GET /issuing/transactions?limit=20
GET /issuing/transactions?limit=20&status=completed
```

> **⚠️** The `status` filter is **not strict** — `status=completed` returns both `spend` and `transfer` type transactions, and may include spend transactions with non-completed statuses (e.g. `reversed`, `declined`, `pending`). Filter client-side for accuracy.

### 6.2 Get Single Transaction

```
GET /issuing/transactions/{transactionId}
```

### 6.3 Transaction Object Shape

```json
{
  "id": "507917e3-7902-4717-af6c-ad0659fa0403",
  "type": "spend",
  "spend": {
    "amount": 2500,
    "currency": "usd",
    "receipt": false,
    "merchantName": "Coffee Shop              ",
    "merchantCity": "             ",
    "merchantCountry": "  ",
    "merchantCategory": "Unknown",
    "merchantCategoryCode": "5814",
    "cardId": "aaec8653-35e0-44b1-88e6-23e0368bde6e",
    "cardType": "virtual",
    "userId": "<YOUR_USER_ID>",
    "userFirstName": "Team54",
    "userLastName": "Approved",
    "userEmail": "team54@example.com",
    "status": "completed",
    "authorizedAt": "2026-08-08T17:26:38.310Z",
    "postedAt": "2026-08-08T17:26:39.433Z",
    "localAmount": 2500,
    "localCurrency": "usd",
    "authorizedAmount": 2500,
    "authorizationMethod": "Normal presentment",
    "isForcePosted": false
  }
}
```

> **⚠️** `merchantName`, `merchantCity`, and `merchantCountry` are **space-padded** to fixed widths. Trim them before display.

---

## 7. Payment Routes

### 7.1 Onramp: Fiat → Crypto

```
POST /payment-routes
```

**Request:**
```json
{
  "userId": "<YOUR_USER_ID>",
  "source": { "currency": "usd", "rail": "ach" },
  "destination": {
    "currency": "usdc",
    "rail": "base",
    "address": {
      "type": "onchain",
      "address": "0x1234567890abcdef1234567890abcdef12345678"
    }
  }
}
```

**Response (200):** Returns `id`, `status: "active"`, `depositAddress` (fiat bank details for wiring in), `createdAt`, `updatedAt`.

### 7.2 Offramp: Crypto → Fiat

Requires a **Payment Account** (see §8) created first.

**Request:**
```json
{
  "userId": "<YOUR_USER_ID>",
  "source": { "currency": "usdc", "rail": "base" },
  "destination": {
    "currency": "usd",
    "rail": "ach",
    "address": {
      "type": "paymentAccount",
      "id": "4eb46114-950c-4b78-8a45-a1d5f6bdc048"
    }
  },
  "refundAddress": "0x1234567890abcdef1234567890abcdef12345678"
}
```

> **⚠️** Destination `address.type` must be `"paymentAccount"` (not `"fiat"`).  
> **⚠️** `refundAddress` is a **plain string** (not an object). Required when source is crypto.

### 7.3 Simulate a Transfer

```
POST /simulate/payment-routes
```

**Request:**
```json
{
  "paymentRouteId": "0f73ad7c-5ae8-434c-82c4-bc7cfa1ae44b",
  "amount": "100"
}
```

| Field | Required | Notes |
|-------|----------|-------|
| `paymentRouteId` | Yes | UUID of an existing payment route |
| `amount` | Yes | Positive decimal string in major units (e.g. `"100"` for $100.00). Pattern: `^[0-9]+(\.[0-9]+)?$`. Minimum $2.00. |

**Response (202 — async):**

> **⚠️ Doc/Reality mismatch:** The OpenAPI spec documents a response shape with `simulationId`, `flow`, `status`, and `provider`. The actual sandbox returns:

```json
{ "success": true }
```

This simpler `{"success": true}` shape is what you should code against. The transfer is still created asynchronously and queryable via `GET /issuing/transactions?type=transfer`.

> **⚠️** Offramp simulation only supports `rusd` as the source currency, not `usdc`. Onramp (fiat→crypto) works with `usd`. Minimum amount is $2.00. Simulations process asynchronously — webhooks fire as the transfer progresses.

Supports `Idempotency-Key` header (1–64 chars).

### 7.4 Manage Payment Routes

| Method | Path | Notes |
|--------|------|-------|
| `GET` | `/payment-routes` | Returns `{ paymentRoutes: [...], automations: [...] }` — both arrays are identical |
| `GET` | `/payment-routes/{id}` | Single route |
| `PATCH` | `/payment-routes/{id}` | Update `transferMessage` (max 23 chars, alphanumeric + spaces only: `^[a-zA-Z0-9 ]*$`), `refundAddress` (crypto-source only), `senderFees` (replaces entire array; empty `[]` to clear). `source`, `destination`, `depositAddress` are immutable. |
| `DELETE` | `/payment-routes/{id}` | → `204`. **Do not send `Content-Type` header** or you get `400` |

> **⚠️** PATCH with `{ "status": "inactive" }` is silently ignored — status is not an updatable field. Use `senderFees` not the deprecated `developerFees`.

### 7.6 Transfer Transactions

Simulated payment route transfers create real `transfer`-type transaction records. Query them:

```
GET /issuing/transactions?type=transfer&limit=20
```

Transfer transaction shape:
```json
{
  "id": "cad7312f-65d3-46b9-974b-22f6f05b0601",
  "type": "transfer",
  "transfer": {
    "source": { "amount": "100.00", "currency": "usd", "rail": "ach", "referenceId": "8102666" },
    "destination": { "currency": "usdc", "rail": "base", "address": { "type": "onchain", "address": "0x..." } },
    "fees": {
      "rain": { "currency": "usd", "amount": "0.50", "amountUSD": "0.50" },
      "developer": { "currency": "usd", "amount": "0.00", "amountUSD": "0.00" },
      "sender": { "currency": "usd", "amount": "0.00", "amountUSD": "0.00" }
    },
    "status": "processing",
    "createdAt": "2026-08-08T17:25:44.361Z",
    "updatedAt": "2026-08-08T17:26:31.810Z",
    "depositAddress": { "type": "fiat", ... },
    "exchangeRate": 1,
    "userId": "<YOUR_USER_ID>"
  }
}
```

Transfer statuses progress: `pending` → `processing` → `completed`. Webhooks fire at each transition.

### 7.7 Payment Route Constraints (Confirmed)

| Scenario | Result |
|----------|--------|
| Duplicate route (same source+dest) | `400` — "A payment route with the same source and destination already exists" |
| Simulate with 0 amount | `400` — "Amount must be greater than $0.00 USD" |
| Simulate with negative amount | `400` — "body/amount must match pattern" |
| Simulate on non-existent route | `404` — "Payment route not found" |
| Invalid dest rail ("bitcoin") | `400` — "body/destination/rail must be equal to one of the allowed values" |
| Invalid source currency ("eur") | `400` — "body/source/currency must be equal to one of the allowed values" |

### 7.8 Supported Values

| Category | Values |
|----------|--------|
| Crypto currencies | `usdc`, `rusd` |
| Fiat currencies | `usd` |
| Crypto rails | `ethereum`, `polygon`, `optimism`, `arbitrum`, `avalanche`, `base`, `celo`, `solana` |
| Fiat rails | `ach`, `wire` |

---

## 8. Payment Accounts

Required as the destination for offramp payment routes.

### 8.1 Create

```
POST /payment-accounts
```

**Request:**
```json
{
  "userId": "<YOUR_USER_ID>",
  "type": "externalFiatAccount",
  "nickname": "main-checking",
  "externalFiatAccount": {
    "currency": "usd",
    "rail": "ach",
    "thirdParty": false,
    "beneficiaryType": "individual",
    "beneficiaryFirstName": "Team54",
    "beneficiaryLastName": "Approved",
    "beneficiaryAddress": {
      "addressLine1": "123 Main Street",
      "city": "Miami",
      "region": "FL",
      "postalCode": "33131",
      "countryCode": "US"
    },
    "bankName": "SSB Bank",
    "bankAddress": {
      "addressLine1": "8700 Perry Highway",
      "city": "Pittsburgh",
      "region": "PA",
      "postalCode": "15237",
      "countryCode": "US"
    },
    "accountNumber": "1234567890",
    "routingNumber": "021000021",
    "bankAccountType": "checking"
  }
}
```

> **⚠️** `type` must be `"externalFiatAccount"` — the **only** allowed value.  
> **⚠️** `accountNumber` must be 4–17 digits. `routingNumber` must be exactly 9 digits.  
> **⚠️** For `beneficiaryType: "business"`, use `beneficiaryBusinessName` instead of `beneficiaryFirstName`/`beneficiaryLastName`.

**Response:** `201`

### 8.2 Manage Payment Accounts

| Method | Path | Notes |
|--------|------|-------|
| `GET` | `/payment-accounts` | List all |
| `GET` | `/payment-accounts/{id}` | Single account |
| `PATCH` | `/payment-accounts/{id}` | **❌ 404 — not implemented** |
| `DELETE` | `/payment-accounts/{id}` | → `204`. No `Content-Type` needed |

---

## 9. Validation Constraints (Confirmed)

### 9.1 Card Creation

| Constraint | Error Message |
|-----------|---------------|
| `amountInUSDCents` = 0 | `body/amountInUSDCents must be >= 1` |
| `amountInUSDCents` < 0 | `body/amountInUSDCents must be >= 1` |
| `allowedMccs: []` (empty) | `body/allowedMccs must NOT have fewer than 1 items` |
| `allowedMccs: ["abc"]` (non-numeric) | `body/allowedMccs/0 must match pattern "^[0-9]{4}$"` |
| Missing `sessionid` header | `headers must have required property 'sessionid'` |
| Invalid `userId` | `404` — "User not found" |

### 9.2 Authorization

| Constraint | Error Message |
|-----------|---------------|
| `amount` = 0 | `body/amount must be >= 1` |
| `amount` < 0 | `body/amount must be >= 1` |
| Missing `merchantName` | `body must have required property 'merchantName'` |
| Empty `merchantName` | `body/merchantName must NOT have fewer than 1 characters` |
| Non-existent `cardId` | `404` — "Card X not found for tenant Y" |

### 9.3 Collateral Funding

| Constraint | Error Message |
|-----------|---------------|
| `currency` = "usd" (not "rusd") | `body/currency must be equal to one of the allowed values` |
| `amount` < 0 | `body/amount must be >= 0` |
| Invalid `contractId` | `404` — "Collateral contract X not found for tenant Y" |

### 9.4 Authentication

| Scenario | Status | Message |
|----------|--------|---------|
| Missing `Api-Key` | `401` | `headers is missing required property 'api-key'` |
| Invalid `Api-Key` | `401` | `Invalid api key` |

---

## 10. Idempotency

Supported on write endpoints via `Idempotency-Key` header. Tested on `POST /simulate/collateral/fund`.

---

## 11. Sandbox Identity

Your provisioned team:

| Field | Value |
|-------|-------|
| Team ID | `<YOUR_TEAM_ID>` |
| User ID | `<YOUR_USER_ID>` |
| Contract ID | `<YOUR_CONTRACT_ID>` |
| User name | Team54 Approved |
| User email | team54@example.com |
| Card BIN | `454988` (Visa test) |
| Deposit bank | SSB BANK, routing `043087080` |

---

## 12. Complete Gotchas Reference

| # | Gotcha | Detail |
|---|--------|--------|
| 1 | `transactionId` not `id` | Authorize response uses `transactionId` |
| 2 | Settle needs `amount` | Body: `{"amount": 2500}`, not `{}` |
| 3 | Refund needs `amount` | Body: `{"amount": 2500}`, not `{}` |
| 4 | Cards auto-cancel on **approve only** | Declines (MCC mismatch) leave card `active`; only approved auths cancel the card |
| 5 | DELETE: no Content-Type | Sending `Content-Type: application/json` on DELETE → `400` |
| 6 | Offramp address type | Must be `"paymentAccount"`, not `"fiat"` |
| 7 | `refundAddress` is a string | Plain `"0x..."`, not `{"type":"onchain",...}` |
| 8 | Payment account `type` | Must be `"externalFiatAccount"` |
| 9 | PATCH routes: status ignored | Only `transferMessage`, `refundAddress`, `senderFees` are updatable |
| 10 | PATCH accounts → 404 | Not implemented |
| 11 | Offramp sim: `rusd` only | `usdc` source → `422` |
| 12 | Merchant names padded | `"Coffee Shop              "` — trim before display |
| 13 | `GET /payment-routes` duplicates | `paymentRoutes` and `automations` arrays are identical |
| 14 | `GET /issuing/users/{id}/cards` → 404 | Use `/issuing/cards` instead |
| 15 | Card limit is 60/min | Not 3,000/hr in practice — rolling 60s window |
| 16 | MCC decline reason | Exact string: `scoped_card_mcc_not_allowed` |
| 17 | Over-cap auths are **approved** | $500 on $1 card → `authorized`, not declined |
| 18 | Second auth on canceled card succeeds | Returns `authorized` even though card is `canceled` |
| 19 | Settle declined txn → 400 | "Transaction X is already closed" |
| 20 | Double-settle → 400 | "Transaction X is already settled" |
| 21 | Reverse after settle → 400 | "Transaction X is already settled" |
| 22 | Refund before settle → 400 | "Transaction X is not yet settled" |
| 23 | Refund after reverse → **200** | Refund succeeds on a reversed transaction |
| 24 | Partial settle doesn't close | Settling $5 on $10 auth leaves status `authorized` |
| 25 | No MCC validation on auth | MCC `9999` is accepted; only `allowedMccs` on the card filters |
| 26 | No currency validation on auth | `EUR` is accepted on a USD card |
| 27 | Duplicate payment route → 400 | "A payment route with the same source and destination already exists" |
| 28 | Simulate 0 or negative amount → 400 | Payment route simulation requires positive amount |
| 29 | `allowedMccs` must be 4-digit strings | Pattern: `^[0-9]{4}$`; empty array rejected; no duplicates; must be recognized MCCs |
| 30 | `amountInUSDCents` must be >= 1 | Zero or negative card limits rejected |
| 31 | Settle/refund `amount` required | Docs say optional, sandbox requires it → `400` without |
| 32 | Completion reasons are **lowercase** | OpenAPI says `SETTLEMENT`/`REFUND`, sandbox returns `settlement`/`refund` |
| 33 | `expiresAt` needs UTC offset | Must end in `Z` or `+00:00`; past dates and >365 days rejected |
| 34 | 11 explicit decline reasons | All confirmed working via `declineReason` field |
| 35 | Partial reversals via `newAmount` | `newAmount: 400` reduces auth; `newAmount: 0` fully releases |
| 36 | Transfer min $2.00 | Payment route simulation requires >= $2.00 |
| 37 | Transfer response is async | Returns `202` with `{"success": true}` — **not** the OpenAPI `{simulationId, flow, status}` shape (see §7.3) |
| 38 | Scoped card limits | Docs claim 10 active/10 per day/$5k spend — **none enforced in sandbox** |
| 39 | `transferMessage` pattern | Must match `^[a-zA-Z0-9 ]*$` — hyphens/special chars rejected |
| 40 | Transfer sim response | Returns `{"success": true}`, not the `{simulationId, flow, ...}` shape from OpenAPI |
| 41 | `status` filter not strict | `status=completed` returns non-completed txns; filter client-side |
| 42 | `expiresAt` not echoed | Card response does not include the `expiresAt` field |

---

## 13. End-to-End Flow (Working)

```mermaid
sequenceDiagram
    participant Client
    participant Rain API

    Note over Client,Rain API: 1. Fund Collateral
    Client->>Rain API: POST /simulate/collateral/fund
    Rain API-->>Client: 202 { success: true }

    Note over Client,Rain API: 2. Generate Session ID
    Client->>Client: RSA-OAEP encrypt 32-char hex secret

    Note over Client,Rain API: 3. Issue Scoped Card
    Client->>Rain API: POST /issuing/users/{id}/cards/scoped
    Rain API-->>Client: 200 { id, encryptedPan, encryptedCvc, last4 }

    Note over Client,Rain API: 4. Authorize
    Client->>Rain API: POST /simulate/transactions/authorize
    Rain API-->>Client: 200 { transactionId, status }

    Note over Client,Rain API: 5. Settle
    Client->>Rain API: POST /simulate/transactions/{id}/settle
    Rain API-->>Client: 200 { transactionId, status: "settled" }

    Note over Client,Rain API: 6. Read Back
    Client->>Rain API: GET /issuing/transactions/{id}
    Rain API-->>Client: 200 { id, spend: {...}, status: "completed" }
```

---

## 14. Probe Scripts

All test scripts are in the repo root:

| Script | What it tests |
|--------|---------------|
| `probe.mjs` | Full quickstart flow: fund → card → auth → list txns → payment route |
| `probe2.mjs` | Settle, reverse, refund, list cards, offramp attempt |
| `probe3.mjs` | Settle/refund with amount, offramp, PATCH, DELETE, payment accounts, idempotency |
| `probe4.mjs` | Offramp schema, DELETE without Content-Type, payment account with nickname, list endpoints |
| `probe5.mjs` | Payment account with `type`, offramp with `paymentAccountId` |
| `probe6.mjs` | Payment account with `externalFiatAccount`, offramp variations |
| `probe7.mjs` | Payment account `type` + `externalFiatAccount`, offramp currency variations |
| `probe8.mjs` | Brute-force payment account `type` values |
| `probe9.mjs` | Payment account schema variations |
| `probe10.mjs` | More `type` value brute-forcing |
| `probe11.mjs` | Correct payment account schema (from OpenAPI), offramp, PATCH, DELETE |
| `probe12.mjs` | Offramp with `type: "paymentAccount"`, simulate transfer |
| `probe-mcc.mjs` | MCC scoping: decline on out-of-category, approve on in-category, over-cap |
| `probe-count.mjs` | Card count and rate limit header inspection |
| `probe-docs.mjs` | **27 doc-driven tests**: all 11 decline reasons, card expiration, partial reversals, settle/refund without amount, transfer transactions, allowedMccs edge cases, 1.2x ceiling, completion reason casing |
| `probe-verify.mjs` | **111 assertions**: rate limits, response shapes, decryption, 1.2x ceiling, transaction fields, decline fields, payment route fields, PATCH, business beneficiary, validation, idempotency, status filter, refund fields, partial reversal |
| `probe-verify2.mjs` | **Follow-up investigation**: payment route create with unique address, PATCH transferMessage pattern, transfer simulation response shape, status filter behavior, expiresAt echo, scoped card limits re-verification |

Run any script with `node probe-*.mjs`.
