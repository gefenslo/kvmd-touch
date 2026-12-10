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


import dataclasses

from typing import Generator
from typing import Iterable
from typing import Any

from ....logging import get_logger

from .device import BaseDeviceProcess

from .events import BaseEvent
from .events import ClearEvent
from .events import ResetEvent
from .events import TouchEvent
from .events import TouchContactEvent
from .events import DigitizerState
from .events import make_digitizer_report


# =====
class DigitizerProcess(BaseDeviceProcess):
    # A real touch screen reports a finger which is held still over and over.
    # Android releases it after a short silence, so we do the same.
    def __init__(self, keepalive_interval: float=0.03, **kwargs: Any) -> None:
        super().__init__(
            name="digitizer",
            read_size=0,
            initial_state={},
            keepalive_interval=keepalive_interval,
            **kwargs,
        )
        self.__state = DigitizerState()  # Used by the subprocess
        self.__touched: dict[int, TouchContactEvent] = {}  # Used by the parent process

    async def cleanup(self) -> None:
        try:
            await self._stop()
        finally:
            get_logger().info("Clearing HID-digitizer events ...")
            # The parent can't see self.__state of the subprocess, so release every
            # finger that has ever been down, at its last position. Releasing a finger
            # which is already up is better than leaving one stuck.
            if self.__touched:
                self._cleanup_write(make_digitizer_report([
                    dataclasses.replace(contact, tip=False)
                    for (_, contact) in sorted(self.__touched.items())
                ]))

    def send_clear_event(self) -> None:
        self._clear_queue()
        self._queue_event(ClearEvent())

    def send_reset_event(self) -> None:
        self._clear_queue()
        self._queue_event(ResetEvent())

    def send_touch_event(self, contacts: Iterable[tuple[int, bool, int, int]]) -> None:
        event = TouchEvent(tuple(
            TouchContactEvent(contact_id, tip, to_x, to_y)
            for (contact_id, tip, to_x, to_y) in contacts
        ))
        self.__touched.update({contact.contact_id: contact for contact in event.contacts if contact.tip})
        self._queue_event(event)

    # =====

    def _process_event(self, event: BaseEvent) -> Generator[bytes]:
        if isinstance(event, (ClearEvent, ResetEvent)):
            yield from self.__process_frame(())  # Release all contacts
        elif isinstance(event, TouchEvent):
            yield from self.__process_frame(event.contacts)
        else:
            raise RuntimeError(f"Not implemented event: {event}")

    def __process_frame(self, contacts: tuple[TouchContactEvent, ...]) -> Generator[bytes]:
        self.__state.update(contacts)
        if (report := self.__make_report()):
            yield report

    def _process_sent_report(self, report: bytes) -> None:
        _ = report  # Always the last one from __make_report()
        self.__state.mark_sent()

    def _get_next_report(self, failed: bytes) -> bytes:
        # A failed report is never repeated as is, it may be outdated by now
        _ = failed
        return (b"" if self.__state.is_synced() else self.__make_report())

    def _get_keepalive_report(self) -> bytes:
        contacts = self.__state.make_keepalive_contacts()
        return (make_digitizer_report(contacts) if contacts else b"")

    def __make_report(self) -> bytes:
        contacts = self.__state.make_contacts()
        # Nothing to say if no finger is down or has just lifted
        return (make_digitizer_report(contacts) if contacts else b"")
