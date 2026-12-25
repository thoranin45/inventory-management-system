"""/api/v1/counter-shifts: a shift belongs to whoever opened it. Only an admin sees all of them."""
from fastapi import APIRouter, Depends, status

from app.core.dependencies import CounterUser, DatabaseSession, require_admin
from app.core.pagination import ListParams, list_params, phase8_json
from app.schemas.counter_shift_schema import CashMoveInput, ShiftCloseInput, ShiftOpenInput
from app.services import counter_shift_service as service

router = APIRouter(prefix="/counter-shifts", tags=["Counter shifts"])


def _ok(message: str, data) -> dict:
    return {"success": True, "message": message, "data": phase8_json(data)}


@router.get("", dependencies=[Depends(require_admin)])
def list_shifts(db: DatabaseSession, params: ListParams = Depends(list_params)):
    return service.list_shifts_service(db, params)


@router.post("", status_code=status.HTTP_201_CREATED)
def open_shift(data: ShiftOpenInput, db: DatabaseSession, user: CounterUser):
    return _ok("Shift opened", service.open_shift_service(db, data.opening_cash, user))


@router.get("/mine")
def my_shift(db: DatabaseSession, user: CounterUser):
    """The user's open shift, or nothing. It never says what should be in the drawer."""
    return _ok("Shift retrieved", service.my_shift(db, user))


@router.post("/mine/cash")
def move_cash(data: CashMoveInput, db: DatabaseSession, user: CounterUser):
    return _ok("Cash recorded", service.move_cash_service(db, data, user))


@router.get("/{shift_id}", dependencies=[Depends(require_admin)])
def shift_detail(shift_id: int, db: DatabaseSession):
    return _ok("Shift retrieved", service.shift_detail_service(db, shift_id))


@router.post("/{shift_id}/close")
def close_shift(shift_id: int, data: ShiftCloseInput, db: DatabaseSession, user: CounterUser):
    """A cashier closes their own shift; an admin any, for somebody who went home."""
    return _ok("Shift closed", service.close_shift_service(db, shift_id, data, user))
