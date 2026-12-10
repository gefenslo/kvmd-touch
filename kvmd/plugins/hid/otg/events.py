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
import dataclasses

from evdev import ecodes

from ....keyboard.mappings import UsbKey
from ....keyboard.mappings import KEYMAP

from ....mouse import MouseRange
from ....mouse import MouseDelta


# =====
class BaseEvent:
    pass


class ClearEvent(BaseEvent):
    pass


class ResetEvent(BaseEvent):
    pass


# =====
@dataclasses.dataclass(frozen=True)
class KeyEvent(BaseEvent):
    key:   UsbKey
    state: bool

    def __post_init__(self) -> None:
        assert (not self.key.is_mod)


@dataclasses.dataclass(frozen=True)
class ModifierEvent(BaseEvent):
    mod:   UsbKey
    state: bool

    def __post_init__(self) -> None:
        assert self.mod.is_mod


def make_keyboard_event(key: int, state: bool) -> (KeyEvent | ModifierEvent):
    usb_key = KEYMAP[key].usb
    if usb_key.is_mod:
        return ModifierEvent(usb_key, state)
    return KeyEvent(usb_key, state)


def get_led_caps(flags: int) -> bool:
    # https://wiki.osdev.org/USB_Human_Interface_Devices#LED_lamps
    return bool(flags & 2)


def get_led_scroll(flags: int) -> bool:
    return bool(flags & 4)


def get_led_num(flags: int) -> bool:
    return bool(flags & 1)


def make_keyboard_report(
    pressed_mods: set[UsbKey],
    pressed_keys: list[UsbKey | None],
) -> bytes:

    mods = 0
    for mod in pressed_mods:
        mods |= mod.code

    assert len(pressed_keys) == 6
    keys = [
        (0 if key is None else key.code)
        for key in pressed_keys
    ]
    return bytes([mods, 0] + keys)


# =====
@dataclasses.dataclass(frozen=True)
class MouseButtonEvent(BaseEvent):
    button: int
    state:  bool
    code:   int = 0

    def __post_init__(self) -> None:
        object.__setattr__(self, "code", {
            ecodes.BTN_LEFT:    0x1,
            ecodes.BTN_RIGHT:   0x2,
            ecodes.BTN_MIDDLE:  0x4,
            ecodes.BTN_BACK:    0x8,  # Back/Up
            ecodes.BTN_FORWARD: 0x10,  # Forward/Down
        }[self.button])


@dataclasses.dataclass(frozen=True)
class MouseMoveEvent(BaseEvent):
    to_x: int
    to_y: int
    win98_fix: bool = False
    to_fixed_x: int = 0
    to_fixed_y: int = 0

    def __post_init__(self) -> None:
        assert MouseRange.MIN <= self.to_x <= MouseRange.MAX
        assert MouseRange.MIN <= self.to_y <= MouseRange.MAX
        to_fixed_x = MouseRange.remap(self.to_x, 0, MouseRange.MAX)
        to_fixed_y = MouseRange.remap(self.to_y, 0, MouseRange.MAX)
        if self.win98_fix:
            # https://github.com/pikvm/pikvm/issues/159
            # For some reason, the correct implementation of this fix
            # is a shift to the left, and not to the right, as in VirtualBox
            to_fixed_x <<= 1
            to_fixed_y <<= 1
        object.__setattr__(self, "to_fixed_x", to_fixed_x)
        object.__setattr__(self, "to_fixed_y", to_fixed_y)


@dataclasses.dataclass(frozen=True)
class MouseRelativeEvent(BaseEvent):
    delta_x: int
    delta_y: int

    def __post_init__(self) -> None:
        assert MouseDelta.MIN <= self.delta_x <= MouseDelta.MAX
        assert MouseDelta.MIN <= self.delta_y <= MouseDelta.MAX


@dataclasses.dataclass(frozen=True)
class MouseWheelEvent(BaseEvent):
    delta_x: int
    delta_y: int

    def __post_init__(self) -> None:
        assert MouseDelta.MIN <= self.delta_x <= MouseDelta.MAX
        assert MouseDelta.MIN <= self.delta_y <= MouseDelta.MAX


# =====
@dataclasses.dataclass(frozen=True)
class TouchContactEvent:
    # One finger slot inside a TouchEvent frame. Not a BaseEvent on its own --
    # it only ever travels bundled inside a TouchEvent's `contacts` tuple.
    contact_id: int  # 0 or 1 -- the digitizer has exactly two finger slots
    tip: bool        # True while this finger is touching the screen
    to_x: int
    to_y: int
    to_fixed_x: int = 0
    to_fixed_y: int = 0

    def __post_init__(self) -> None:
        assert self.contact_id in (0, 1)
        assert MouseRange.MIN <= self.to_x <= MouseRange.MAX
        assert MouseRange.MIN <= self.to_y <= MouseRange.MAX
        object.__setattr__(self, "to_fixed_x", MouseRange.remap(self.to_x, 0, MouseRange.MAX))
        object.__setattr__(self, "to_fixed_y", MouseRange.remap(self.to_y, 0, MouseRange.MAX))


@dataclasses.dataclass(frozen=True)
class TouchEvent(BaseEvent):
    # A full frame: the state of every finger that is currently down.
    # A finger not present here has lifted -- see DigitizerState.
    contacts: tuple[TouchContactEvent, ...]

    def __post_init__(self) -> None:
        assert len(self.contacts) <= 2
        ids = [contact.contact_id for contact in self.contacts]
        assert len(ids) == len(set(ids)), f"Duplicate contact_id in one touch frame: {self.contacts}"


DIGITIZER_REPORT_LEN = 13  # 2 contacts * (id, tip, x_lo, x_hi, y_lo, y_hi) + contact_count
DIGITIZER_MAX_CONTACTS = 2


class DigitizerState:
    # Reports of a digitizer are not interchangeable like the keyboard or mouse ones:
    # a lift is mentioned only once, so it must not be lost if a write has failed.
    # This tracks what the client wants and what has been written to the host,
    # and builds every report from the difference between them.
    #
    # A finger has lifted if it was down and is now either absent or has tip=False.
    # The host is told about it with the tip switch cleared, at the last position
    # which was written to it. A finger which went down and up before it could be
    # written is not reported at all.

    def __init__(self) -> None:
        self.__down: dict[int, TouchContactEvent] = {}  # By the last frame of the client
        self.__sent: dict[int, TouchContactEvent] = {}  # Down for the host
        self.__lifting: set[int] = set()  # Lifted by the client, still down for the host
        self.__made: list[TouchContactEvent] = []  # Contacts of the last made report

    def update(self, contacts: tuple[TouchContactEvent, ...]) -> None:
        self.__down = {contact.contact_id: contact for contact in contacts if contact.tip}
        # Stays here even if the same ID goes down again: the lift must come first
        self.__lifting.update(set(self.__sent) - set(self.__down))

    def is_synced(self) -> bool:
        return (not self.__lifting and self.__down == self.__sent)

    def make_contacts(self) -> list[TouchContactEvent]:
        self.__made = []
        for contact_id in range(DIGITIZER_MAX_CONTACTS):
            if contact_id in self.__lifting:
                self.__made.append(dataclasses.replace(self.__sent[contact_id], tip=False))
            elif contact_id in self.__down:
                self.__made.append(self.__down[contact_id])
        return list(self.__made)

    def make_keepalive_contacts(self) -> list[TouchContactEvent]:
        # The fingers which the host believes are down, if it knows everything
        # the client wants. Otherwise there is a newer report on its way.
        if not self.is_synced():
            return []
        return [self.__sent[contact_id] for contact_id in sorted(self.__sent)]

    def mark_sent(self) -> None:
        # The report with the contacts from the last make_contacts() has been written
        for contact in self.__made:
            if contact.tip:
                self.__sent[contact.contact_id] = contact
            else:
                del self.__sent[contact.contact_id]
                self.__lifting.remove(contact.contact_id)
        self.__made = []


def make_digitizer_report(contacts: list[TouchContactEvent]) -> bytes:
    # The host reads only the first `contact_count` slots, so the reported contacts
    # are packed from the first slot. A finger is identified by its Contact
    # Identifier field, not by the slot which carries it.
    assert len(contacts) <= DIGITIZER_MAX_CONTACTS
    report = bytearray(DIGITIZER_REPORT_LEN)
    for (index, contact) in enumerate(contacts):
        off = index * 6
        report[off] = contact.contact_id
        report[off + 1] = (1 if contact.tip else 0)
        struct.pack_into("<H", report, off + 2, contact.to_fixed_x)
        struct.pack_into("<H", report, off + 4, contact.to_fixed_y)
    report[12] = len(contacts)
    return bytes(report)


def make_mouse_report(
    absolute: bool,
    buttons: int,
    move_x: int,
    move_y: int,
    wheel_x: (int | None),
    wheel_y: int,
) -> bytes:

    # XXX: Wheel Y before X: it's ok.
    # See /kvmd/apps/otg/hid/mouse.py for details

    if wheel_x is not None:
        return struct.pack(("<BHHbb" if absolute else "<Bbbbb"), buttons, move_x, move_y, wheel_y, wheel_x)
    else:
        return struct.pack(("<BHHb" if absolute else "<Bbbb"), buttons, move_x, move_y, wheel_y)
