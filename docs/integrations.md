# Integrations (I0): outbox queue and signed webhooks

IMS can tell other systems (n8n, an accounting connector, a chat bot) when
something happens in the business: an invoice is issued, a payment is
received, a sales order ships. It does so with **webhooks**: an HTTPS `POST`
with a small JSON body, signed so the receiver can prove it came from IMS.

Admins manage webhooks on **Settings → Integrations** (`/integrations`).
Every change (create, edit, turn on or off, replace secret, delete, test,
send again) is written to the audit log.

## How delivery works

1. The business action and the queued event are saved in **one database
   transaction** (the *outbox* pattern). If the action rolls back, no event is
   queued; if it commits, the event is never lost, even if the receiver or the
   network is down.
2. A background loop inside the API process picks up due messages
   (`SELECT … FOR UPDATE SKIP LOCKED`, so two API processes never take the
   same message), sends them with no database transaction open, and records
   the result.
3. A failed attempt (no answer, a network error, a non-2xx answer, a redirect)
   is retried after 1 min, 5 min, 15 min, 1 h, 3 h, 6 h, 12 h. After
   `OUTBOX_MAX_ATTEMPTS` attempts (default 8) the message is **Failed** and an
   Admin can press **Send again** after fixing the receiver.
4. Turning a webhook off cancels its waiting messages. Deleting a webhook
   deletes its delivery history.

Delivery is **at least once**: after a timeout IMS cannot know whether the
receiver processed the request, so it may send the same event again. Receivers
must ignore a repeat. Use `X-IMS-Event-Id` (the same for every receiver of one
event) or the body's `id`.

The queue lives in PostgreSQL, so nothing is lost while the server is off; a
waiting message is simply sent when the API is running again. On a laptop that
sleeps, events go out when it wakes.

## Sending mode (`OUTBOUND_MODE`)

A server setting, shown at the top of the Integrations page:

| Value      | What happens                                                                 | Use on            |
|------------|------------------------------------------------------------------------------|-------------------|
| `off`      | Default. The loop does not run; events wait in the queue.                     | production until a receiver is ready |
| `simulate` | Each due message is marked **Simulated** with no network call.                | UAT / test        |
| `live`     | Messages are really sent to each active webhook.                               | production        |

UAT is a copy of production data and must never reach a real receiver, so its
`compose.uat.yml` sets `OUTBOUND_MODE=simulate` on the `api` service. Other
settings (all optional): `OUTBOX_POLL_SECONDS` (5), `OUTBOX_BATCH_SIZE` (20),
`OUTBOX_MAX_ATTEMPTS` (8), `WEBHOOK_TIMEOUT_SECONDS` (10).

## Events

| Event                    | When                                   |
|--------------------------|----------------------------------------|
| `invoice.issued`         | an invoice is issued                   |
| `invoice.voided`         | an invoice is voided                   |
| `payment_receipt.issued` | a payment receipt is created           |
| `payment_receipt.voided` | a payment receipt is voided            |
| `sales_order.confirmed`  | a sales order is confirmed             |
| `sales_order.shipped`    | a sales order ships                    |
| `webhook.test`           | the **Send a test event** button only  |

Body (keys sorted, no spaces, UTF-8):

```json
{"data":{"currency":"THB","customer_id":3,"customer_name":"บริษัท ตัวอย่าง จำกัด","due_date":"2027-01-18","grand_total":"10700.00","invoice_id":42,"invoice_number":"…","issue_date":"2026-12-19","sales_order_id":17,"status":"ISSUED"},"id":"6f1c…","occurred_at":"2026-12-19T04:10:00.123456Z","type":"invoice.issued"}
```

Money is a string with fixed decimals (never a float); times are UTC with `Z`.

## Headers and signature

| Header             | Value                                                    |
|--------------------|----------------------------------------------------------|
| `X-IMS-Event`      | the event type                                           |
| `X-IMS-Event-Id`   | the event id (same for every receiver of one event)      |
| `X-IMS-Delivery`   | this message's id (one per receiver)                     |
| `X-IMS-Timestamp`  | Unix seconds when this attempt was signed                |
| `X-IMS-Signature`  | `v1=` + hex HMAC-SHA256 of `"{timestamp}.{raw body}"`    |
| `User-Agent`       | `IMS-Webhooks/1`                                         |

The signing secret (`whsec_…`) is shown **once**, when the webhook is created
or its secret replaced. IMS does not store it: it is derived from the server's
`SECRET_KEY`, the webhook id and a version number. So:

- a database dump or backup does not contain any webhook secret;
- **Replace secret** stops the old one at once;
- changing the server's `SECRET_KEY` changes **every** webhook secret: replace
  each secret afterwards and give the new ones to the receivers;
- UAT has its own `SECRET_KEY`, so its secrets never match production's.

### Verifying in a receiver

Python:

```python
import hashlib, hmac, time

def verify(secret: str, headers: dict, raw_body: bytes, tolerance: int = 300) -> bool:
    ts = headers["X-IMS-Timestamp"]
    if abs(time.time() - int(ts)) > tolerance:
        return False  # too old: a replay
    expected = "v1=" + hmac.new(secret.encode(), f"{ts}.".encode() + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, headers["X-IMS-Signature"])
```

n8n: turn on *Raw Body* in the Webhook node and check the signature in a
Code node with the same steps (HMAC-SHA256 over the timestamp, a dot and the
raw bytes; compare with `X-IMS-Signature`). The exact way to read the raw body,
use `crypto` (`NODE_FUNCTION_ALLOW_BUILTIN=crypto`) and keep the secret depends
on the n8n version: test it with **Send a test event** before relying on it.

Always verify against the **raw** body; re-serialising parsed JSON changes the
bytes.

## Security notes

- Only Admins can see or change webhooks.
- Addresses must be `http://` or `https://` with a host and no user name or
  password. Use `https://` for anything outside the machine or LAN.
- IMS never follows a redirect and never stores or shows the receiver's answer
  body, only its status code or a short error.
- An Admin can point a webhook at an address inside the server's network (for
  example n8n on the same machine). That is intended; keep the Admin role to
  trusted people.

## Not in I0

API keys for other systems to call IMS arrive with I5 (accounting export),
together with the first endpoints that use them. Email (I1) and LINE (I2) use
the same queue with their own channels.
