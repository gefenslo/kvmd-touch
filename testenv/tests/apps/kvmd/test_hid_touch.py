# ========================================================================== #
#                                                                            #
#    KVMD - The main PiKVM daemon.                                           #
#                                                                            #
#    Copyright (C) 2018-2024  Maxim Devaev <mdevaev@gmail.com>               #
#                                                                            #
#    This program is free software: you can redistribute it and/or modify    #
#    it under the terms of the GNU General Public License as published by    #
#    the Free Software Foundation, either version 3 of the License, or       #
#    (at your option) any later version.                                     #
#                                                                            #
#    This program is distributed in the hope that it will be useful,         #
#    but WITHOUT ANY WARRANTY; without even the implied warranty of          #
#    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the           #
#    GNU General Public License for more details.                            #
#                                                                            #
#    You should have received a copy of the GNU General Public License       #
#    along with this program.  If not, see <https://www.gnu.org/licenses/>.  #
#                                                                            #
# ========================================================================== #


import json

from unittest import mock

from typing import Any

import pytest

from kvmd.htserver import parse_ws_event
from kvmd.htserver import _get_exposed_ws

from kvmd.plugins.hid import BaseHid

from kvmd.apps.kvmd.api.hid import HidApi


# =====
async def _send(event: Any) -> mock.Mock:
    # Takes the same path as a text message in the server: JSON -> parser -> registered handler.
    # Returns the fake HID, which records what the handler has passed to it.
    hid = mock.Mock(spec=BaseHid)
    handlers = {
        exposed.event_type: exposed.handler
        for exposed in _get_exposed_ws(HidApi(hid, "/nonexistent/keymap"))
        if not exposed.binary
    }
    (event_type, parsed) = parse_ws_event(json.dumps({"event_type": "touch", "event": event}))
    await handlers[event_type](mock.Mock(), parsed)
    return hid


def _contact(contact_id: Any=0, tip: Any=True, x: Any=0, y: Any=0) -> dict:
    return {"id": contact_id, "tip": tip, "x": x, "y": y}


def _without(key: str) -> dict:
    contact = _contact()
    del contact[key]
    return contact


# =====
@pytest.mark.asyncio
@pytest.mark.parametrize("contacts, expected", [
    ([], []),  # Lifts all fingers
    ([_contact(0, True, 100, -200)], [(0, True, 100, -200)]),
    ([_contact(1, False, -32768, 32767)], [(1, False, -32768, 32767)]),
    ([_contact(0, True, 1, 2), _contact(1, True, 3, 4)], [(0, True, 1, 2), (1, True, 3, 4)]),
    ([_contact(x=100000, y=-100000)], [(0, True, 32767, -32768)]),  # Clamped like the mouse
])
async def test_ok__hid_api__touch(contacts: list, expected: list) -> None:
    hid = await _send({"contacts": contacts})
    assert hid.method_calls == [mock.call.send_touch_event(expected)]


@pytest.mark.asyncio
@pytest.mark.parametrize("event", [
    {},
    {"contacts": None},
    {"contacts": 5},
    {"contacts": "ab"},
    {"contacts": ""},
    {"contacts": {}},
    {"contacts": [None]},
    {"contacts": ["ab"]},
    {"contacts": [_without("id")]},
    {"contacts": [_without("tip")]},
    {"contacts": [_without("x")]},
    {"contacts": [_without("y")]},
    {"contacts": [_contact(contact_id=2)]},
    {"contacts": [_contact(contact_id=-1)]},
    {"contacts": [_contact(contact_id=None)]},
    {"contacts": [_contact(tip=None)]},
    {"contacts": [_contact(tip="maybe")]},
    {"contacts": [_contact(x="abc")]},
    {"contacts": [_contact(y=1.5)]},
    {"contacts": [_contact(0), _contact(0)]},
    {"contacts": [_contact(0), _contact(1), _contact(1)]},
    {"contacts": [_contact(0), _contact(1, x=None)]},  # One bad contact drops the whole frame
])
async def test_fail__hid_api__touch(event: dict) -> None:
    hid = await _send(event)
    assert hid.method_calls == []
