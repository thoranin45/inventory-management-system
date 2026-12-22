from sqlalchemy import func, select
from sqlalchemy.orm import InstrumentedAttribute, Session


def attachment_counts(db: Session, owner_column: InstrumentedAttribute, document_ids) -> dict[int, int]:
    """document id -> how many files it holds, for one page of a list.

    ``owner_column`` is one of ``DocumentAttachment``'s owner columns. The
    caller has already decided who may see the documents.
    """
    ids = set(document_ids)
    if not ids:
        return {}
    return dict(db.execute(select(owner_column, func.count()).where(owner_column.in_(ids))
                           .group_by(owner_column)).tuples().all())
