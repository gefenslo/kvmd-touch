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
from .events import make_digitizer_report


# =====
class DigitizerProcess(BaseDeviceProcess):
    def __init__(self, **kwargs: Any) -> None:
        super().__init__(
            name="digitizer",
            read_size=0,
            initial_state={},
            **kwargs,
        )
        self.__contacts: dict[int, TouchContactEvent] = {}

    async def cleanup(self) -> None:
        try:
            await self._stop()
        finally:
            get_logger().info("Clearing HID-digitizer events ...")
            self._cleanup_write(make_digitizer_report([]))  # Release all contacts

    def send_clear_event(self) -> None:
        self._clear_queue()
        self._queue_event(ClearEvent())

    def send_reset_event(self) -> None:
        self._clear_queue()
        self._queue_event(ResetEvent())

    def send_touch_event(self, contacts: Iterable[tuple[int, bool, int, int]]) -> None:
        self._queue_event(TouchEvent(tuple(
            TouchContactEvent(contact_id, tip, to_x, to_y)
            for (contact_id, tip, to_x, to_y) in contacts
        )))

    # =====

    def _process_event(self, event: BaseEvent) -> Generator[bytes]:
        if isinstance(event, (ClearEvent, ResetEvent)):
            yield self.__process_clear_event()
        elif isinstance(event, TouchEvent):
            yield self.__process_touch_event(event)
        else:
            raise RuntimeError(f"Not implemented event: {event}")

    def __process_clear_event(self) -> bytes:
        self.__contacts = {}
        return make_digitizer_report([])

    def __process_touch_event(self, event: TouchEvent) -> bytes:
        # A slot absent from this frame has lifted -- see make_digitizer_report().
        self.__contacts = {contact.contact_id: contact for contact in event.contacts}
        return make_digitizer_report(list(self.__contacts.values()))
