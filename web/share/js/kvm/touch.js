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

import {TouchSlots, makeContacts, drawnFrame, TouchMouse} from "./touch_core.js";


// Touch screen mode. Off by default. Two ways, chosen by what the target accepts:
//   "digitizer": real multitouch (up to two fingers) through a USB digitizer on the server. For Android.
//   "mouse": the touches are a relative mouse, like a trackpad (see TouchMouse). For an iPhone, which
//            has no support for a USB digitizer. Needs the relative mouse output of the server.
// Turn it on with the switch in the mouse settings, or from the console:
//   pikvmTouch.setMode("digitizer"), pikvmTouch.setMode("mouse"), pikvmTouch.setMode("off")
// pikvmTouch.enable(true) means the last used mode, "digitizer" by default.
export function Touch(__getGeometry) {
	var self = this;

	/************************************************************************/

	var __ws = null;
	var __enabled = false;
	var __mode = "digitizer"; // The mode when it is on, and the one to come back to
	var __slots = new TouchSlots();
	var __sent_any = false; // The last frame sent had fingers in it
	var __mouse = new TouchMouse();
	var __mouse_timers = new Set();
	var __long_press_timer = null;

	var __init__ = function() {
		__enabled = tools.storage.getBool("hid.touch.enabled", false);
		__mode = (tools.storage.get("hid.touch.mode", "digitizer") === "mouse" ? "mouse" : "digitizer");

		let el = $("hid-touch-switch"); // The custom pages may not have it
		if (el) {
			el.checked = __enabled;
			tools.el.setOnClick(el, () => self.setEnabled(el.checked));
		}
		window.pikvmTouch = {
			"enable": (state=true) => self.setEnabled(!!state),
			"isEnabled": self.isEnabled,
			"setMode": self.setMode,
			"getMode": self.getMode,
		};
		__createButton();

		for (let type of ["touchstart", "touchmove", "touchend", "touchcancel"]) {
			$("stream-box").addEventListener(type, __handler);
		}
	};

	/************************************************************************/

	self.isEnabled = () => __enabled;

	// "off", "digitizer" or "mouse"
	self.getMode = () => (__enabled ? __mode : "off");

	self.setMode = function(mode) {
		if (mode === "digitizer" || mode === "mouse") {
			if (__enabled && mode !== __mode) {
				self.releaseAll(); // Whatever the old mode holds must not stay pressed
			}
			__mode = mode;
			tools.storage.set("hid.touch.mode", mode);
			__setOn(true);
		} else {
			self.setEnabled(false);
		}
	};

	self.setEnabled = function(state) {
		if (!state) {
			self.releaseAll();
		}
		__setOn(state);
	};

	var __setOn = function(state) {
		__enabled = state;
		tools.storage.setBool("hid.touch.enabled", state);
		let el = $("hid-touch-switch");
		if (el) {
			el.checked = state;
		}
		__paintButton();
		tools.info("Touch screen mode:", (state ? __mode : "off"));
	};

	// A button in the navbar which goes through the modes: off, Android (digitizer), iPhone (mouse).
	// The page does not need to know about it, so it works with the custom pages as well, and the
	// switch in the mouse settings (digitizer only) keeps working next to it.
	var __createButton = function() {
		let navbar = $("navbar");
		if (!navbar || $("touch-mode-btn")) {
			return;
		}
		let li = document.createElement("li");
		li.className = "right";
		let button = document.createElement("button");
		button.id = "touch-mode-btn";
		button.className = "menu-item";
		button.title = "Touch screen mode: off, Android (a USB digitizer) or iPhone (a relative mouse)";
		button.style.cssText = "font-weight: bold; color: white; padding: 0px 15px; border: none; cursor: pointer;";
		button.addEventListener("click", () => {
			let next = {"off": "digitizer", "digitizer": "mouse", "mouse": "off"}[self.getMode()];
			self.setMode(next);
		});
		li.appendChild(button);
		navbar.appendChild(li);
		__paintButton();
	};

	var __paintButton = function() {
		let button = $("touch-mode-btn");
		if (button) {
			let mode = self.getMode();
			button.textContent = {"off": "Touch: off", "digitizer": "Touch: Android", "mouse": "Touch: iPhone"}[mode];
			button.style.backgroundColor = {"off": "#616161", "digitizer": "#00a844", "mouse": "#0277bd"}[mode];
		}
	};

	self.setSocket = function(ws) {
		if (!ws) {
			__slots.clear();
			__sent_any = false;
			__mouse.cancel(performance.now()); // Without a socket a held button can not be released, it is dropped
			__clearMouse();
		}
		__ws = ws;
	};

	self.releaseAll = function() {
		__slots.clear();
		if (__sent_any) {
			__send([]);
		}
		__runMouse(__mouse.cancel(performance.now()));
		__clearMouse();
	};

	/************************************************************************/

	var __handler = function(ev) {
		if (!__enabled) {
			return; // The mouse handlers take it
		}
		ev.preventDefault();
		if (__mode === "mouse") {
			__mouseHandler(ev);
			return;
		}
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

	// Touch as a relative mouse: the fingers go to TouchMouse, which answers with what to send.
	var __mouseHandler = function(ev) {
		let now = performance.now();
		let out = [];
		if (ev.type === "touchstart") {
			for (let touch of ev.changedTouches) {
				out.push(...__mouse.start(touch.identifier, touch.clientX, touch.clientY, now));
			}
			if (__long_press_timer === null && ev.touches.length === 1) {
				// TouchMouse decides if it is a long press, this only wakes it up
				__long_press_timer = window.setTimeout(() => {
					__long_press_timer = null;
					__runMouse(__mouse.tick(performance.now()));
				}, 650);
			}
		} else if (ev.type === "touchmove") {
			let touches = [];
			for (let touch of ev.touches) {
				touches.push({"id": touch.identifier, "x": touch.clientX, "y": touch.clientY});
			}
			out.push(...__mouse.move(touches, now));
		} else { // touchend, touchcancel
			for (let touch of ev.changedTouches) {
				out.push(...__mouse.end(touch.identifier, now));
			}
		}
		__runMouse(out);
	};

	var __runMouse = function(actions) {
		for (let action of actions) {
			if (action.kind === "move") {
				// One event carries a signed byte per axis
				let x = action.x;
				let y = action.y;
				let deltas = [];
				while (x || y) {
					let dx = Math.min(Math.max(x, -127), 127);
					let dy = Math.min(Math.max(y, -127), 127);
					deltas.push({"x": dx, "y": dy});
					x -= dx;
					y -= dy;
				}
				__sendMouse("mouse_relative", {"delta": deltas, "squash": true});
			} else if (action.kind === "wheel") {
				__sendMouse("mouse_wheel", {"delta": {
					"x": Math.min(Math.max(action.x, -127), 127),
					"y": Math.min(Math.max(action.y, -127), 127),
				}});
			} else if (action.kind === "button") {
				let ev = {"button": action.button, "state": action.state};
				if (action.delay > 0) {
					let timer = window.setTimeout(() => {
						__mouse_timers.delete(timer);
						__sendMouse("mouse_button", ev);
					}, action.delay);
					__mouse_timers.add(timer);
				} else {
					__sendMouse("mouse_button", ev);
				}
			}
		}
	};

	var __clearMouse = function() {
		for (let timer of __mouse_timers) {
			window.clearTimeout(timer);
		}
		__mouse_timers.clear();
		if (__long_press_timer !== null) {
			window.clearTimeout(__long_press_timer);
			__long_press_timer = null;
		}
	};

	var __sendMouse = function(type, event) {
		if (__ws && !$("hid-mute-switch").checked) {
			tools.debug("Touch mouse:", type, event);
			__ws.sendHidEvent({"event_type": type, "event": event});
		}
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
