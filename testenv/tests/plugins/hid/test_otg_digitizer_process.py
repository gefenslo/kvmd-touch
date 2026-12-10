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


# Runs the real DigitizerProcess (subprocess, queue and writes), with a FIFO
# instead of /dev/hidgN. A full FIFO stands for a device which can't be written.


import asyncio
import pathlib
import contextlib

from typing import AsyncGenerator

import pytest

from kvmd.plugins.hid.otg.digitizer import DigitizerProcess

from .fake_hidg import FakeHidg
from .fake_hidg import make_process


# =====
# Client coordinates (0, 0) are ff3f ff3f in a report
_DOWN_0 = bytes.fromhex("00 01 ff3f ff3f 00 00 0000 0000 01")
_LIFT_0 = bytes.fromhex("00 00 ff3f ff3f 00 00 0000 0000 01")
_DOWN_1 = bytes.fromhex("01 01 ff3f ff3f 00 00 0000 0000 01")
_LIFT_0_DOWN_1 = bytes.fromhex("00 00 ff3f ff3f 01 01 ff3f ff3f 02")
_LIFT_BOTH = bytes.fromhex("00 00 ff3f ff3f 01 00 ff3f ff3f 02")
_DOWN_BOTH = bytes.fromhex("00 01 ff3f ff3f 01 01 ff3f ff3f 02")

# Finger 0 at another position: client coordinates (32767, 32767)
_MAX = 32767
_DOWN_0_MAX = bytes.fromhex("00 01 ff7f ff7f 00 00 0000 0000 01")


@contextlib.asynccontextmanager
async def _run_digitizer(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: pathlib.Path,
    write_retries: int=1000,
    keepalive_interval: float=0.0,  # Off, or held fingers would never let a test finish reading
) -> AsyncGenerator[tuple[DigitizerProcess, FakeHidg]]:

    (proc, device) = make_process(
        monkeypatch, tmp_path, DigitizerProcess, report_len=13, write_retries=write_retries,
        keepalive_interval=keepalive_interval,
    )
    proc.start()
    try:
        yield (proc, device)
    finally:
        await proc.cleanup()
        device.close()


# =====
@pytest.mark.asyncio
async def test_ok__digitizer_proc__touch_and_lift(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path) -> None:
    async with _run_digitizer(monkeypatch, tmp_path) as (proc, device):
        proc.send_touch_event([(0, True, 0, 0)])
        assert device.read() == _DOWN_0
        proc.send_touch_event([])
        assert device.read() == _LIFT_0
        proc.send_touch_event([])  # Nothing to say
        assert device.read(0.5) == b""


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["send_clear_event", "send_reset_event"])
async def test_ok__digitizer_proc__release(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path, method: str) -> None:
    async with _run_digitizer(monkeypatch, tmp_path) as (proc, device):
        getattr(proc, method)()  # No finger is down
        assert device.read(0.5) == b""
        proc.send_touch_event([(0, True, 0, 0)])
        assert device.read() == _DOWN_0
        getattr(proc, method)()
        assert device.read() == _LIFT_0
        assert device.read(0.5) == b""


@pytest.mark.asyncio
async def test_ok__digitizer_proc__cleanup_releases(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path) -> None:
    async with _run_digitizer(monkeypatch, tmp_path) as (proc, device):
        proc.send_touch_event([(0, True, 0, 0)])
        assert device.read() == _DOWN_0
        await proc.cleanup()
        assert device.read_all() == [_LIFT_0]


@pytest.mark.asyncio
async def test_ok__digitizer_proc__cleanup_after_lift(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path) -> None:
    async with _run_digitizer(monkeypatch, tmp_path) as (proc, device):
        proc.send_touch_event([(0, True, 0, 0)])
        assert device.read() == _DOWN_0
        proc.send_touch_event([])
        assert device.read() == _LIFT_0
        await proc.cleanup()
        # By design: the parent can't know what was delivered, so it releases again
        assert device.read_all() == [_LIFT_0]


@pytest.mark.asyncio
async def test_ok__digitizer_proc__cleanup_untouched(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path) -> None:
    async with _run_digitizer(monkeypatch, tmp_path) as (proc, device):
        await proc.cleanup()
        assert device.read_all() == []


@pytest.mark.asyncio
async def test_ok__digitizer_proc__retries_report(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path) -> None:
    async with _run_digitizer(monkeypatch, tmp_path) as (proc, device):
        proc.send_touch_event([(0, True, 0, 0)])
        assert device.read() == _DOWN_0
        device.block()
        proc.send_touch_event([])
        await asyncio.sleep(1)
        device.unblock()
        assert device.read() == _LIFT_0  # The latest report is delivered later


# =====
# What happens to the fingers while the device can't be written.

async def _send_blocked(proc: DigitizerProcess, *frames: list[tuple[int, bool, int, int]]) -> None:
    for frame in frames:
        proc.send_touch_event(frame)
        await asyncio.sleep(0.5)  # Let the subprocess try to write it


@pytest.mark.asyncio
async def test_ok__digitizer_proc__keeps_lost_lift(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path) -> None:
    async with _run_digitizer(monkeypatch, tmp_path) as (proc, device):
        proc.send_touch_event([(0, True, 0, 0)])
        assert device.read() == _DOWN_0
        device.block()
        await _send_blocked(proc, [], [(1, True, 0, 0)])
        device.unblock()
        assert device.read_all() == [_LIFT_0_DOWN_1]


@pytest.mark.asyncio
async def test_ok__digitizer_proc__same_id_again(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path) -> None:
    async with _run_digitizer(monkeypatch, tmp_path) as (proc, device):
        proc.send_touch_event([(0, True, 0, 0)])
        assert device.read() == _DOWN_0
        device.block()
        await _send_blocked(proc, [], [(0, True, _MAX, _MAX)])
        device.unblock()
        # Two reports without any new event: the old finger lifts before it goes down again
        assert device.read_all() == [_LIFT_0, _DOWN_0_MAX]


@pytest.mark.asyncio
async def test_ok__digitizer_proc__blocked_tap(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path) -> None:
    async with _run_digitizer(monkeypatch, tmp_path) as (proc, device):
        device.block()
        await _send_blocked(proc, [(0, True, 0, 0)], [])
        device.unblock()
        assert device.read_all() == []  # No late tap, and no stuck finger


@pytest.mark.asyncio
async def test_ok__digitizer_proc__blocked_moves(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path) -> None:
    async with _run_digitizer(monkeypatch, tmp_path) as (proc, device):
        proc.send_touch_event([(0, True, 0, 0)])
        assert device.read() == _DOWN_0
        device.block()
        await _send_blocked(proc, [(0, True, -32768, -32768)], [(0, True, _MAX, _MAX)])
        device.unblock()
        assert device.read_all() == [_DOWN_0_MAX]  # Only the latest position


@pytest.mark.asyncio
async def test_ok__digitizer_proc__blocked_drag_end(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path) -> None:
    async with _run_digitizer(monkeypatch, tmp_path) as (proc, device):
        proc.send_touch_event([(0, True, 0, 0)])
        assert device.read() == _DOWN_0
        device.block()
        await _send_blocked(proc, [(0, True, _MAX, _MAX)], [])
        device.unblock()
        assert device.read_all() == [_LIFT_0]  # At the last position which was sent


@pytest.mark.asyncio
async def test_ok__digitizer_proc__blocked_clear(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path) -> None:
    async with _run_digitizer(monkeypatch, tmp_path) as (proc, device):
        proc.send_touch_event([(0, True, 0, 0), (1, True, 0, 0)])
        assert device.read() == _DOWN_BOTH
        device.block()
        await _send_blocked(proc, [(1, True, 0, 0)])
        proc.send_clear_event()
        await asyncio.sleep(0.5)
        device.unblock()
        assert device.read_all() == [_LIFT_BOTH]


@pytest.mark.asyncio
async def test_ok__digitizer_proc__error_gives_up(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path) -> None:
    async with _run_digitizer(monkeypatch, tmp_path, write_retries=3) as (proc, device):
        proc.send_touch_event([(0, True, 0, 0)])
        assert device.read() == _DOWN_0
        device.unplug()
        await _send_blocked(proc, [])  # All the retries fail with an error
        device.replug()
        assert device.read_all() == []  # No more attempts without a new event
        proc.send_touch_event([(1, True, 0, 0)])
        assert device.read_all() == [_LIFT_0_DOWN_1]  # The lift is not forgotten


# =====
# A finger which is held still is repeated, or Android thinks it has lifted.

_KA = 0.03


@pytest.mark.asyncio
async def test_ok__digitizer_proc__keepalive_repeats(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path) -> None:
    async with _run_digitizer(monkeypatch, tmp_path, keepalive_interval=_KA) as (proc, device):
        proc.send_touch_event([(0, True, 0, 0)])
        for _ in range(5):
            assert device.read(1) == _DOWN_0


@pytest.mark.asyncio
async def test_ok__digitizer_proc__keepalive_rate(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path) -> None:
    async with _run_digitizer(monkeypatch, tmp_path, keepalive_interval=_KA) as (proc, device):
        proc.send_touch_event([(0, True, 0, 0)])
        assert device.read() == _DOWN_0
        await asyncio.sleep(1)
        count = len(device.read_all_now())
        assert 10 <= count <= 40  # About 33 per second, not a flood and not silence


@pytest.mark.asyncio
async def test_ok__digitizer_proc__keepalive_stops_on_lift(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path) -> None:
    async with _run_digitizer(monkeypatch, tmp_path, keepalive_interval=_KA) as (proc, device):
        proc.send_touch_event([(0, True, 0, 0)])
        assert device.read() == _DOWN_0
        proc.send_touch_event([])
        reports = device.read_all_now(0.3)
        assert _LIFT_0 in reports
        assert reports[reports.index(_LIFT_0):] == [_LIFT_0]  # Exactly one lift, and nothing after it
        assert device.read(0.5) == b""


@pytest.mark.asyncio
async def test_ok__digitizer_proc__keepalive_idle(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path) -> None:
    async with _run_digitizer(monkeypatch, tmp_path, keepalive_interval=_KA) as (proc, device):
        assert device.read(0.5) == b""  # Nothing is touched
        proc.send_touch_event([(0, True, 0, 0)])
        proc.send_touch_event([])
        device.read_all_now(0.3)
        assert device.read(0.5) == b""


@pytest.mark.asyncio
async def test_ok__digitizer_proc__keepalive_latest_pos(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path) -> None:
    async with _run_digitizer(monkeypatch, tmp_path, keepalive_interval=_KA) as (proc, device):
        proc.send_touch_event([(0, True, 0, 0)])
        assert device.read() == _DOWN_0
        proc.send_touch_event([(0, True, _MAX, _MAX)])
        device.read_all_now(0.2)
        assert device.read(1) == _DOWN_0_MAX
        assert device.read(1) == _DOWN_0_MAX


@pytest.mark.asyncio
async def test_ok__digitizer_proc__keepalive_two_fingers(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path) -> None:
    async with _run_digitizer(monkeypatch, tmp_path, keepalive_interval=_KA) as (proc, device):
        proc.send_touch_event([(0, True, 0, 0), (1, True, 0, 0)])
        assert device.read() == _DOWN_BOTH
        assert device.read(1) == _DOWN_BOTH
        proc.send_touch_event([(1, True, 0, 0)])
        reports = device.read_all_now(0.3)
        assert _LIFT_0_DOWN_1 in reports
        assert reports[-1] == _DOWN_1  # The first finger is not repeated anymore


@pytest.mark.asyncio
async def test_ok__digitizer_proc__keepalive_blocked(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path) -> None:
    async with _run_digitizer(monkeypatch, tmp_path, keepalive_interval=_KA) as (proc, device):
        proc.send_touch_event([(0, True, 0, 0)])
        assert device.read() == _DOWN_0
        device.block()
        await _send_blocked(proc, [])
        device.unblock()
        reports = device.read_all_now(0.3)
        # The lift comes first, and the old finger is not repeated after it
        assert _LIFT_0 in reports
        assert reports[reports.index(_LIFT_0):] == [_LIFT_0]


@pytest.mark.asyncio
async def test_ok__digitizer_proc__keepalive_cleanup(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path) -> None:
    async with _run_digitizer(monkeypatch, tmp_path, keepalive_interval=_KA) as (proc, device):
        proc.send_touch_event([(0, True, 0, 0)])
        assert device.read() == _DOWN_0
        await proc.cleanup()
        reports = device.read_all_now(0.3)
        assert reports[-1] == _LIFT_0  # The held finger is released on exit


@pytest.mark.asyncio
async def test_ok__digitizer_proc__keepalive_off(monkeypatch: pytest.MonkeyPatch, tmp_path: pathlib.Path) -> None:
    async with _run_digitizer(monkeypatch, tmp_path) as (proc, device):
        proc.send_touch_event([(0, True, 0, 0)])
        assert device.read() == _DOWN_0
        assert device.read(0.5) == b""  # The old behaviour, when disabled
