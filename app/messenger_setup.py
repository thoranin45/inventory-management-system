"""Set up the shop's Facebook Page for Messenger, once, on the server that has the MESSENGER_ settings:

    python -m app.messenger_setup           # greeting, menu, webhook fields, and the templates that are missing
    python -m app.messenger_setup --check   # changes nothing, only says what is there

Run it again at any time: the greeting and the menu are written over, templates Meta has are left alone. When
every template is APPROVED, set MESSENGER_TEMPLATES_APPROVED=true and restart the API. Prints no secret.
"""
import argparse

from app.core.config import settings
from app.services.messenger_api import TEMPLATES, Transport, error_of, http_transport, template_requests
from app.services.messenger_service import MENU, START, WEBHOOK_FIELDS

GREETING = "สั่งสินค้า เช็กออเดอร์ และแจ้งโอนเงินได้ในแชตนี้ กดเริ่มต้นได้เลยครับ"
PROFILE = {
    "get_started": {"payload": START},
    "greeting": [{"locale": "default", "text": GREETING}],
    "persistent_menu": [{"locale": "default", "composer_input_disabled": False,
                         "call_to_actions": [{"type": "postback", "title": title, "payload": kind} for kind, title in MENU.items()]}],
}


class SetupError(Exception):
    pass


def _asked(call: Transport, method: str, path: str, body: dict | None = None) -> dict:
    status_code, answer = call(method, path, body)
    if not 200 <= status_code < 300:
        error = error_of(answer)
        raise SetupError(f"Meta refused {method} {path.split('?')[0]}: {error.get('message') or status_code} (code {error.get('code')})")
    return answer


def template_states(call: Transport) -> dict[str, str]:
    """What Meta says of each of our templates; MISSING when it has none of that name."""
    states = {}
    for name in TEMPLATES:
        found = _asked(call, "GET", f"/{settings.messenger_page_id}/message_templates?name={name}").get("data") or []
        states[name] = next((str(one.get("status")) for one in found if one.get("name") == name), "MISSING")
    return states


def set_up(call: Transport, *, check: bool = False, say=print) -> dict[str, str]:
    page = settings.messenger_page_id
    if not check:
        _asked(call, "POST", "/me/messenger_profile", PROFILE)
        say("Greeting, Get Started button and menu: set")
        _asked(call, "POST", f"/{page}/subscribed_apps?subscribed_fields={','.join(WEBHOOK_FIELDS)}")
        say(f"Webhook fields of the Page: {', '.join(WEBHOOK_FIELDS)}")
        states = template_states(call)
        for request in template_requests():
            if states[request["name"]] == "MISSING":
                _asked(call, "POST", f"/{page}/message_templates", request)
                say(f"Template {request['name']}: sent to Meta for approval")
    states = template_states(call)
    for name, state in states.items():
        say(f"Template {name}: {state}")
    ready = all(state == "APPROVED" for state in states.values())
    say("MESSENGER_TEMPLATES_APPROVED may be true" if ready else "Leave MESSENGER_TEMPLATES_APPROVED off until all are APPROVED")
    return states


def main() -> int:
    parser = argparse.ArgumentParser(description="Set up the Facebook Page for Messenger")
    parser.add_argument("--check", action="store_true", help="only say what is there")
    check = parser.parse_args().check
    if not settings.messenger_configured:
        print("Set the MESSENGER_ settings and PUBLIC_BASE_URL first (docs/integrations.md)")
        return 1
    try:
        set_up(http_transport, check=check)
    except SetupError as error:
        print(error)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
