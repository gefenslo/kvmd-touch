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


from unittest import mock

from typing import Any

import pytest

from evdev import ecodes

from kvmd.yamlconf import make_config

from kvmd.plugins.hid import otg


# =====
_DIGITIZER = {"digitizer": {"device": "/dev/fake-digitizer"}}


def _make_plugin(monkeypatch: pytest.MonkeyPatch, override: dict) -> tuple[otg.Plugin, dict[str, Any]]:
    # Replaces the HID writer processes with mocks. Returns the plugin and the mocks,
    # keyed by the name of the device each one would write to.
    procs: dict[str, Any] = {}

    def patch(class_name: str) -> None:
        cls = getattr(otg, class_name, None)
        if cls is None:  # Lets the keyboard/mouse test also run without the digitizer code
            return

        def make(**kwargs: Any) -> Any:
            proc = mock.create_autospec(cls, instance=True)
            if class_name == "MouseProcess":
                proc.configure_mock(**{
                    "is_absolute.return_value":   kwargs["absolute"],
                    "get_win98_fix.return_value": False,
                    "get_state.return_value":     {"online": True, "absolute": kwargs["absolute"]},
                })
            else:
                state = {"online": True, "caps": False, "scroll": False, "num": False}
                proc.configure_mock(**{"get_state.return_value": state})
            procs[kwargs["device_path"]] = proc
            return proc

        monkeypatch.setattr(otg, class_name, make)

    for name in ["KeyboardProcess", "MouseProcess", "DigitizerProcess"]:
        patch(name)

    config = make_config({}, override, otg.Plugin.get_plugin_options())
    return (otg.Plugin(config), procs)


async def _use_keyboard_and_mouse(plugin: otg.Plugin) -> None:
    await plugin.sysprep()
    plugin.send_key_event(ecodes.KEY_A, True, False)
    plugin.send_key_event(ecodes.KEY_A, False, False)
    plugin.send_mouse_button_event(ecodes.BTN_LEFT, True)
    plugin.send_mouse_move_event(100, -200)
    plugin.send_mouse_wheel_event(0, 5)
    plugin.set_params(mouse_output="usb_rel")
    plugin.send_mouse_relative_event(10, -5)
    plugin.clear_events()
    await plugin.reset()
    await plugin.cleanup()


def _calls(proc: Any) -> list:
    queries = ["is_absolute", "get_win98_fix", "get_state"]
    return [call for call in proc.method_calls if call[0] not in queries]


def _check_keyboard_and_mouse_calls(procs: dict[str, Any]) -> None:
    common_end = [mock.call.send_clear_event(), mock.call.send_reset_event(), mock.call.cleanup()]
    assert _calls(procs["/dev/kvmd-hid-keyboard"]) == [
        mock.call.start(),
        mock.call.send_key_event(ecodes.KEY_A, True),
        mock.call.send_key_event(ecodes.KEY_A, False),
        *common_end,
    ]
    assert _calls(procs["/dev/kvmd-hid-mouse"]) == [
        mock.call.start(),
        mock.call.send_button_event(ecodes.BTN_LEFT, True),
        mock.call.send_move_event(100, -200),
        mock.call.send_wheel_event(0, 5),
        mock.call.send_clear_event(),  # Switching the mouse mode
        *common_end,
    ]
    assert _calls(procs["/dev/kvmd-hid-mouse-alt"]) == [
        mock.call.start(),
        mock.call.set_win98_fix(False),
        mock.call.send_relative_event(10, -5),
        *common_end,
    ]


# =====
@pytest.mark.asyncio
async def test_ok__otg__keyboard_and_mouse_routing(monkeypatch: pytest.MonkeyPatch) -> None:
    (plugin, procs) = _make_plugin(monkeypatch, {})
    await _use_keyboard_and_mouse(plugin)
    assert len(procs) == 3
    _check_keyboard_and_mouse_calls(procs)


@pytest.mark.asyncio
async def test_ok__otg__digitizer_disabled_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    (plugin, procs) = _make_plugin(monkeypatch, {})
    assert "/dev/fake-digitizer" not in procs
    plugin.send_touch_event([(0, True, 0, 0)])
    plugin.send_touch_event([])
    assert len(procs) == 3
    for proc in procs.values():
        assert _calls(proc) == []  # Touch events must not reach the keyboard or the mouse
    assert (await plugin.get_state())["digitizer"] == {"enabled": False, "online": False}


@pytest.mark.asyncio
async def test_ok__otg__digitizer_keeps_kbd_and_mouse(monkeypatch: pytest.MonkeyPatch) -> None:
    (plugin, procs) = _make_plugin(monkeypatch, _DIGITIZER)
    await _use_keyboard_and_mouse(plugin)
    _check_keyboard_and_mouse_calls(procs)
    assert _calls(procs["/dev/fake-digitizer"]) == [
        mock.call.start(),
        mock.call.send_clear_event(),
        mock.call.send_reset_event(),
        mock.call.cleanup(),
    ]


@pytest.mark.asyncio
async def test_ok__otg__touch_goes_only_to_digitizer(monkeypatch: pytest.MonkeyPatch) -> None:
    (plugin, procs) = _make_plugin(monkeypatch, _DIGITIZER)
    plugin.send_touch_event([(0, True, 100, -200)])
    for (path, proc) in procs.items():
        if path == "/dev/fake-digitizer":
            assert _calls(proc) == [mock.call.send_touch_event(((0, True, 100, -200),))]
        else:
            assert _calls(proc) == []
    assert (await plugin.get_state())["digitizer"] == {"enabled": True, "online": True}
