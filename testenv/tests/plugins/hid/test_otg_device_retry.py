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


# How the real keyboard and mouse processes write and retry their reports.
# The writing loop is shared by all the OTG HID processes, so these tests pin
# its behaviour down for the keyboard and the mouse.


import asyncio
import pathlib
import contextlib
import dataclasses

from typing import AsyncGenerator
from typing import Callable
from typing import Any

import pytest

from evdev import ecodes

from kvmd.plugins.hid.otg.device import BaseDeviceProcess
from kvmd.plugins.hid.otg.keyboard import KeyboardProcess
from kvmd.plugins.hid.otg.mouse import MouseProcess

from .fake_hidg import FakeHidg
from .fake_hidg import make_process


# =====
@dataclasses.dataclass(frozen=True)
class _Case:
    cls: type
    kwargs: dict
    # Three events and the report of each one. The second one releases what the
    # first one has pressed, so it must not matter whether the host has seen it:
    # every report carries the whole state of the keys and buttons.
    steps: list[tuple[Callable[[Any], None], bytes]]
    cleanup: bytes


_MOUSE_KWARGS = {"horizontal_wheel": True}

_CASES = {
    "keyboard": _Case(
        cls=KeyboardProcess,
        kwargs={},
        steps=[
            ((lambda proc: proc.send_key_event(ecodes.KEY_A, True)), bytes.fromhex("0000 04 0000000000")),
            ((lambda proc: proc.send_key_event(ecodes.KEY_A, False)), bytes.fromhex("0000 00 0000000000")),
            ((lambda proc: proc.send_key_event(ecodes.KEY_B, True)), bytes.fromhex("0000 05 0000000000")),
        ],
        cleanup=bytes(8),
    ),
    "mouse_relative": _Case(
        cls=MouseProcess,
        kwargs={"absolute": False, **_MOUSE_KWARGS},
        steps=[
            ((lambda proc: proc.send_button_event(ecodes.BTN_LEFT, True)), bytes.fromhex("01 00 00 0000")),
            ((lambda proc: proc.send_button_event(ecodes.BTN_LEFT, False)), bytes.fromhex("00 00 00 0000")),
            ((lambda proc: proc.send_relative_event(10, -5)), bytes.fromhex("00 0a fb 0000")),
        ],
        cleanup=bytes(5),
    ),
    "mouse_absolute": _Case(
        cls=MouseProcess,
        kwargs={"absolute": True, **_MOUSE_KWARGS},
        steps=[
            ((lambda proc: proc.send_button_event(ecodes.BTN_LEFT, True)), bytes.fromhex("01 0000 0000 0000")),
            ((lambda proc: proc.send_button_event(ecodes.BTN_LEFT, False)), bytes.fromhex("00 0000 0000 0000")),
            ((lambda proc: proc.send_move_event(0, 0)), bytes.fromhex("00 ff3f ff3f 0000")),
        ],
        cleanup=bytes(7),  # The position is tracked by the subprocess, the parent has zeros
    ),
}


# A write error can't be simulated for the keyboard: it opens its device for
# reading too (for the LEDs), so it is a reader of the FIFO by itself, and
# unplug() doesn't make its write() fail. Not covered for the keyboard here.
_WRITE_ERROR_CASES = ["mouse_relative", "mouse_absolute"]


@contextlib.asynccontextmanager
async def _run(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: pathlib.Path,
    case: _Case,
    write_retries: int=1000,
) -> AsyncGenerator[tuple[Any, FakeHidg]]:

    # The keyboard reads the LEDs from its device, and from a FIFO it would read its own reports
    monkeypatch.setattr(BaseDeviceProcess, "_BaseDeviceProcess__read_all_reports", (lambda _: None))
    (proc, device) = make_process(
        monkeypatch, tmp_path, case.cls,
        report_len=len(case.cleanup),
        write_retries=write_retries,
        **case.kwargs,
    )
    proc.start()
    try:
        yield (proc, device)
    finally:
        await proc.cleanup()
        device.close()


# =====
@pytest.mark.asyncio
@pytest.mark.parametrize("name", list(_CASES))
async def test_ok__hid_retry__in_order(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path, name: str) -> None:
    case = _CASES[name]
    async with _run(monkeypatch, tmp_path, case) as (proc, device):
        for (send, report) in case.steps:
            send(proc)
            assert device.read() == report
        assert device.read(0.5) == b""  # Nothing is repeated after a successful write


@pytest.mark.asyncio
@pytest.mark.parametrize("name, fail, recover", [
    # The device isn't ready for writing
    *[(name, FakeHidg.block, FakeHidg.unblock) for name in _CASES],
    # write() fails
    *[(name, FakeHidg.unplug, FakeHidg.replug) for name in _WRITE_ERROR_CASES],
])
async def test_ok__hid_retry__latest_only(  # pylint: disable=too-many-arguments
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: pathlib.Path,
    name: str,
    fail: Callable[[FakeHidg], None],
    recover: Callable[[FakeHidg], None],
) -> None:

    case = _CASES[name]
    async with _run(monkeypatch, tmp_path, case) as (proc, device):
        (first, second, third) = case.steps
        first[0](proc)
        assert device.read() == first[1]
        fail(device)
        second[0](proc)
        third[0](proc)
        await asyncio.sleep(1)
        recover(device)
        assert device.read_all() == [third[1]]  # Delivered once, the older one is dropped


@pytest.mark.asyncio
@pytest.mark.parametrize("name", list(_CASES))
async def test_ok__hid_retry__busy_no_limit(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path, name: str) -> None:
    case = _CASES[name]
    async with _run(monkeypatch, tmp_path, case, write_retries=3) as (proc, device):
        (first, second, _) = case.steps
        first[0](proc)
        assert device.read() == first[1]
        device.block()
        second[0](proc)
        await asyncio.sleep(1)  # Much longer than 3 retries take
        device.unblock()
        # write_retries doesn't count while the device isn't ready for writing
        assert device.read_all() == [second[1]]


@pytest.mark.asyncio
@pytest.mark.parametrize("name", _WRITE_ERROR_CASES)
async def test_ok__hid_retry__error_gives_up(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path, name: str) -> None:
    case = _CASES[name]
    async with _run(monkeypatch, tmp_path, case, write_retries=3) as (proc, device):
        (first, second, third) = case.steps
        first[0](proc)
        assert device.read() == first[1]
        device.unplug()
        second[0](proc)
        await asyncio.sleep(1)  # Much longer than 3 retries take
        device.replug()
        assert device.read_all() == []  # No more attempts without a new event
        third[0](proc)
        assert device.read_all() == [third[1]]


@pytest.mark.asyncio
@pytest.mark.parametrize("name", list(_CASES))
async def test_ok__hid_retry__cleanup(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path, name: str) -> None:
    case = _CASES[name]
    async with _run(monkeypatch, tmp_path, case) as (proc, device):
        case.steps[0][0](proc)
        assert device.read() == case.steps[0][1]
        await proc.cleanup()
        assert device.read_all() == [case.cleanup]
