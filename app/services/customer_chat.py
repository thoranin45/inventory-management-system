"""The chat a customer has with the shop, LINE or Facebook Messenger, and telling them something there.

An :class:`Account` is who the customer is in that chat. What the shop tells them is one :class:`News`,
whatever the chat: LINE gets the words with the addresses in them, Messenger the words with buttons.

LINE takes a message at any time, until the person blocks the shop. Meta lets the shop write freely only for
24 hours after the person last wrote or pressed a button in Messenger. After that it takes nothing but message
templates it has approved (messenger_api.TEMPLATES), so news has one of those too.
"""
import re
from datetime import datetime, timedelta, timezone
from typing import NamedTuple
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models import ChatOrder, Customer, MessengerContact, OutboxMessage

LINE, FACEBOOK = "LINE", "FACEBOOK"
OUTBOX_CHANNEL = {LINE: "line", FACEBOOK: "messenger"}
LINE_USER_ID = re.compile(r"U[0-9a-f]{32}")
FACEBOOK_USER_ID = re.compile(r"[0-9]{1,32}")
# A minute less than Meta gives: a message must not arrive there just after.
MESSENGER_WINDOW = timedelta(hours=23, minutes=59)
BUTTON_TEXT = 640  # the most characters Messenger takes above buttons
_ID_COLUMN = {LINE: "line_user_id", FACEBOOK: "messenger_user_id"}


class CancelSend(Exception):
    """The message must not be sent any more."""


class Account(NamedTuple):
    channel: str  # LINE | FACEBOOK, as ChatOrder.channel
    user_id: str


class Link(NamedTuple):
    button: str  # at most 20 characters
    url: str
    said: str | None = None  # what stands before the address in LINE; without it LINE leaves the link out


class Template(NamedTuple):
    """A message template Meta has approved, with what goes into it."""

    name: str
    values: tuple[str, ...]
    suffix: str | None = None  # the end of its button's address


class News(NamedTuple):
    text: str
    links: tuple[Link, ...] = ()
    template: Template | None = None


class Reach(NamedTuple):
    account: Account | None = None
    state: str = "NONE"  # NONE | LINKED | BLOCKED | LATE (Messenger, and the 24 hours have passed)
    until: datetime | None = None  # Messenger: the end of the 24 hours


# ---------------------------------------------------------------- whose account


def account_of_order(db: Session, row: ChatOrder) -> Account | None:
    """Who sent a chat order, when they can be written to. A Facebook number counts only when our Page has
    heard from it: another program may hand in any."""
    sender = row.sender_id or ""
    if row.channel == LINE and LINE_USER_ID.fullmatch(sender):
        return Account(LINE, sender)
    if row.channel == FACEBOOK and FACEBOOK_USER_ID.fullmatch(sender) and contact_of(db, sender):
        return Account(FACEBOOK, sender)
    return None


def contact_of(db: Session, user_id: str) -> MessengerContact | None:
    return db.scalar(select(MessengerContact).where(MessengerContact.user_id == user_id))


def linked_id(customer: Customer, channel: str) -> str | None:
    return getattr(customer, _ID_COLUMN[channel])


def linked_to(account: Account):
    """The condition that a customer is linked to this account."""
    return getattr(Customer, _ID_COLUMN[account.channel]) == account.user_id


def account_of_customer(customer: Customer | None) -> Account | None:
    """The one to write to when an order came from none: LINE first, where a message can always be sent."""
    return next((Account(channel, linked_id(customer, channel)) for channel in (LINE, FACEBOOK)
                 if linked_id(customer, channel)), None) if customer else None


# ---------------------------------------------------------------- can they be told


def reach(db: Session, account: Account | None, now: datetime | None = None) -> Reach:
    """Whether a person blocked the shop is known only of a linked LINE account."""
    if account is None:
        return Reach()
    if account.channel == LINE:
        blocked = db.scalar(select(Customer.id).where(linked_to(account), Customer.line_unfollowed_at.is_not(None)).limit(1))
        return Reach(account, "BLOCKED" if blocked else "LINKED")
    contact = contact_of(db, account.user_id)
    if contact is None:
        return Reach()
    until = contact.last_message_at + MESSENGER_WINDOW
    return Reach(account, "LINKED" if (now or datetime.now(timezone.utc)) < until else "LATE", until)


def state_for(reached: Reach, *, templated: bool) -> str:
    """``LINKED`` when they can be told, else why not. ``templated``: there is a template for it."""
    if reached.state == "LATE" and templated and settings.messenger_templates_approved:
        return "LINKED"
    return reached.state


def can_send(channel: str) -> bool:
    configured = settings.line_configured if channel == LINE else settings.messenger_configured
    return bool(settings.public_base_url and settings.outbound_mode != "off"
                and (settings.outbound_mode == "simulate" or configured))


# ---------------------------------------------------------------- telling them, once


def words_of(news: News, channel: str) -> str:
    """The text the customer reads, and what makes one message differ from another."""
    if channel == FACEBOOK:
        return news.text
    return "\n".join([news.text, *(f"\n{link.said}: {link.url}" for link in news.links if link.said)])


def _content(news: News, channel: str) -> dict:
    if channel == LINE:
        return {"text": words_of(news, LINE)}
    return {"text": news.text, "buttons": [{"type": "web_url", "title": link.button, "url": link.url} for link in news.links],
            "template": news.template and news.template._asdict()}


def queue(db: Session, account: Account, about: str, event_id: UUID, news: News, payload: dict) -> int | None:
    """One outbox row; None when this very message is there already. No user id is kept with it: it is looked
    up when sending, so an unlink in between stops it. The caller owns the transaction."""
    channel = OUTBOX_CHANNEL[account.channel]
    return add_once(db, channel, f"{channel}.{about}", event_id, {**payload, **_content(news, account.channel)})


def add_once(db: Session, channel: str, event_type: str, event_id: UUID, payload: dict) -> int | None:
    return db.execute(
        insert(OutboxMessage).values(channel=channel, event_type=event_type, event_id=event_id, payload=payload)
        .on_conflict_do_nothing(index_elements=["event_id"],
                                index_where=or_(OutboxMessage.channel == "line", OutboxMessage.channel == "messenger"))
        .returning(OutboxMessage.id)).scalar_one_or_none()


def recipient(reached: Reach, channel: str) -> str:
    """The user id to send a queued message to. Raises :class:`CancelSend` when it must not go out any more.
    Whether the 24 hours have passed decides only how it is sent."""
    app = "LINE" if channel == LINE else "Facebook"
    if reached.account is None or reached.account.channel != channel:
        raise CancelSend(f"The customer is no longer linked to {app}")
    if reached.state == "BLOCKED":
        raise CancelSend("The customer blocked or removed the shop's LINE account")
    return reached.account.user_id
