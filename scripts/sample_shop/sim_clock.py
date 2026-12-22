"""Run the IMS API inside this process with a clock that the caller sets.

Only this process is affected: the database, the running containers and the
application files stay as they are. Three places give the time to a record:
Python's ``datetime.now()`` / ``date.today()`` in app modules, ``func.now()`` in
a statement, and a column default ``now()`` in the database. Each is covered.
"""
import datetime as real
import sys
from zoneinfo import ZoneInfo

BKK = ZoneInfo("Asia/Bangkok")
UTC = real.timezone.utc
# Sign-in tokens, rate limits and log lines keep the real time.
KEEP_REAL = ("app.core.security", "app.core.logger", "app.middleware", "app.routers.auth_router",
             "app.core.document_numbers")


class Clock:
    def __init__(self):
        self.started = real.datetime.now(UTC)
        self.value = self.started

    def set(self, day, hour=9, minute=0):
        value = real.datetime(day.year, day.month, day.day, hour, minute, tzinfo=BKK).astimezone(UTC)
        self.value = min(max(value, self.value) if self.value < self.started else value, self.limit())

    def limit(self):
        return real.datetime.now(UTC)

    def tick(self, minutes=1.0):
        self.value = min(self.value + real.timedelta(minutes=minutes), self.limit())

    def today(self):
        return self.value.astimezone(BKK).date()


clock = Clock()


class _DateMeta(type(real.date)):
    def __instancecheck__(cls, obj):
        return isinstance(obj, real.date)


class _DatetimeMeta(type(real.datetime)):
    def __instancecheck__(cls, obj):
        return isinstance(obj, real.datetime)


class SimDate(real.date, metaclass=_DateMeta):
    @classmethod
    def today(cls):
        return clock.today()


class SimDatetime(real.datetime, metaclass=_DatetimeMeta):
    @classmethod
    def now(cls, tz=None):
        return clock.value.astimezone(tz) if tz else clock.value.replace(tzinfo=None)

    @classmethod
    def utcnow(cls):
        return clock.value.replace(tzinfo=None)

    @classmethod
    def today(cls):
        return cls.now()


def install(engine, base):
    from sqlalchemy import DateTime, event
    from sqlalchemy.ext.compiler import compiles
    from sqlalchemy.orm import Mapper
    from sqlalchemy.sql.functions import now as sql_now

    @compiles(sql_now)
    def _now(element, compiler, **kw):
        return f"'{clock.value.isoformat()}'::timestamptz"

    # The text above changes with the clock, so compiled statements must not be kept.
    engine._compiled_cache = None

    for name, module in list(sys.modules.items()):
        if not name.startswith("app") or name.startswith(KEEP_REAL) or module is None:
            continue
        for key, value in list(vars(module).items()):
            if value is real.datetime:
                setattr(module, key, SimDatetime)
            elif value is real.date:
                setattr(module, key, SimDate)

    defaults = {}

    @event.listens_for(Mapper, "before_insert")
    def _created(mapper, connection, target):
        if mapper not in defaults:
            defaults[mapper] = [
                (mapper.get_property_by_column(c).key, c.type.timezone) for c in mapper.local_table.columns
                if isinstance(c.type, DateTime) and c.server_default is not None]
        for key, aware in defaults[mapper]:
            if getattr(target, key) is None:
                setattr(target, key, clock.value if aware else clock.value.replace(tzinfo=None))
