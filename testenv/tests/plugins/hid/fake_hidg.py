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


# A FIFO instead of /dev/hidgN, to run the real HID writer processes in tests.


import os
import select
import time
import asyncio
import pathlib
import contextlib

from typing import Any

import pytest

from kvmd import usb
from kvmd import aiomulti


# =====
class FakeHidg:
    def __init__(self, path: str, report_len: int) -> None:
        os.mkfifo(path)
        self.path = path
        self.__report_len = report_len
        self.__read_fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
        self.__fill_fd = os.open(path, os.O_WRONLY | os.O_NONBLOCK)
        self.__filled = 0

    def close(self) -> None:
        self.unplug()
        if self.__fill_fd >= 0:
            os.close(self.__fill_fd)
            self.__fill_fd = -1

    def read(self, timeout: float=10) -> bytes:
        # Returns b"" if nothing has been written
        if not select.select([self.__read_fd], [], [], timeout)[0]:
            return b""
        return os.read(self.__read_fd, self.__report_len)

    def read_all(self) -> list[bytes]:
        reports: list[bytes] = []
        while (report := self.read(1)):
            reports.append(report)
        return reports

    def read_all_now(self, duration: float=0.0) -> list[bytes]:
        # Everything which arrives within `duration` seconds, plus what is already there.
        # For devices which keep writing and so never let read_all() finish
        end = time.monotonic() + duration
        reports: list[bytes] = []
        while True:
            left = end - time.monotonic()
            if (report := self.read(max(left, 0))):
                reports.append(report)
            elif left <= 0:
                return reports

    def block(self) -> None:
        # A full FIFO is never ready for writing, like a busy device
        for size in [4096, 1]:
            with contextlib.suppress(BlockingIOError):
                while True:
                    self.__filled += os.write(self.__fill_fd, b"\xAA" * size)

    def unblock(self) -> None:
        while self.__filled > 0:
            self.__filled -= len(os.read(self.__read_fd, min(self.__filled, 4096)))

    def unplug(self) -> None:
        # Without a reader every write() fails with an error
        if self.__read_fd >= 0:
            os.close(self.__read_fd)
            self.__read_fd = -1

    def replug(self) -> None:
        self.__read_fd = os.open(self.path, os.O_RDONLY | os.O_NONBLOCK)


def make_process(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: pathlib.Path,
    cls: type,
    report_len: int,
    write_retries: int=1000,
    **kwargs: Any,
) -> tuple[Any, FakeHidg]:

    async def join(self: aiomulti.AioMpProcess, timeout: float=0.0) -> bool:
        # The real one uses pidfd_open(), which is missing in an emulated test container
        _ = timeout
        await asyncio.to_thread(getattr(self, "_AioMpProcess__proc").join, 10)
        assert not self.is_alive()
        return True

    device = FakeHidg(str(tmp_path / "hidg"), report_len)

    # The subprocess is forked, so it gets these patches too
    monkeypatch.setattr(aiomulti.AioMpProcess, "async_join", join)
    monkeypatch.setattr(usb, "is_udc_configured", (lambda: True))
    # Called only in the subprocess, right after the fork. It must not keep
    # its copy of the reading side, or unplug() would not do anything
    monkeypatch.setattr(aiomulti, "rename_process", (lambda _: device.close()))

    proc = cls(
        notifier=aiomulti.AioMpNotifier(),
        device_path=device.path,
        select_timeout=0.01,
        queue_timeout=0.01,
        write_retries=write_retries,
        noop=False,
        **kwargs,
    )
    return (proc, device)
