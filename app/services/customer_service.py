from sqlalchemy.orm import Session

from app.core.exceptions import (
    AppException,
    CustomerAlreadyExistsException,
    CustomerNotFoundException,
)
from app.core.pagination import ListParams, paginate, paginated_body, resolve_ordering
from app.core.thai_address import address_changes
from app.core.unit_of_work import UnitOfWork
from app.models import Customer
from app.repositories.customer_repository import CustomerRepository
from app.schemas.customer_schema import (
    BRANCH_FOR_COMPANIES,
    CustomerCreate,
    CustomerUpdate,
    customer_view,
)

_CUSTOMER_SORTS = {"id": Customer.id, "customer_name": Customer.customer_name}


def add_customer(customer_repo: CustomerRepository, data: CustomerCreate) -> Customer:
    """A new customer. The caller owns the transaction."""
    existing_customer = customer_repo.get_by_name(
        data.customer_name
    )

    if existing_customer is not None:
        raise CustomerAlreadyExistsException()

    customer = Customer(
        customer_name=data.customer_name,
        phone=data.phone,
        email=data.email,
        tax_id=data.tax_id,
        branch_code=data.branch_code,
        credit_term_days=data.credit_term_days,
        customer_type=data.customer_type,
        line_id=data.line_id,
        facebook=data.facebook,
        **address_changes(data, "address"),
        **address_changes(data, "billing_address"),
    )

    return customer_repo.create(customer)


def create_customer_service(
    db: Session,
    customer_repo: CustomerRepository,
    data: CustomerCreate,
) -> Customer:
    with UnitOfWork(db) as uow:
        customer = add_customer(customer_repo, data)

    uow.refresh(customer)

    return customer


def get_customers_service(
    customer_repo: CustomerRepository,
    params: ListParams,
    admin: bool = True,
) -> dict:
    ordering = resolve_ordering(params, _CUSTOMER_SORTS, "id", Customer.id)
    items, total = paginate(
        customer_repo.list_query(search=params.search), params, ordering
    )
    return paginated_body(
        [customer_view(row, admin=admin) for row in items],
        total,
        params,
        "Customers retrieved successfully",
    )


def get_customer_service(
    customer_repo: CustomerRepository,
    customer_id: int,
) -> Customer:
    customer = customer_repo.get_by_id(
        customer_id
    )

    if customer is None:
        raise CustomerNotFoundException()

    return customer


def update_customer_service(
    db: Session,
    customer_repo: CustomerRepository,
    customer_id: int,
    data: CustomerUpdate,
) -> Customer:
    customer = customer_repo.get_by_id(
        customer_id
    )

    if customer is None:
        raise CustomerNotFoundException()

    if data.customer_name is not None:
        existing_customer = customer_repo.get_by_name(
            data.customer_name
        )

        if (
            existing_customer is not None
            and existing_customer.id != customer.id
        ):
            raise CustomerAlreadyExistsException()

    update_data = data.model_dump(
        exclude_unset=True,
        exclude={"address", "address_parts", "billing_address", "billing_address_parts"},
    )
    update_data.update(address_changes(data, "address"))
    update_data.update(address_changes(data, "billing_address"))
    if update_data.get("customer_type", "") is None:
        del update_data["customer_type"]  # explicit null = keep the current type
    # C1: a person has no branch code. Switching to INDIVIDUAL drops it; setting
    # one on a person is refused.
    if update_data.get("customer_type", customer.customer_type) == "INDIVIDUAL":
        if update_data.get("branch_code") is not None:
            raise AppException(BRANCH_FOR_COMPANIES, status_code=422)
        update_data["branch_code"] = None

    for field_name, field_value in update_data.items():
        setattr(
            customer,
            field_name,
            field_value,
        )

    with UnitOfWork(db) as uow:
        customer_repo.update(customer)

    uow.refresh(customer)

    return customer


def delete_customer_service(
    db: Session,
    customer_repo: CustomerRepository,
    customer_id: int,
) -> Customer:
    customer = customer_repo.get_by_id(
        customer_id
    )

    if customer is None:
        raise CustomerNotFoundException()

    with UnitOfWork(db):
        customer_repo.delete(customer)

    return customer