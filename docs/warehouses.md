# Warehouses and locations

`/warehouses` lists every warehouse with its locations. Everyone signed in sees it; an Admin adds and changes them.

- Codes are saved in capitals and can't contain spaces. A warehouse code is unique; a location code is unique within its warehouse.
- A new warehouse gets a location `DEFAULT`, so stock can be transferred into it at once.
- Nothing is deleted, because old movements name the place. It is switched off instead, and then can't be chosen for new work.
- Switching off is refused (409) while the place has stock or a reservation, or a transfer that isn't finished or an adjustment waiting for approval uses it.
- `MAIN` / `DEFAULT` keeps its code and stays on: sales, receiving, stock in and stock out work there. Other warehouses are used by transfers and stock adjustments.
- The transit storage (`__TRANSIT__`) belongs to the system. It is not listed and can't be changed.
- Every change is in the audit log: `CREATE_WAREHOUSE`, `UPDATE_WAREHOUSE`, `CREATE_LOCATION`, `UPDATE_LOCATION`.

| Method | Path | Role |
|---|---|---|
| GET | `/warehouses?active_only=` | any signed-in user |
| POST | `/warehouses` | Admin |
| PUT | `/warehouses/{id}` | Admin |
| POST | `/warehouses/{id}/locations` | Admin |
| PUT | `/warehouses/{id}/locations/{location_id}` | Admin |
