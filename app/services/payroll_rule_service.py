"""The social security and tax rates, each set from a month on (``payroll_rule_sets``).

Someone looks them up and records it; until then no pay run with employees can be confirmed. A change takes the
check away again. Confirmed and paid runs keep the amounts they were confirmed with; drafts follow the rates.
"""
from fastapi import status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.exceptions import AppException
from app.core.pagination import phase8_json
from app.core.unit_of_work import UnitOfWork
from app.models import AuditLog, PayrollRuleSet, User
from app.schemas.payroll_schema import RuleSetCheck, RuleSetInput
from app.services import pay_run_service


def _error(message: str, code: int = status.HTTP_409_CONFLICT):
    raise AppException(message=message, status_code=code)


def _audit(db: Session, user: User, action: str, rules: PayrollRuleSet, detail: str) -> None:
    db.add(AuditLog(username=user.username, action=action, table_name="payroll_rule_sets", record_id=rules.id,
                    description=f"{rules.kind} from {rules.effective_from:%Y-%m}: {detail}"[:500]))


def list_rules_service(db: Session) -> dict:
    rows = db.execute(select(PayrollRuleSet).order_by(PayrollRuleSet.kind, PayrollRuleSet.effective_from)).scalars()
    return phase8_json({"items": [{
        "id": row.id, "kind": row.kind, "effective_from": row.effective_from, "data": row.data, "source": row.source,
        "checked_by_name": row.checked_by_name, "checked_at": row.checked_at,
    } for row in rows]})


def _locked(db: Session, rule_id: int) -> PayrollRuleSet:
    pay_run_service.lock_payroll(db)
    rules = db.get(PayrollRuleSet, rule_id, populate_existing=True)
    if rules is None:
        _error("Rates not found", status.HTTP_404_NOT_FOUND)
    return rules


def save_rules_service(db: Session, data: RuleSetInput, user: User) -> dict:
    with UnitOfWork(db):
        pay_run_service.lock_payroll(db)
        rules = db.execute(select(PayrollRuleSet).where(
            PayrollRuleSet.kind == data.kind, PayrollRuleSet.effective_from == data.effective_from)).scalar_one_or_none()
        known = rules is not None
        if not known:
            rules = PayrollRuleSet(kind=data.kind, effective_from=data.effective_from)
            db.add(rules)
        rules.data = (data.sso or data.tax).model_dump(mode="json")
        rules.source = data.source or None
        rules.checked_at = rules.checked_by_name = rules.checked_by_user_id = None
        rules.updated_at = func.now()
        db.flush()
        _audit(db, user, "SAVE_PAYROLL_RATES", rules, "corrected; to be checked" if known else "added; to be checked")
        pay_run_service.refresh_all_drafts(db)
    return list_rules_service(db)


def check_rules_service(db: Session, rule_id: int, data: RuleSetCheck, user: User) -> dict:
    with UnitOfWork(db):
        rules = _locked(db, rule_id)
        rules.checked_by_name, rules.checked_at, rules.checked_by_user_id = data.checked_by_name, func.now(), user.id
        _audit(db, user, "CHECK_PAYROLL_RATES", rules, f"checked by {data.checked_by_name}")
    return list_rules_service(db)


def delete_rules_service(db: Session, rule_id: int, user: User) -> dict:
    with UnitOfWork(db):
        rules = _locked(db, rule_id)
        first = db.scalar(select(func.min(PayrollRuleSet.effective_from)).where(PayrollRuleSet.kind == rules.kind))
        if rules.effective_from == first:
            _error("These are the first rates; correct them instead of removing them")
        _audit(db, user, "DELETE_PAYROLL_RATES", rules, "removed")
        db.delete(rules)
        db.flush()
        pay_run_service.refresh_all_drafts(db)
    return list_rules_service(db)
