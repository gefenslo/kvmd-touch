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


from . import Hid


# =====
def make_digitizer_hid() -> Hid:
    # Two-contact touchscreen (Windows/Android multitouch digitizer protocol):
    #   - Touch Screen usage (Digitizer page 0x0D, usage 0x04)
    #   - 2 finger slots, each with Contact Identifier, Tip Switch, X, Y
    #   - Contact Count input field (how many slots are valid, starting from the first;
    #     this includes a finger which is being reported as lifted)
    #   - Contact Count Maximum feature report (always 2)
    #
    # Input report, 13 bytes:
    #   [id0, tip0, x0_lo, x0_hi, y0_lo, y0_hi,
    #    id1, tip1, x1_lo, x1_hi, y1_lo, y1_hi,
    #    contact_count]
    # X, Y: absolute, 0-32767 (same convention as our absolute mouse).
    #
    # Adapted from the descriptor VibiumDev/roadie uses for the same purpose
    # (gadget/hid/touch.desc, MIT licensed), with the Report ID left out:
    # like our other HID functions, the digitizer gets its own USB interface
    # here, so there's nothing for a Report ID to disambiguate between.
    #
    # The report packing in kvmd/plugins/hid/otg/events.py was also modeled on roadie
    # (internal/hid/gadget_report.go). The license of roadie:
    #
    #   MIT License
    #
    #   Copyright (c) 2026 Vibium
    #
    #   Permission is hereby granted, free of charge, to any person obtaining a copy
    #   of this software and associated documentation files (the "Software"), to deal
    #   in the Software without restriction, including without limitation the rights
    #   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    #   copies of the Software, and to permit persons to whom the Software is
    #   furnished to do so, subject to the following conditions:
    #
    #   The above copyright notice and this permission notice shall be included in all
    #   copies or substantial portions of the Software.
    #
    #   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    #   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    #   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    #   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    #   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    #   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    #   SOFTWARE.
    return Hid(
        protocol=0,  # None protocol
        subclass=0,  # No subclass

        report_length=13,

        report_descriptor=bytes([
            0x05, 0x0D,        # USAGE_PAGE (Digitizer)
            0x09, 0x04,        # USAGE (Touch Screen)
            0xA1, 0x01,        # COLLECTION (Application)

            # -- Contact 0 --
            0x05, 0x0D,        # USAGE_PAGE (Digitizer)
            0x09, 0x22,        # USAGE (Finger)
            0xA1, 0x02,        # COLLECTION (Logical)
            0x09, 0x51,        # USAGE (Contact Identifier)
            0x75, 0x08,        # REPORT_SIZE (8)
            0x95, 0x01,        # REPORT_COUNT (1)
            0x15, 0x00,        # LOGICAL_MINIMUM (0)
            0x25, 0x01,        # LOGICAL_MAXIMUM (1)
            0x81, 0x02,        # INPUT (Data,Var,Abs)
            0x09, 0x42,        # USAGE (Tip Switch)
            0x15, 0x00,        # LOGICAL_MINIMUM (0)
            0x25, 0x01,        # LOGICAL_MAXIMUM (1)
            0x75, 0x08,        # REPORT_SIZE (8)
            0x95, 0x01,        # REPORT_COUNT (1)
            0x81, 0x02,        # INPUT (Data,Var,Abs)
            0x05, 0x01,        # USAGE_PAGE (Generic Desktop)
            0x09, 0x30,        # USAGE (X)
            0x15, 0x00,        # LOGICAL_MINIMUM (0)
            0x26, 0xFF, 0x7F,  # LOGICAL_MAXIMUM (32767)
            0x75, 0x10,        # REPORT_SIZE (16)
            0x95, 0x01,        # REPORT_COUNT (1)
            0x81, 0x02,        # INPUT (Data,Var,Abs)
            0x09, 0x31,        # USAGE (Y)
            0x15, 0x00,        # LOGICAL_MINIMUM (0)
            0x26, 0xFF, 0x7F,  # LOGICAL_MAXIMUM (32767)
            0x75, 0x10,        # REPORT_SIZE (16)
            0x95, 0x01,        # REPORT_COUNT (1)
            0x81, 0x02,        # INPUT (Data,Var,Abs)
            0xC0,              # END_COLLECTION (Logical - contact 0)

            # -- Contact 1 --
            0x05, 0x0D,        # USAGE_PAGE (Digitizer)
            0x09, 0x22,        # USAGE (Finger)
            0xA1, 0x02,        # COLLECTION (Logical)
            0x09, 0x51,        # USAGE (Contact Identifier)
            0x75, 0x08,        # REPORT_SIZE (8)
            0x95, 0x01,        # REPORT_COUNT (1)
            0x15, 0x00,        # LOGICAL_MINIMUM (0)
            0x25, 0x01,        # LOGICAL_MAXIMUM (1)
            0x81, 0x02,        # INPUT (Data,Var,Abs)
            0x09, 0x42,        # USAGE (Tip Switch)
            0x15, 0x00,        # LOGICAL_MINIMUM (0)
            0x25, 0x01,        # LOGICAL_MAXIMUM (1)
            0x75, 0x08,        # REPORT_SIZE (8)
            0x95, 0x01,        # REPORT_COUNT (1)
            0x81, 0x02,        # INPUT (Data,Var,Abs)
            0x05, 0x01,        # USAGE_PAGE (Generic Desktop)
            0x09, 0x30,        # USAGE (X)
            0x15, 0x00,        # LOGICAL_MINIMUM (0)
            0x26, 0xFF, 0x7F,  # LOGICAL_MAXIMUM (32767)
            0x75, 0x10,        # REPORT_SIZE (16)
            0x95, 0x01,        # REPORT_COUNT (1)
            0x81, 0x02,        # INPUT (Data,Var,Abs)
            0x09, 0x31,        # USAGE (Y)
            0x15, 0x00,        # LOGICAL_MINIMUM (0)
            0x26, 0xFF, 0x7F,  # LOGICAL_MAXIMUM (32767)
            0x75, 0x10,        # REPORT_SIZE (16)
            0x95, 0x01,        # REPORT_COUNT (1)
            0x81, 0x02,        # INPUT (Data,Var,Abs)
            0xC0,              # END_COLLECTION (Logical - contact 1)

            # -- Contact Count --
            0x05, 0x0D,        # USAGE_PAGE (Digitizer)
            0x09, 0x54,        # USAGE (Contact Count)
            0x15, 0x00,        # LOGICAL_MINIMUM (0)
            0x25, 0x02,        # LOGICAL_MAXIMUM (2)
            0x75, 0x08,        # REPORT_SIZE (8)
            0x95, 0x01,        # REPORT_COUNT (1)
            0x81, 0x02,        # INPUT (Data,Var,Abs)

            # -- Contact Count Maximum (feature report) --
            0x09, 0x55,        # USAGE (Contact Count Maximum)
            0x15, 0x00,        # LOGICAL_MINIMUM (0)
            0x25, 0x02,        # LOGICAL_MAXIMUM (2)
            0x75, 0x08,        # REPORT_SIZE (8)
            0x95, 0x01,        # REPORT_COUNT (1)
            0xB1, 0x02,        # FEATURE (Data,Var,Abs)

            0xC0,              # END_COLLECTION (Application)
        ]),
    )
