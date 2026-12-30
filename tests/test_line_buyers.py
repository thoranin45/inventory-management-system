"""Who ordered in LINE becomes a customer: made or completed with the draft, and never the walk-in customer."""
from uuid import uuid4

import pytest
from alembic import command
from sqlalchemy import select, text, update
from sqlalchemy.exc import IntegrityError

from app.models import WALK_IN_NAME, AuditLog, ChatOrder, Customer, SalesOrder
from app.services import counter_sale_service
from app.services import line_login_service as login
from tests.conftest import TestingSessionLocal
from tests.test_chat_orders import CHATS, _received, key  # noqa: F401
from tests.test_general_ledger_migration import _move, _objects
from tests.test_line_oa import OTHER_USER, USER, clean_outbox, line  # noqa: F401
from tests.test_line_orders import LOGIN, Line, _sent, _session, goods, line_login, nobody_is_linked  # noqa: F401
from tests.test_migrations import migration_engine  # noqa: F401
from tests.test_payment_notices import BILLS
from tests.test_product_units import API, _customer, _data, _line, _refused

ADDRESS = {"house_no": "99/9", "road": "ตัวอย่าง", "district": "เมือง", "province": "ขอนแก่น", "postal_code": "40000"}
PRINTED = "99/9 ถนนตัวอย่าง อำเภอเมือง จังหวัดขอนแก่น 40000"


@pytest.fixture
def chat(client, line_login, goods) -> dict:  # noqa: F811
    return _sent(client, goods)


@pytest.fixture
def walk_in(db_session) -> Customer:
    customer = counter_sale_service._walk_in_customer(db_session)
    db_session.commit()
    return customer


def _somebody() -> str:
    """A LINE account that never ordered before."""
    return f"U{uuid4().hex}"


def _name() -> str:
    return f"คุณตัวอย่าง {uuid4().hex[:8]}"


def _order(client, headers, chat, goods, **who):  # noqa: F811
    return client.post(f"{CHATS}/{chat['id']}/sales-order", headers=headers,
                       json={"sales_channel": "LINE", "items": [_line(goods, 1)], **who})


def _seen(client, headers, chat) -> dict:
    return _data(client.get(f"{CHATS}/{chat['id']}", headers=headers))


def _saved(db_session, **fields) -> Customer:
    customer = Customer(customer_name=_name(), **fields)
    db_session.add(customer)
    db_session.commit()
    return customer


# --- what LINE calls them -----------------------------------------------------------------

@pytest.mark.parametrize("name, kept", [
    ("Boss 🔥", "Boss 🔥"), ("  สมชาย\x00 ", "สมชาย"), ("ก" * 60, "ก" * 30), (None, None), ("", None), (7, None), ("\ud800", None),
])
def test_the_shop_sees_what_line_calls_them(client, admin_headers, line_login, goods, monkeypatch, name, kept):  # noqa: F811
    monkeypatch.setattr(login, "http_transport", Line(name=name))
    state = _data(client.post(f"{LOGIN}/start"))["state"]
    session = _data(client.post(f"{LOGIN}/finish", json={"code": "x", "state": state}))["session"]
    assert len(session) < 300 and login.account_of(session) == (USER, kept)
    monkeypatch.setattr("tests.test_line_orders._session", lambda user: {"X-Shop-Session": session})
    seen = _seen(client, admin_headers, _sent(client, goods))
    assert (seen["sender_name"], seen["line_name"], seen["line_account"]) == ("คุณตัวอย่าง", kept, True)


def test_the_list_finds_them_by_their_line_name(client, admin_headers, chat, db_session):
    name = uuid4().hex
    db_session.execute(update(ChatOrder).where(ChatOrder.id == chat["id"]).values(line_name=name))
    db_session.commit()
    found = _data(client.get(CHATS, headers=admin_headers, params={"search": name}))["items"]
    assert [(o["id"], o["line_name"]) for o in found] == [(chat["id"], name)]


# --- a new customer -----------------------------------------------------------------------

def test_a_new_customer_is_made_and_linked_with_the_draft(client, admin_headers, line_login, goods, db_session):  # noqa: F811
    user = _somebody()
    chat = _sent(client, goods, user=user, phone="02-765-4321")
    assert _seen(client, admin_headers, chat)["customer"] is None
    name = _name()
    made = _data(_order(client, admin_headers, chat, goods, link_line=True, new_customer={
        "customer_name": f" {name} ", "phone": "081-111-1111", "address_parts": ADDRESS}), 201)
    order = db_session.get(SalesOrder, made["sales_order_id"])
    customer = db_session.get(Customer, order.customer_id)
    assert (customer.customer_name, customer.phone, customer.address) == (name, "081-111-1111", PRINTED)
    assert (customer.customer_type, customer.address_province, customer.line_user_id) == ("INDIVIDUAL", "ขอนแก่น", user)
    assert order.ship_to["address"] == PRINTED
    said = dict(db_session.execute(select(AuditLog.action, AuditLog.description).where(
        ((AuditLog.table_name == "customers") & (AuditLog.record_id == customer.id))
        | ((AuditLog.action == "CREATE_SALES_ORDER") & (AuditLog.record_id == order.id)))).all())
    assert said["LINE_LINKED"] == f"Customer {customer.id} linked to LINE from chat order {chat['id']}"
    assert said["CREATE_SALES_ORDER"].endswith(f"New customer {customer.id}. From chat order {chat['id']}")

    # they see their bills at once, and the next order knows them
    assert _data(client.get(BILLS, headers=_session(user)))["linked"] is True
    guess = _seen(client, admin_headers, _sent(client, goods, user=user))["customer"]
    assert (guess["id"], guess["why"], guess["line_status"]) == (customer.id, "LINE", "LINKED")


def test_a_draft_that_cannot_be_made_leaves_no_customer(client, admin_headers, chat, goods, db_session):  # noqa: F811
    name = _name()
    response = _order(client, admin_headers, chat, goods, link_line=True, new_customer={"customer_name": name},
                      items=[{"product_id": 999999999, "quantity": "1", "unit_price": "1.00"}])
    assert response.status_code == 404 and _seen(client, admin_headers, chat)["status"] == "NEW"
    assert db_session.scalar(select(Customer.id).where(Customer.customer_name == name)) is None
    # nor does a name the shop has already
    _refused(_order(client, admin_headers, chat, goods, new_customer={"customer_name": _saved(db_session).customer_name}),
             "already exists")
    assert _seen(client, admin_headers, chat)["status"] == "NEW"


@pytest.mark.parametrize("who", [
    {}, {"customer_id": 1, "new_customer": {"customer_name": "ก"}}, {"new_customer": {"customer_name": " "}},
    {"new_customer": {"customer_name": "ก", "customer_type": "JURISTIC"}},
    {"new_customer": {"customer_name": "ก"}, "customer_contact": {"phone": "1"}},
    {"new_customer": {"customer_name": "ก", "address_parts": {"line": "ก" * 300, "building": "ข" * 150, "soi": "ค" * 60}}},
])
def test_one_customer_who_makes_sense(client, admin_headers, chat, goods, who):  # noqa: F811
    assert _order(client, admin_headers, chat, goods, **who).status_code == 422


# --- a customer the shop has --------------------------------------------------------------

def test_contact_details_fill_only_what_is_empty(client, admin_headers, line_login, goods, db_session):  # noqa: F811
    known, empty = _saved(db_session, phone="02-000-0000", address="ที่อยู่เดิม"), _saved(db_session, phone="089-999-0001")
    contact = {"phone": "081-111-1111", "address_parts": ADDRESS}
    for customer, kept in ((known, ("02-000-0000", "ที่อยู่เดิม")), (empty, ("089-999-0001", PRINTED))):
        chat = _sent(client, goods)
        _data(_order(client, admin_headers, chat, goods, customer_id=customer.id, customer_contact=contact), 201)
        db_session.refresh(customer)
        assert (customer.phone, customer.address) == kept
        assert customer.line_user_id is None, "only when a person says so"
    guess = _seen(client, admin_headers, _sent(client, goods))["customer"]
    assert guess == {"id": empty.id, "customer_name": empty.customer_name, "phone": "089-999-0001", "address": PRINTED,
                     "line_status": "NONE", "messenger_status": "NONE", "why": "BEFORE"}


def test_a_person_can_link_the_account_an_order_came_from(client, admin_headers, chat, goods, line, db_session):  # noqa: F811
    customer = _saved(db_session)
    code = _data(client.post(f"{API}/integrations/line/customers/{customer.id}/link-code", headers=admin_headers), 201)["code"]
    _data(_order(client, admin_headers, chat, goods, customer_id=customer.id, link_line=True), 201)
    db_session.refresh(customer)
    assert customer.line_user_id == USER
    # the code that was open would give the customer to somebody else
    _refused(client.post(f"{BILLS}/link", headers=_session(OTHER_USER), json={"code": code}), "no longer works", 422)

    # the same account again is fine, another one takes nothing over
    _data(_order(client, admin_headers, _sent(client, goods), goods, customer_id=customer.id, link_line=True), 201)
    theirs = _sent(client, goods, user=OTHER_USER)
    _refused(_order(client, admin_headers, theirs, goods, customer_id=customer.id, link_line=True), "another LINE account")
    db_session.refresh(customer)
    assert customer.line_user_id == USER and _seen(client, admin_headers, theirs)["status"] == "NEW"


def test_only_an_order_from_a_line_account_links_one(client, admin_headers, key, line_login, goods):  # noqa: F811
    customer_id = _customer(client, admin_headers)
    for chat in (_sent(client, goods, user=None), _received(client, key, admin_headers, channel="FACEBOOK", sender_id=USER),
                 _received(client, key, admin_headers, sender_id="somebody")):
        assert _seen(client, admin_headers, chat)["line_account"] is False
        _refused(_order(client, admin_headers, chat, goods, customer_id=customer_id, link_line=True), "did not come from")


# --- the walk-in customer is nobody -------------------------------------------------------

def test_the_walk_in_customer_is_never_the_guess(client, admin_headers, line_login, goods, walk_in, db_session):  # noqa: F811
    buyer = _customer(client, admin_headers)
    for customer_id in (buyer, walk_in.id):
        _data(_order(client, admin_headers, _sent(client, goods), goods, customer_id=customer_id), 201)
    guess = _seen(client, admin_headers, _sent(client, goods))["customer"]
    assert (guess["id"], guess["why"]) == (buyer, "BEFORE"), "the last one with a name"

    user = _somebody()
    _data(_order(client, admin_headers, _sent(client, goods, user=user), goods, customer_id=walk_in.id), 201)
    assert _seen(client, admin_headers, _sent(client, goods, user=user, phone="02-765-4321"))["customer"] is None


@pytest.mark.parametrize("marked", [True, False])
def test_the_walk_in_customer_is_never_linked(client, admin_headers, chat, goods, line, walk_in, marked, db_session):  # noqa: F811
    code = f"{API}/integrations/line/customers/{walk_in.id}"
    name = walk_in.customer_name
    db_session.execute(update(Customer).where(Customer.id == walk_in.id).values(customer_name=_name(), is_walk_in=False))
    db_session.commit()
    open_code = _data(client.post(f"{code}/link-code", headers=admin_headers), 201)["code"]
    # by its mark, and by its name before the first counter sale has marked it
    db_session.execute(update(Customer).where(Customer.id == walk_in.id).values(
        customer_name=name if not marked else "เงินสด", is_walk_in=marked))
    db_session.commit()
    try:
        assert _data(client.get(code, headers=admin_headers))["can_link"] is False
        assert _data(client.get(f"{API}/customers/{walk_in.id}", headers=admin_headers))["stands_for_everybody"] is True
        _refused(client.post(f"{code}/link-code", headers=admin_headers), "stands for everybody")
        _refused(client.post(f"{BILLS}/link", headers=_session(), json={"code": open_code}), "no longer works", 422)
        _refused(_order(client, admin_headers, chat, goods, customer_id=walk_in.id, link_line=True), "stands for everybody")
        _refused(_order(client, admin_headers, chat, goods, customer_id=walk_in.id, customer_contact={"phone": "1"}),
                 "no contact details")
        assert _data(client.get(BILLS, headers=_session()))["linked"] is False
    finally:
        db_session.execute(update(Customer).where(Customer.id == walk_in.id).values(customer_name=name, is_walk_in=True))
        db_session.commit()
    with TestingSessionLocal() as db, pytest.raises(IntegrityError, match="ck_customers_walk_in_not_linked"):
        db.execute(update(Customer).where(Customer.id == walk_in.id).values(line_user_id=USER))


def test_a_linked_customer_who_becomes_the_walk_in_one_loses_the_link(db_session, walk_in):
    db_session.execute(update(Customer).where(Customer.customer_name == WALK_IN_NAME).values(
        customer_name="เดิม", is_walk_in=False))
    named = Customer(customer_name=WALK_IN_NAME, line_user_id=USER)
    db_session.add(named)
    db_session.commit()
    assert counter_sale_service._walk_in_customer(db_session).id == named.id
    db_session.commit()
    db_session.refresh(named)
    assert (named.is_walk_in, named.line_user_id) == (True, None)


# --- the migration ------------------------------------------------------------------------

def test_migration_and_the_way_back(migration_engine):  # noqa: F811
    _move(migration_engine, "zh1a00000001")
    before = _objects(migration_engine)
    with migration_engine.begin() as connection:
        connection.execute(text(
            "INSERT INTO customers (id, customer_name, is_walk_in, line_user_id, line_linked_at) VALUES "
            f"(1, 'เงินสด', true, '{USER}', now()), (2, '{WALK_IN_NAME}', false, '{USER}', now()), (3, 'ก', false, '{USER}', now())"))
        connection.execute(text("INSERT INTO chat_orders (channel, message_id, source, message) VALUES ('LINE', '1', 'n8n', 'x')"))
    _move(migration_engine, "zi1a00000001")
    with migration_engine.begin() as connection:
        linked = connection.execute(text("SELECT id FROM customers WHERE line_user_id IS NOT NULL OR line_linked_at IS NOT NULL"))
        assert linked.scalars().all() == [3]
        assert connection.execute(text("SELECT line_name FROM chat_orders")).scalar() is None
    _move(migration_engine, "zh1a00000001", command.downgrade)
    assert _objects(migration_engine) == before
