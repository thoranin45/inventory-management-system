# Integrations: outbox queue, signed webhooks (I0), email (I1), LINE (I2) and Facebook Messenger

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
`sales_order_id` is `null` for an invoice made without a sales order (services only).
`sales_order.shipped` also carries `carrier` and `tracking_number`, each `null` until someone
fills it in. Nothing is sent when they are filled in later.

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

## Email (I1)

An Admin opens an issued document (quotation, invoice, adjustment note,
billing note, receipt, purchase order or payment voucher) and presses
**Email**. The form starts with the customer's or supplier's email address and
a Thai subject and message; up to 5 addresses in To and 5 in Cc.

- Pressing **Send email** only queues the email (channel `email`, event
  `email.document`) in the same outbox. The request answers at once.
- The dispatcher builds the email when it sends it and renders the PDF then,
  exactly as the document's PDF button does. A document voided in between is
  not sent (the message becomes **Cancelled**).
- Every email carries `Message-ID: <ims-outbox-{id}@{sender domain}>`, the
  same on a retry, so a mail system can recognise a repeat.
- The document shows its email history (status, recipients, errors) in the
  email dialog; every email is also in the Integrations log.
- The audit log records `EMAIL_DOCUMENT` on the document with the number of
  recipients, not the addresses.

### Settings (server environment file, then restart the API)

| Setting | Default | Meaning |
|---|---|---|
| `SMTP_HOST` | (none) | The mail server, e.g. `smtp.gmail.com` or `smtp.office365.com` |
| `SMTP_PORT` | `587` | `587` with `starttls`, `465` with `ssl` |
| `SMTP_SECURITY` | `starttls` | `starttls`, `ssl`, or `none` (a local relay only; refused in production when a password is set) |
| `SMTP_USERNAME` / `SMTP_PASSWORD` | (none) | The mailbox login. For Google use an app password. Kept only in the env file. |
| `EMAIL_FROM` | (none) | The sender address. Email counts as set up when `SMTP_HOST` and `EMAIL_FROM` are both given. |
| `EMAIL_FROM_NAME` | (none) | Shown as the sender's name, e.g. the company name in Thai |
| `EMAIL_REPLY_TO` | (none) | Where replies go, if not the sender |
| `SMTP_TIMEOUT_SECONDS` | `20` | How long to wait for the server |

The Integrations page shows the settings (never the password) and can send a
test email. `OUTBOUND_MODE` decides what really happens:

| Mode | Email |
|---|---|
| `off` | The Email button explains that sending is off; nothing can be queued. |
| `simulate` | The email is built, PDF included (so a broken document shows up), but no server is contacted. Use on UAT. |
| `live` | Sent through `SMTP_HOST`. Without the settings, queuing is refused. |

### Failures

A refused login, a refused sender or a permanently refused recipient (5xx) is
not retried: the message is **Failed** at once with the reason. A busy server
(4xx), a lost connection or a timeout is retried with the same back-off as
webhooks. **Send again** on a failed message queues it once more.

## LINE Official Account (I2)

Customers who use the shop's LINE OA can get documents in their LINE chat.

### Linking a customer (once per customer)

1. An Admin opens the customer and presses **Link LINE**. IMS shows a one-time
   code such as `IMS-7K3P-Q9XD` (valid 7 days; a new code cancels the old one)
   and the OA's add-friend link.
2. The person adds the OA and sends the code in the chat (spaces, dashes and
   small letters are fine).
3. LINE calls the IMS webhook. IMS checks LINE's signature, finds the
   customer by the code and stores the person's LINE user id on the customer.
   The chat answers "เชื่อมต่อ LINE ... เรียบร้อยแล้ว" (a free reply message).

Staff never type or see the LINE user id; the customer shows **Linked**,
**Blocked** (the person blocked or removed the OA; nothing is sent) or nothing.
Only an HMAC of each code is stored. Other chat messages are left alone for
staff to answer in LINE OA Manager. **Unlink** forgets the LINE user.

### Sending a document

**LINE** on an issued quotation, invoice, adjustment note, billing note or
receipt (customer documents only) queues one message (channel `line`, event
`line.document`). LINE cannot carry a PDF file, so the message carries the
number, the amount, the date that matters and a **link to the PDF** that works
for 14 days (`DOCUMENT_LINK_DAYS`). The link:

- is `PUBLIC_BASE_URL/d/{id}-{32 characters}`; the characters are an HMAC of
  the id with `SECRET_KEY` (not stored). Changing `SECRET_KEY` breaks all
  links. Anyone who has the link can open the PDF until it stops working, so
  treat it like the PDF itself;
- stops working when it expires, when an Admin presses **Cancel link**, or
  when the document is voided;
- counts how many times it was opened. `/api/v1/public/*` allows 30 requests
  a minute per address.

The message is built when it is sent: a document voided, a customer unlinked
or blocked, or a link cancelled in between, and the message is **Cancelled**.
Each push carries `X-Line-Retry-Key` (the message's event id), so a retry
after a lost answer is delivered once. LINE keeps that key for 24 hours, so a
push is not retried after 23 hours (send it again instead).
LINE's answers: 409 (already accepted) counts as sent; a used-up monthly
quota, a refused token (401/403) or a refused request (other 4xx) fail at
once; 5xx, other 429s and timeouts are retried.

### Settings (server environment file, then restart the API)

| Setting | Default | Meaning |
|---|---|---|
| `LINE_CHANNEL_SECRET` | (none) | Messaging API channel secret: checks that a webhook call comes from LINE |
| `LINE_CHANNEL_ACCESS_TOKEN` | (none) | Long-lived channel access token: sends messages. LINE counts as set up when both are given (production refuses one without the other). |
| `LINE_OA_BASIC_ID` | (none) | e.g. `@yourshop`, for the add-friend link shown with a code |
| `PUBLIC_BASE_URL` | (none) | The https address customers reach IMS at. Needed to send documents; must be https when `OUTBOUND_MODE=live`. |
| `DOCUMENT_LINK_DAYS` | `14` | How long a document link works (1–90) |
| `LINE_LINK_CODE_DAYS` | `7` | How long a link code works (1–30) |

In the LINE Developers console: set the webhook URL to the one the
Integrations page shows (`PUBLIC_BASE_URL/api/line/webhook`), turn on **Use
webhook**, and press **Verify**. Keep chat on in LINE OA Manager so staff can
still answer customers.

| Mode | LINE |
|---|---|
| `off` | Sending is refused. Links from the webhook still work, without the reply. |
| `simulate` | Messages are built (link included) but LINE is not called. Use on UAT. |
| `live` | Calls the Messaging API. |

UAT is not reachable from the internet, so LINE cannot call its webhook. Test
the whole flow with a separate test OA only, never the shop's real OA.

### Cost (checked 19 Dec 2026, Thailand, before VAT)

Pushes (documents) count toward the OA's monthly messages; replies (the link
confirmation) do not. Free plan: 300 messages a month, no extra messages.
Basic: 1,280 THB a month for 15,000. Pro: 1,780 THB a month for 35,000.
A third-party article reports that from 1 Feb 2027 LINE Thailand limits free
Reply API messages to 25,000 a month per OA and asks businesses to register
through an agency partner; check LINE's own notice before going live.

## PromptPay QR on invoices and billing notes (I3)

Issued invoices and billing notes print a PromptPay QR under the totals, with
the amount filled in. The customer scans it with any Thai banking app and pays
straight into the company's account. No bank contract, fee or server setting
is needed; nothing is sent anywhere, so `OUTBOUND_MODE` does not apply.

Set it up once in **Company profile → PromptPay QR payments**:

1. Enter the PromptPay id of the company's bank account: the company's
   13-digit tax ID (a juristic account registered for PromptPay by tax ID), or
   a 10-digit mobile number. A tax ID is checked against its check digit, so a
   typo is refused. The page warns when the id is not the company tax ID above
   or is a mobile number (usually a personal account).
2. Save, then scan the 1-baht check QR shown beside the field with a banking
   app and read the payee name. **Do not confirm the transfer.** If the name is
   not the company, clear the field and save.

What is printed:

- The amount is the balance still due when the PDF is made: grand total minus
  issued receipts and credit notes (a billing note: what its invoices still
  owe). When that differs from the printed total, the box says it is the
  balance on that date. Nothing is printed for drafts, voided documents or
  documents with nothing left to pay.
- The QR is drawn from today's profile, like the logo: change the id and
  every reprint (and every PDF sent by email or LINE) uses the new one.
- The box also prints the id and the payee name (the company's Thai legal
  name), and asks the payer to check the name in the app before paying.

The payment does not mark the invoice paid by itself: record the receipt as
before, or from the imported bank statement (`docs/bank-statements.md`).

Every change of the id is in the audit log with the last 4 digits of the old
and new id ("PromptPay ...2641 -> ...5678"). Only admins can change it.

Format: Thai QR Payment / EMVCo merchant-presented mode, PromptPay AID
`A000000677010111`, dynamic QR (point of initiation 12) with currency 764 and
the amount in field 54, CRC-16/CCITT-FALSE. The QR carries the full balance:
customers who withhold tax pay less, so they transfer the net amount as before
(whether a banking app lets the payer change a filled-in amount varies by app).

## Orders from a chat (LINE, Facebook)

Another program, such as n8n, can hand in what a customer wrote in a chat. It lands on
**Chat orders** (`/chat-orders`, admin only), where a person checks it. The person presses
**Create draft order**, and a DRAFT sales order is made. Nothing becomes an order by itself,
and nothing is reserved until the draft is confirmed as usual.

### The key

An admin makes a key on **Settings → Integrations → API keys**. It is shown once. IMS keeps
only an HMAC of it, made with this server's `SECRET_KEY`: a key made on production does not
work on a test system that holds a copy of the database, and changing that secret ends every
key. A key can hand in chat orders and nothing else. Deleting it stops it at once.

### Handing one in

`POST https://<the address of IMS>/api/public/chat-orders`, with the header
`Authorization: Bearer ims_...` and a JSON body:

```json
{
  "channel": "LINE",
  "message_id": "538216409876",
  "sender_id": "U4af4980629...",
  "sender_name": "Khun Mae",
  "phone": "0811111111",
  "address": "123 หมู่ 4 ต.หินตั้ง อ.บ้านไผ่ จ.ขอนแก่น 40110",
  "note": "ฝากไว้ที่ป้อม รปภ.",
  "message": "ขอสั่งน้ำดื่ม 600 มล. 2 ลังครับ",
  "lines": [{ "text": "น้ำดื่ม 600 มล.", "quantity": 2, "unit": "ลัง", "code": "WAT-600" }]
}
```

- `channel` is `LINE`, `FACEBOOK` or `OTHER`. `channel` and `message_id` are always needed,
  and so is `message`, `lines` or both. Any other field is refused.
- `message_id` is the chat app's own id of the message. The same one again changes nothing, so
  a program may safely send again after a failure.
- `lines` is for a sender that has already split the message (a form, or an AI). Without it
  IMS reads `message` itself: one product, a number and a unit on each line. In a line only
  `text` is needed.
- `address` is one text. The order form puts it into its fields (house number, subdistrict,
  district, ...) when exactly one place in Thailand fits; otherwise it stays whole in "more
  details".
- `note` is what the customer adds. It becomes the delivery note, which is printed on the
  shipping papers; without an `address` it goes to our own notes.
- `sender_id` is the LINE user id. A customer already linked to that LINE account is found by it.

| Answer | Meaning |
|---|---|
| 201 | Taken in |
| 200 | It was here already (`"repeated": true`) |
| 401 | The key is missing, wrong or deleted |
| 413 | Longer than 64 KB |
| 422 | A field is wrong; the answer names it |
| 429 | More than 30 calls a minute from one address; wait as long as `Retry-After` says |
| 502 | IMS is not running; send again later |

In n8n this is one **HTTP Request** node: method POST, the address above, a *Header Auth*
credential (name `Authorization`, value `Bearer ims_...`) and the JSON body. Turn on *Retry On
Fail*. IMS shows a new key as that whole value, ready to paste. Extra spaces, or `Bearer` twice,
do no harm.

### What IMS fills in, and what it leaves empty

- **Customer:** the one linked to that LINE account; else the one an earlier order from the same
  sender was made for; else the only one with that phone number. Never the walk-in customer
  ("ลูกค้าทั่วไป"), who is nobody in particular.
- **Product:** the one with that SKU or bar code; else the only active product whose name fits.
- **Unit:** the product's own unit, or one of its packs. A unit the product doesn't have leaves
  the quantity empty.
- **Price:** today's list price of that unit.

Where more than one answer fits, the field stays empty for the person. The customer's own words
stand beside every line.

### Who becomes a customer

Nobody becomes a customer by ordering: anybody can type any name and number on the order page. The person who
checks the order decides, and pressing **Create draft order** does it all in one step. If the draft can't be
made, no customer is made either.

- **Nobody we know:** the form starts with a **New customer** card: the name and phone number from the
  order, the ship-to address as the customer's address, and the LINE account linked. Each can be changed or
  unticked, or a customer we have chosen instead. A name the shop has already is refused.
- **A customer we have:** a phone number or an address the customer does not have yet is kept with them,
  unless that is unticked. What is there is never changed.
- **Linking LINE:** offered for an order from the order page whose sender signed in with LINE, or from another
  program that hands in the LINE user id. Whoever uses that account sees every bill of the customer from then
  on, so for a customer we have it is off until a person ticks it. It is refused when the customer is linked
  to another account, and it ends link codes that were still open.
- **The walk-in customer** takes no contact details and no LINE account, here or with a link code: whoever was
  linked to it would see other people's bills. A database constraint (`ck_customers_walk_in_not_linked`) makes sure.

The history of the order says `New customer N` or `Contact details kept with customer N`, and a link is in the
customer's own history as `LINE_LINKED`.

Migration `zi1a00000001` adds `chat_orders.line_name` and that constraint. It first unlinks a walk-in customer
that was linked. Its downgrade drops the names.

A person can also set a message aside ("Not an order") and open it again. A chat order that
became a sales order names it; `from chat order N` is in that order's history.

Migration `za1a00000001` adds the tables `api_keys` and `chat_orders`, `zb1a00000001` the note.
Their downgrades stop while a chat order, or a note, is kept.

## The order page for customers (LINE menu)

`https://<the address of IMS>/shop` is a page for a phone. A button of the shop's LINE menu opens
it, and so does any browser, which is how it is tried on UAT. It works without signing in; signing
in with LINE is optional (below). The customer finds products, picks a unit and how many, says where it goes (or that they come for it), and sends
it. It lands on **Chat orders** with the exact products, and a person makes the draft sales order
from there as for any chat order. `/shop?view=again` opens "my orders", for the menu's "order again"
and "track my order" buttons, and `/shop?view=bills` opens what is left to pay, for its "bills" button.

- **What is on it:** only active products with **Sell on the order page** on (Products → a product →
  Edit), in every unit that has a price. It shows name, category, picture and list price, never
  stock, cost or SKU. Off for every product at first; with none on, the page says the shop takes no
  orders there yet. The heading is the company's name from the company profile.
- **Prices:** the server checks product, unit and price of every line against today's. If one
  changed while the customer was choosing, nothing is taken in and they see the new prices. The
  prices they saw are written in the message staff read; the draft starts from today's list price.
- **Stock:** nothing is reserved until the draft is confirmed. The page tells the customer not to
  pay before the shop has confirmed the total. It adds no delivery fee and no VAT: staff type the
  delivery fee on the draft (below).
- **Sending again:** the page makes one key per order and keeps it until the answer is known. The
  same key again never makes a second order. If the cart was edited in between, the first version
  counts, and the customer is told.
- **Order again:** the customer's own phone remembers the last 10 orders, name, phone and address,
  and can clear them. The server never gives out a name, phone or address. Whoever signed in with
  LINE, or opened the page from Messenger, also sees the last 20 orders of that account, on any phone.

| Address (Next.js) | FastAPI | Limit per address |
|---|---|---|
| `GET /api/public/shop` | `GET /api/v1/shop` | the general one |
| `GET /api/public/shop/images/{id}` (at most 480 x 480, WebP) | `GET /api/v1/shop/images/{id}` | the general one |
| `POST /api/public/shop` | `POST /api/v1/public/shop-orders` | 30 calls a minute |
| `GET /api/public/shop/orders` | `GET /api/v1/public/shop-orders` | 30 calls a minute |
| `GET /api/public/shop/orders/{token}` | `GET /api/v1/public/shop-orders/{token}` | 30 calls a minute |
| `GET /api/public/shop/bills` | `GET /api/v1/public/shop-bills` | 30 calls a minute |
| `POST /api/public/shop/bills/link` | `POST /api/v1/public/shop-bills/link` | 30 calls a minute |
| `GET /api/public/shop/bills/{id}` (the invoice as PDF) | `GET /api/v1/public/shop-bills/{id}/pdf` | 30 calls a minute |
| `GET`, `POST /api/public/shop/pay` (what to pay; sending the slip, at most 10 MB) | `GET`, `POST /api/v1/public/shop-payments` | 30 calls a minute |
| `GET /api/public/line-login` (and `/callback`), `DELETE` signs out | `POST /api/v1/public/line-login/start` and `/finish` | 30 calls a minute |
| `GET /api/public/messenger-login` | `POST /api/v1/public/messenger-login` | 30 calls a minute |

The 30 calls a minute are counted together per address. If only customers' pages are published, `/shop`,
`/api/public/shop` (and below), `/api/public/line-login` (and below), `/api/public/messenger-login`
and `/_next/static` are enough for this one, with `/api/line/webhook` and `/api/messenger/webhook` for the chats.

Migration `zf1a00000001` adds `products.sell_in_line`. Its downgrade stops while a product is on.

### Signing in with LINE (optional)

With `LINE_LOGIN_CHANNEL_ID` and `LINE_LOGIN_CHANNEL_SECRET` set, an order carries the LINE account
that sent it, and what the person calls themselves in LINE. Then staff see which customer it is once that
customer has linked LINE or ordered before, the shop can write to the customer about the order, and the
customer sees their orders on any phone.

- It asks LINE for `openid` and `profile`. Of the profile only the display name is used: it is shown beside
  the typed name on **Chat orders** and kept there. Somebody who gave permission before the name was asked
  for is asked by LINE once more.
- Inside LINE the page signs in by itself (LINE asks once for permission); in another browser it is
  a button on "my orders". Whoever says no can still order: staff find them by phone number.
- The browser goes to LINE and back with a one-time code. Only the server trades it, with the
  channel's secret, for the account, and LINE checks the answer (issuer, channel, expiry, nonce).
  The browser never names an account, and an answer it did not ask for is ignored.
- The result is a signed text in an HttpOnly cookie for 12 hours. It opens that account's orders on
  this page and nothing else; it is not a sign-in to IMS.
- No LINE script runs on the page (LIFF is not used), so the content security policy is unchanged.

In the LINE Developers console: a **LINE Login** channel under the **same provider** as the
Messaging API channel. A LINE user id belongs to a provider: with another provider the messages
below reach nobody, and a channel can't be moved later. Set its callback URL to
`PUBLIC_BASE_URL/api/public/line-login/callback`, link the shop's OA to it, and publish the channel.

### Where an order is

Every order that came in has a link, `PUBLIC_BASE_URL/shop?view=order&order={id}-{32 characters}`,
made like a document link (an HMAC with `SECRET_KEY`, nothing stored). It works for 90 days without
signing in and shows the stage, the goods, the amounts once the order is confirmed, the courier and
the parcel's number, and what is left to pay (below). It never shows a name, a phone number, an address
or the shop's notes. The stages follow the sales order: waiting for the shop, being prepared, ready, sent (or picked up),
cancelled.

### What the customer is told in LINE

| Message | When | Who sends it |
|---|---|---|
| Order received | the order page took an order in: the goods with their prices, where it goes, that the total comes later and not to pay yet, link | the order itself |
| The total | the sales order is confirmed: goods, delivery fee, VAT, total, link | a person, in a preview that opens after **Confirm** |
| Not enough stock | the chat order still waits: the chosen lines and how many are left | a person, on the chat order; the customer answers in the chat |
| Shipped | the goods ship: courier, parcel number, link | the shipment itself; again by a person if the number changes later |
| Slip received | a slip was sent on the page: amount, what it pays, that the shop is checking | the slip itself |
| Money received | a payment notice is closed with a receipt or the paid mark: amount, what it paid, link | the closing itself |
| Money not found | a payment notice is refused: amount, the reason staff wrote | the refusal itself |

Each is one row in the outbox (channel `line`, event `line.order`, or `line.payment` for the last three) and follows
[the sending mode](#sending-mode-outbound_mode): UAT (`simulate`) only records it. The same words
for the same order are queued once, however often the button is pressed; a unique event id in the
database makes sure. A message goes to the account that sent the order, or else to the one linked to
its customer. If there is none, or the person blocked the shop, nothing is sent and the order page
says why. An order without a LINE sign-in on the page gets no "order received",
and one LINE account gets at most five of those in 24 hours, so nobody can use up the quota by ordering. Ordering, sending a slip and
shipping never fail because of a message. An order that is cancelled before the message
leaves cancels the message. Each message counts in the OA's monthly quota: up to five for an order that is
paid with a slip and shipped.

### The delivery fee

**Delivery fee for the customer** on a draft sales order (`delivery_fee`, optional) is added to what
the customer pays: on the order, in the message, in the paid mark, and on the invoice made from the
order, as its shipping charge (with VAT where the company charges VAT). It is not part of the order's
goods total, and stock doesn't know it.

Migration `zg1a00000001` adds `sales_orders.delivery_fee` and the unique index on the event id of
LINE messages. Its downgrade stops while an order has a fee.

### Bills and paying

| What | Who sees it |
|---|---|
| An order the shop has confirmed: what is left, the QR, sending the slip | whoever has the order's link |
| The unpaid invoices of a customer, each as PDF; one or more paid at once | only a LINE or Facebook account linked to that customer |

An account is linked with the code staff make on the customer's page, sent in the chat or typed on
the bills page, or by the person who checks an order sent from it (see "Who becomes a customer"). A phone
number, or an order nobody has linked, never opens anybody's bills.

- **The QR** holds the exact amount left and the company's PromptPay (company profile). It is there
  only when PromptPay is set; the page asks the customer to check the name in the bank app.
- **The slip** is a picture or a PDF, with the amount and the day. It becomes a payment notice that
  waits for the shop. No balance, paid mark or receipt changes.
- **One slip counts once.** The same file, or the same reference in the slip's QR, is refused for
  anything else, also when staff already keep it with a receipt or an order. Sending it again for the
  same thing gives the same notice. After a refusal it may be sent again. A picture
  whose QR can't be read is only known by its file: then the money in the bank is what counts.
- At most 5 slips of one customer, or of one order, wait at a time.

Staff (Admin only) find them under **Money in → Payment notices** (`/payment-notices`), and the bell
counts those that wait. A notice shows the slip, what it pays and money of the same amount that came
into the bank within 7 days and belongs to no document yet, from the imported statements.

| Close it with | When | What happens |
|---|---|---|
| **Make the receipt** beside the money | the statement has it | an ordinary receipt for those invoices, matched to that bank transaction; the amounts must agree |
| **This slip is receipt ...** | someone recorded the money before | the notice points to that receipt |
| **Mark the order as paid** | the order has no invoice yet | the paid mark of the order, after ticking that the money was seen; no receipt, nothing in the ledger |
| **Can't confirm it** | the money is not there | a reason, which the customer reads in their chat and on the page |

`POST /api/v1/payment-receipts` with a `payment_notice_id` needs a `bank_transaction_id` too, so a slip alone
never makes a receipt: a slip can be forged, money in the bank can't. The slip is then kept with the receipt or the order.

Migration `zh1a00000001` adds `payment_notices` and `payment_notice_invoices`. Its downgrade stops
while a notice is kept.

## Facebook Messenger

Customers of the shop's Facebook Page order on the same page (`/shop`) and get the same messages, in the
Page's Messenger chat. Everything above about the order page, the link of an order, bills and slips holds
for them too. LINE keeps working beside it; either one can be set up without the other.

Written from Meta's documentation as read on 30 December 2026 (Messenger Platform, Graph API v26.0) and
tested against a stand-in. **Nothing has been tried against Meta itself yet**: try it with a test Page on
UAT first.

### In the chat

| The customer | Gets |
|---|---|
| presses **Get Started** | a greeting with buttons: order, my orders, talk to the shop |
| presses **สั่งสินค้า** (the menu, or the order page's link `m.me/{page}?ref=order`) | a button of their own that opens the order page |
| presses **ออเดอร์ของฉัน** | where the latest order is, with a button to it |
| presses **ชำระเงินและแจ้งโอน** | what is left to pay, with a button to pay |
| sends a link code (`IMS-...`) | their account is linked to the customer, as in LINE |
| writes anything else | nothing from IMS: staff answer in the Page's inbox |

Answers are queued (channel `messenger`, event `messenger.reply`), put together when they are sent, and
dropped after 15 minutes. `simulate` calls nobody, so on UAT the buttons get no answer.

**Who orders.** Messenger has no sign-in like LINE's. The button's address holds a key, signed with
`SECRET_KEY`, that says which account it was made for. It opens the page as that account for 24 hours and
leaves a 12 hour cookie, like the LINE sign-in. Somebody who passes the address on lets others order in
their name and see their orders, and their bills once they are linked. So the cart says whose name it is, with a way out (**Not me**), and
the "order received" message in Messenger leaves the address out. No script of Meta runs on the page (Messenger
Extensions is not used), so the content security policy is unchanged.

**The name on Facebook** is read after the first answer and shown on **Chat orders**, when Meta lets the
app ask for it (*Business Asset User Profile Access*). Without it everything else works.

### The 24 hours

| Since the customer last wrote or pressed a button | What can be sent |
|---|---|
| less than 24 hours | any message, with buttons |
| more | only message templates Meta has approved: order received, total, shipped, slip received, money received, money not found |

- `messenger_contacts.last_message_at` keeps when that was. The order page of staff says until when any
  message can go, and shows the words that would really be sent.
- **Not enough stock** has no template, because it asks for an answer: later than 24 hours staff
  ask by hand in the Page's inbox, which Meta allows for 7 days.
- Until `MESSENGER_TEMPLATES_APPROVED=true` nothing goes out after the 24 hours: a person who presses the
  button is told why, and a message the system sends by itself is left out (or **Cancelled**, if the time
  passed while it waited).
- Meta has no key against sending twice: when its answer to a message gets lost, the retry can arrive a second time.

### Setting it up

Who can be reached grows in two steps. With *standard access* only people who have a role in the Meta app
(administrator, developer, tester) can use it: enough for UAT. For real customers Meta asks for *advanced
access* to `pages_messaging`: App Review, and business verification. App Review also asks for a privacy policy
address and a way for people to ask for their data to be deleted; that page is not part of IMS yet.

1. At Meta for Developers, make an app of type Business, add **Messenger**, and connect the shop's Page. Take the
   Page access token (it needs `pages_messaging`, `pages_manage_metadata` and, for the templates, the
   permission Meta's page calls `page_utility_messaging`) and the app secret.
2. Put the settings below in the server's environment file and restart the API.
3. In the app's Messenger settings, set the callback URL to `PUBLIC_BASE_URL/api/messenger/webhook` (the
   Integrations page shows it) with the verify token. It must be reachable from the internet over https. Subscribe to
   `messages`, `messaging_postbacks` and `messaging_referrals`.
4. Run `python -m app.messenger_setup` once in the API container. It sets the greeting, the Get Started button
   and the menu, subscribes the Page, and sends Meta the templates that are missing. `--check` changes nothing and says
   how far Meta is.
5. When every template is `APPROVED`, set `MESSENGER_TEMPLATES_APPROVED=true` and restart the API.

| Setting | Meaning |
|---|---|
| `MESSENGER_PAGE_ID` | the number of the Page |
| `MESSENGER_PAGE_ACCESS_TOKEN` | sends messages as the Page. Only ever sent in a header, never in an address |
| `MESSENGER_APP_SECRET` | checks `X-Hub-Signature-256` on every webhook call |
| `MESSENGER_VERIFY_TOKEN` | a word of your own that Meta repeats when the callback URL is set |
| `MESSENGER_TEMPLATES_APPROVED` | `false` until step 5 |

Set the first four together, with `PUBLIC_BASE_URL`, or none: production refuses to start with some of them. An
approved template can't be changed here: new words need a new name in `app/services/messenger_api.py` and a
new approval.

Meta's answers: a refused token, a person who blocked the Page and a refused request fail at once, with
the reason in the log; a busy server, a rate limit or a timeout is retried like a webhook. If the webhook fails for an
hour Meta stops calling it, and it has to be switched on again in the app.

### What is kept

`messenger_contacts`: the account's number at this Page, the name Facebook gave, and when they last wrote. What people
write is not kept. The number is never shown to staff; the only place it leaves the server is inside the signed key
of that person's own button, and it works at this Page only. A customer can be
linked to one Facebook account beside a LINE one (`customers.messenger_user_id`), never the walk-in
customer; **Unlink Facebook** on the customer's page undoes it.

Migration `zj1a00000001` adds `messenger_contacts`, `customers.messenger_user_id` and `messenger_linked_at`,
`payment_notices.messenger_user_id` and the outbox channel `messenger`. It changes no data. Its downgrade stops
once somebody has written to the Page or a Messenger message was queued.

## Not yet

IMS does not turn what people type in LINE or Facebook into orders by itself: a program such as n8n has to hand
those in, and it needs a way to reach this address. Documents (PDF links) go by email and LINE, not by Messenger.
