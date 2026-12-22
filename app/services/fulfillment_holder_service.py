"""Pick and pack: one worker per order, and one effect per scan.

Holder
- The first scan or undo that counts makes its user the order's holder for the
  current phase. Starting to pick does not: a supervisor may start orders that
  others pick.
- While an order is held, only the holder scans, undoes or completes it.
  Anyone else gets 409 ``FULFILLMENT_HELD_BY_OTHER`` and nothing changes.
- Completing the phase or cancelling the order frees it. The holder or an admin
  can release it, and an admin can take it over. Counts never change with the
  holder.
- Orders have no holder until someone scans, including those that were already
  being picked when this was introduced.

One effect per scan
- A scan or undo may carry an ``Idempotency-Key``. The first one that counts is
  recorded with its result, in the same transaction as the count. The same key
  with the same request, from the same user, gets that result again and counts
  nothing, even after the order has moved on.
- A rejected scan is not recorded: it changed nothing, and the same key is
  judged again.

Every function here needs the sales-order row lock. The two services at the end
take it themselves. The token-based claims in ``fulfillment_integrity_service``
use the same columns and stay unmounted.
"""
import hashlib
import json
from datetime import datetime, timezone

from app.core.exceptions import AppException
from app.core.quantity import encode_quantities, quantity_text
from app.core.unit_of_work import UnitOfWork
from app.models import AuditLog, FulfillmentAttemptReceipt

HELD_BY_OTHER = "FULFILLMENT_HELD_BY_OTHER"
KEY_CONFLICT = "Idempotency-Key already used with a different payload"  # the sales return answers the same
PHASE_OF_STATUS = {"PICKING": "PICK", "PACKING": "PACK"}


def _is_admin(user) -> bool:
    return str(user.role or "").strip().lower() == "admin"


def _set_holder(order, user_id: int | None, phase: str | None) -> None:
    """Every change of holder raises the epoch; it never goes back."""
    order.fulfillment_claim_epoch += 1
    order.fulfillment_claim_token_hash = None
    order.fulfillment_claim_user_id = user_id
    order.fulfillment_claim_phase = phase
    order.fulfillment_claim_acquired_at = datetime.now(timezone.utc) if user_id is not None else None


def require_free_or_mine(order, user, phase: str) -> None:
    """Refuse when someone else holds this phase. Another phase is left to the state check."""
    if (order.fulfillment_claim_user_id is not None and order.fulfillment_claim_phase == phase
            and order.fulfillment_claim_user_id != user.id):
        raise AppException(HELD_BY_OTHER, 409)


def hold_if_free(order, user, phase: str) -> None:
    if order.fulfillment_claim_user_id is None:
        _set_holder(order, user.id, phase)


def free_order(order) -> None:
    if order.fulfillment_claim_user_id is not None:
        _set_holder(order, None, None)


def holder_view(order, usernames: dict[int, str]) -> dict | None:
    """Who is working on the order now, for the order detail and the queues."""
    if order.fulfillment_claim_user_id is None:
        return None
    return {"user_id": order.fulfillment_claim_user_id,
            "username": usernames.get(order.fulfillment_claim_user_id),
            "since": order.fulfillment_claim_acquired_at}


# --------------------------------------------------------------- one effect per scan


def request_fingerprint(sales_order_id: int, operation: str, data) -> str:
    """What the request asks for. ``1``, ``1.0`` and an omitted quantity are the same."""
    payload = {"version": 2, "sales_order_id": sales_order_id, "operation": operation,
               "barcode": getattr(data, "barcode", None), "allocation_id": data.allocation_id,
               "quantity": quantity_text(data.quantity)}
    return hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":"),
                                     ensure_ascii=False).encode("utf-8")).hexdigest()


def find_recorded_result(repo, order, user, operation_key: str, fingerprint: str) -> dict | None:
    receipt = repo.get_fulfillment_receipt(order.id, operation_key)
    if receipt is None:
        return None
    if receipt.request_fingerprint != fingerprint or receipt.created_by_user_id != user.id:
        raise AppException(KEY_CONFLICT, 409)
    return receipt.response_snapshot


def record_result(repo, order, user, operation: str, operation_key: str, fingerprint: str, result: dict) -> None:
    repo.create_fulfillment_receipt(FulfillmentAttemptReceipt(
        sales_order_id=order.id, operation_key=operation_key, operation_type=operation,
        claim_epoch=order.fulfillment_claim_epoch, request_fingerprint=fingerprint, outcome="APPLIED",
        allocation_id=result["allocation_id"], response_snapshot=encode_quantities(result),
        created_by_user_id=user.id))


# --------------------------------------------------------------- release and takeover


def _locked_order(repo, sales_order_id: int):
    order = repo.get_sales_order_by_id_for_update(sales_order_id)
    if order is None:
        raise AppException("Sales Order not found", 404)
    return order


def _audit(db, order, user, action: str, previous: str | None) -> None:
    db.add(AuditLog(username=user.username, action=action, table_name="sales_orders", record_id=order.id,
                    description=f"{order.so_number}: {order.status}. Was held by {previous or 'nobody'}."))


def _holder_result(order, holder: dict | None) -> dict:
    return {"sales_order_id": order.id, "so_number": order.so_number, "status": order.status,
            "fulfillment_holder": holder}


def release_fulfillment_service(db, repo, sales_order_id: int, current_user) -> dict:
    """Free the order for the next worker. A repeat finds it free already and changes nothing."""
    with UnitOfWork(db):
        order = _locked_order(repo, sales_order_id)
        holder_id = order.fulfillment_claim_user_id
        if holder_id is not None:
            if holder_id != current_user.id and not _is_admin(current_user):
                raise AppException(HELD_BY_OTHER, 409)
            previous = repo.usernames([holder_id]).get(holder_id)
            free_order(order)
            _audit(db, order, current_user, "RELEASE_FULFILLMENT", previous)
        return _holder_result(order, None)


def take_over_fulfillment_service(db, repo, sales_order_id: int, current_user) -> dict:
    """An admin becomes the holder. A repeat finds the admin holding it and changes nothing."""
    with UnitOfWork(db):
        order = _locked_order(repo, sales_order_id)
        phase = PHASE_OF_STATUS.get(order.status)
        if phase is None:
            raise AppException(f"Sales Order state conflict: {order.status}; requires PICKING, PACKING", 409)
        holder_id = order.fulfillment_claim_user_id
        if holder_id != current_user.id:
            previous = repo.usernames([holder_id]).get(holder_id) if holder_id is not None else None
            _set_holder(order, current_user.id, phase)
            _audit(db, order, current_user, "TAKE_OVER_FULFILLMENT", previous)
        return _holder_result(order, holder_view(order, {current_user.id: current_user.username}))
