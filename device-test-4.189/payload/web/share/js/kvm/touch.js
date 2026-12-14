/*****************************************************************************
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
*****************************************************************************/


"use strict";


import {tools, $} from "../tools.js";

import {TouchSlots, makeContacts, drawnFrame} from "./touch_core.js";


// Real multitouch for the target (up to two fingers), instead of turning touches into
// the mouse. Works only with a USB digitizer on the server. Off by default.
// Turn it on with the switch in the mouse settings, or from the console: pikvmTouch.enable(true)
export function Touch(__getGeometry) {
	var self = this;

	/************************************************************************/

	var __ws = null;
	var __enabled = false;
	var __slots = new TouchSlots();
	var __sent_any = false; // The last frame sent had fingers in it

	var __init__ = function() {
		__enabled = tools.storage.getBool("hid.touch.enabled", false);

		let el = $("hid-touch-switch"); // The custom pages may not have it
		if (el) {
			el.checked = __enabled;
			tools.el.setOnClick(el, () => self.setEnabled(el.checked));
		}
		window.pikvmTouch = {
			"enable": (state=true) => self.setEnabled(!!state),
			"isEnabled": self.isEnabled,
		};

		for (let type of ["touchstart", "touchmove", "touchend", "touchcancel"]) {
			$("stream-box").addEventListener(type, __handler);
		}
	};

	/************************************************************************/

	self.isEnabled = () => __enabled;

	self.setEnabled = function(state) {
		if (!state) {
			self.releaseAll();
		}
		__enabled = state;
		tools.storage.setBool("hid.touch.enabled", state);
		let el = $("hid-touch-switch");
		if (el) {
			el.checked = state;
		}
		tools.info("Touch screen mode:", (state ? "on" : "off"));
	};

	self.setSocket = function(ws) {
		if (!ws) {
			__slots.clear();
			__sent_any = false;
		}
		__ws = ws;
	};

	self.releaseAll = function() {
		__slots.clear();
		if (__sent_any) {
			__send([]);
		}
	};

	/************************************************************************/

	var __handler = function(ev) {
		if (!__enabled) {
			return; // The mouse handlers take it
		}
		ev.preventDefault();
		if (ev.type === "touchstart") {
			for (let touch of ev.changedTouches) {
				__slots.start(touch.identifier);
			}
		} else if (ev.type === "touchend" || ev.type === "touchcancel") {
			for (let touch of ev.changedTouches) {
				__slots.end(touch.identifier);
			}
		}
		// ev.touches are the fingers which are still down: after the end event the lifted
		// ones are missing, and that is how the server learns about the lift.
		// Both the fingers and the frame are in client pixels, so it does not matter which
		// element the finger is over, nor how the page draws the video.
		let touches = [];
		for (let touch of ev.touches) {
			touches.push({
				"identifier": touch.identifier,
				"x": touch.clientX,
				"y": touch.clientY,
			});
		}
		__send(makeContacts(__slots, touches, __getFrame(), tools.remap));
	};

	// The box of the whole video frame on the screen, read from the element which really shows
	// the video, on every event: a custom page can change it at any moment (object-fit: cover,
	// another height, full screen). Stream.getGeometry() assumes "contain", so it is used only
	// for the size of the frame, and as a fallback.
	var __getFrame = function() {
		let geo = __getGeometry();
		let el = __getStreamElement();
		if (el && geo.real_width > 0 && geo.real_height > 0) {
			let rect = el.getBoundingClientRect();
			if (rect.width > 0 && rect.height > 0) {
				let style = window.getComputedStyle(el);
				return drawnFrame(
					rect, style.objectFit,
					{"width": geo.real_width, "height": geo.real_height},
					style.objectPosition,
				);
			}
		}
		let box = $("stream-box").getBoundingClientRect();
		return {"x": box.left + geo.x, "y": box.top + geo.y, "width": geo.width, "height": geo.height};
	};

	var __getStreamElement = function() {
		for (let id of ["stream-video", "stream-image", "stream-canvas"]) {
			let el = $(id);
			if (el && !el.classList.contains("hidden")) {
				return el;
			}
		}
		return null;
	};

	var __send = function(contacts) {
		__sent_any = (contacts.length > 0);
		if (__ws && !$("hid-mute-switch").checked) {
			tools.debug("Touch:", contacts);
			__ws.sendHidEvent({"event_type": "touch", "event": {"contacts": contacts}});
		}
	};

	__init__();
}
