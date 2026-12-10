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


import struct

from kvmd.plugins.hid.otg.events import TouchContactEvent
from kvmd.plugins.hid.otg.events import DigitizerState
from kvmd.plugins.hid.otg.events import make_digitizer_report


# =====
def _deliver(state: DigitizerState, contacts: tuple[TouchContactEvent, ...]) -> bytes:
    # A frame whose report is written to the device successfully
    state.update(contacts)
    data = make_digitizer_report(state.make_contacts())
    state.mark_sent()
    assert state.is_synced()
    return data


def _run(*frames: list[tuple[int, bool, int]]) -> list[tuple[list[tuple[int, int, int]], int]]:
    # Each input contact is (id, tip, position), the position is used for both X and Y.
    # Returns the valid slots of each report as (id, tip, x) and the contact count.
    state = DigitizerState()
    results: list[tuple[list[tuple[int, int, int]], int]] = []
    for frame in frames:
        contacts = tuple(TouchContactEvent(cid, tip, pos, pos) for (cid, tip, pos) in frame)
        data = _deliver(state, contacts)
        assert len(data) == 13
        count = data[12]
        slots = [struct.unpack_from("<BBH", data, index * 6) for index in range(count)]
        results.append((slots, count))
    return results


# =====
def test_ok__digitizer__second_finger_first_slot() -> None:
    assert _run([(1, True, 32767)]) == [([(1, 1, 32767)], 1)]


def test_ok__digitizer__lift_reported_once() -> None:
    assert _run([(0, True, 32767)], [], []) == [
        ([(0, 1, 32767)], 1),
        ([(0, 0, 32767)], 1),
        ([], 0),
    ]


def test_ok__digitizer__lift_keeps_down_position() -> None:
    assert _run([(0, True, 32767)], [(0, False, -32768)])[1] == ([(0, 0, 32767)], 1)


def test_ok__digitizer__lift_one_of_two() -> None:
    both = [(0, True, -32768), (1, True, 32767)]
    assert _run(both, [(1, True, 32767)])[1] == ([(0, 0, 0), (1, 1, 32767)], 2)
    assert _run(both, [(0, True, -32768)])[1] == ([(0, 1, 0), (1, 0, 32767)], 2)


def test_ok__digitizer__lift_all() -> None:
    assert _run([(1, True, 32767), (0, True, -32768)], [])[1] == ([(0, 0, 0), (1, 0, 32767)], 2)


def test_ok__digitizer__unknown_lift_is_not_reported() -> None:
    assert _run([(0, False, 32767)]) == [([], 0)]


# =====
# Whole gestures, comparing all 13 bytes of every report.
# Client coordinates -32768, 0 and 32767 become 0000, ff3f and ff7f (little-endian).
_MIN = -32768
_MAX = 32767
_EMPTY = "00 00 0000 0000"


def _gesture(*frames: list[tuple[int, bool, int, int]]) -> list[bytes]:
    state = DigitizerState()
    reports: list[bytes] = []
    for frame in frames:
        contacts = tuple(TouchContactEvent(*contact) for contact in frame)
        reports.append(_deliver(state, contacts))
    assert not state.make_contacts()  # Every gesture must end with all the fingers lifted
    return reports


def _hex(*reports: tuple[str, str, int]) -> list[bytes]:
    # Each report is (first slot, second slot, contact count), a slot is "id tip x y"
    return [bytes.fromhex(f"{first} {second} {count:02x}") for (first, second, count) in reports]


def test_ok__digitizer__gesture_drag() -> None:
    assert _gesture(
        [(0, True, _MIN, _MAX)],
        [(0, True, 0, 0)],
        [(0, True, _MAX, _MIN)],
        [],
    ) == _hex(
        ("00 01 0000 ff7f", _EMPTY, 1),
        ("00 01 ff3f ff3f", _EMPTY, 1),
        ("00 01 ff7f 0000", _EMPTY, 1),
        ("00 00 ff7f 0000", _EMPTY, 1),
    )


def test_ok__digitizer__gesture_pinch() -> None:
    assert _gesture(
        [(0, True, 0, 0), (1, True, 0, 0)],
        [(0, True, _MIN, _MAX), (1, True, _MAX, _MIN)],
        [],
    ) == _hex(
        ("00 01 ff3f ff3f", "01 01 ff3f ff3f", 2),
        ("00 01 0000 ff7f", "01 01 ff7f 0000", 2),
        ("00 00 0000 ff7f", "01 00 ff7f 0000", 2),
    )


def test_ok__digitizer__gesture_tap_twice() -> None:
    assert _gesture(
        [(0, True, 0, _MIN)],
        [],
        [(0, True, _MAX, _MAX)],
        [],
    ) == _hex(
        ("00 01 ff3f 0000", _EMPTY, 1),
        ("00 00 ff3f 0000", _EMPTY, 1),
        ("00 01 ff7f ff7f", _EMPTY, 1),
        ("00 00 ff7f ff7f", _EMPTY, 1),
    )


def test_ok__digitizer__gesture_second_finger_joins() -> None:
    assert _gesture(
        [(1, True, _MAX, _MAX)],
        [(0, True, _MIN, _MIN), (1, True, _MAX, _MAX)],  # Finger 1 moves to the second slot
        [(0, True, _MIN, _MIN)],
        [],
    ) == _hex(
        ("01 01 ff7f ff7f", _EMPTY, 1),
        ("00 01 0000 0000", "01 01 ff7f ff7f", 2),
        ("00 01 0000 0000", "01 00 ff7f ff7f", 2),
        ("00 00 0000 0000", _EMPTY, 1),
    )


# =====
# What is repeated while a finger is held still.

def _keepalive(state: DigitizerState) -> list[tuple[int, int]]:
    return [(contact.contact_id, contact.to_x) for contact in state.make_keepalive_contacts()]


def test_ok__digitizer__keepalive_nothing_down() -> None:
    state = DigitizerState()
    assert _keepalive(state) == []
    _deliver(state, (TouchContactEvent(0, True, 5, 5),))
    _deliver(state, ())
    assert _keepalive(state) == []  # Lifted, nothing to repeat


def test_ok__digitizer__keepalive_held_fingers() -> None:
    state = DigitizerState()
    _deliver(state, (TouchContactEvent(1, True, 7, 7), TouchContactEvent(0, True, 5, 5)))
    assert _keepalive(state) == [(0, 5), (1, 7)]
    _deliver(state, (TouchContactEvent(1, True, 7, 7),))
    assert _keepalive(state) == [(1, 7)]


def test_ok__digitizer__keepalive_waits_for_pending() -> None:
    state = DigitizerState()
    _deliver(state, (TouchContactEvent(0, True, 5, 5),))
    state.update((TouchContactEvent(0, True, 9, 9),))  # Not written yet
    assert _keepalive(state) == []  # The newer position goes first
    state.make_contacts()
    state.mark_sent()
    assert _keepalive(state) == [(0, 9)]
    state.update(())  # A lift is pending
    assert _keepalive(state) == []
