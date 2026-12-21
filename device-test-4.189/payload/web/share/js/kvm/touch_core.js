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


// The logic of the touch screen mode without any browser API, so it can be tested with node.
// The digitizer on the target has two finger slots (0 and 1) and the server expects
// every frame to contain all the fingers which are down.


export function TouchSlots() {
	var self = this;

	var __ids = [null, null]; // Touch.identifier of the browser by the slot

	self.start = function(identifier) {
		let slot = self.slotOf(identifier);
		if (slot < 0) {
			slot = __ids.indexOf(null);
			if (slot >= 0) {
				__ids[slot] = identifier;
			}
		}
		return slot; // -1 for the third finger, which is ignored
	};

	self.slotOf = (identifier) => __ids.indexOf(identifier);

	self.end = function(identifier) {
		let slot = self.slotOf(identifier);
		if (slot >= 0) {
			__ids[slot] = null;
		}
	};

	self.clear = function() {
		__ids = [null, null];
	};

	self.isEmpty = () => (__ids[0] === null && __ids[1] === null);
}

// Where the video frame is really drawn, in the same pixels as the rect (client pixels).
// Stream.getGeometry() assumes "object-fit: contain" (the whole frame fits and is centered),
// but a custom page may use "cover" (the frame fills the element and is cropped), so it can not
// be used for touches. The browser draws the frame like this:
//   rect: {left, top, width, height} of the element which shows the video
//   fit: the computed object-fit
//   real: {width, height} of the video frame
//   position: the computed object-position, "50% 50%" by default
// Returns {x, y, width, height} of the whole frame, which may be bigger than the rect (cover).
export function drawnFrame(rect, fit, real, position) {
	if (!(real && real.width > 0 && real.height > 0 && rect.width > 0 && rect.height > 0)) {
		return {"x": rect.left, "y": rect.top, "width": rect.width, "height": rect.height};
	}
	let sx = rect.width / real.width;
	let sy = rect.height / real.height;
	if (fit === "fill") {
		// Two different scales
	} else if (fit === "cover") {
		sx = sy = Math.max(sx, sy);
	} else if (fit === "none") {
		sx = sy = 1;
	} else if (fit === "scale-down") {
		sx = sy = Math.min(sx, sy, 1);
	} else { // contain, and anything unknown
		sx = sy = Math.min(sx, sy);
	}
	let width = real.width * sx;
	let height = real.height * sy;
	let [px, py] = __parsePosition(position);
	return {
		"x": rect.left + (rect.width - width) * px.fraction + px.offset,
		"y": rect.top + (rect.height - height) * py.fraction + py.offset,
		"width": width,
		"height": height,
	};
}

// The computed value is always two parts, each a percentage or a length: "50% 50%", "10px 0%"
var __parsePosition = function(position) {
	let parts = String(position || "").trim().split(/\s+/);
	let result = [];
	for (let index = 0; index < 2; ++index) {
		let part = parts[index] || "50%";
		let value = parseFloat(part);
		if (!Number.isFinite(value)) {
			result.push({"fraction": 0.5, "offset": 0});
		} else if (part.endsWith("%")) {
			result.push({"fraction": value / 100, "offset": 0});
		} else if (part.endsWith("px")) {
			result.push({"fraction": 0, "offset": value});
		} else {
			result.push({"fraction": 0.5, "offset": 0}); // em, calc() and so on: the default
		}
	}
	return result;
};

// touches: [{identifier, x, y}] in pixels, in the same pixels as the geo.
// geo: the box of the whole video frame, as from drawnFrame().
// The target gets coordinates relative to the whole video frame, the same as the absolute
// mouse does. A phone which is shown in the middle of the frame has black bars on both sides,
// and the Android takes the whole frame as its screen, so the bars must count.
export function makeContacts(slots, touches, geo, remap) {
	let contacts = [];
	for (let touch of touches) {
		let slot = slots.slotOf(touch.identifier);
		if (slot >= 0) {
			contacts.push({
				"id": slot,
				"tip": true,
				"x": remap(touch.x - geo.x, 0, geo.width - 1, -32768, 32767),
				"y": remap(touch.y - geo.y, 0, geo.height - 1, -32768, 32767),
			});
		}
	}
	contacts.sort((a, b) => a.id - b.id);
	return contacts;
}

// Touch as a RELATIVE MOUSE, for targets which accept a mouse but not a touch digitizer (an iPhone).
// The same gestures as a laptop trackpad, with nothing drawn on the browser side:
//   one finger drag          moves the pointer (with a little acceleration)
//   tap                      left click; two taps in a row are a double click
//   tap, then touch and drag the left button is held while the finger moves (a drag)
//   hold still for 600 ms    right click
//   two fingers drag         scroll (wheel); two fingers tap: right click
// No browser API in here, so it can be tested with node. Every method returns a list of actions:
//   {"kind": "move", "x", "y"}                 whole mouse counts, may be bigger than 127
//   {"kind": "button", "button", "state", "delay"}  delay in ms from now (some targets drop a press that
//                                                    comes too soon after a release)
//   {"kind": "wheel", "x", "y"}                notches, the sign is the direction of the fingers
export const TOUCH_MOUSE_DEFAULTS = {
	"gain": 1.5,            // mouse counts per finger pixel, slow movement
	"accel": 0.35,          // more gain for a fast finger: gain * (1 + accel * speed), speed in px/ms
	"maxSpeed": 3,
	"deadZone": 6,          // px: a finger which moved less than this is still a tap
	"tapMs": 300,
	"longPressMs": 600,
	"tapDragMs": 300,       // touching again within this time after a tap starts a drag
	"tapDragDistance": 40,
	"minGapMs": 60,         // the least time between a release and the next press
	"clickHoldMs": 40,      // how long a click keeps the button pressed
	"pxPerNotch": 20,       // two fingers: pixels for one wheel notch
};

export function TouchMouse(options) {
	var self = this;

	var __o = Object.assign({}, TOUCH_MOUSE_DEFAULTS, options || {});
	var __fingers = new Map(); // identifier -> {x, y}
	var __gesture = null;
	var __last_tap = null; // {t, x, y}
	var __left_held = false;
	var __last_up_at = -1e9; // when the last release happens, including the scheduled ones
	var __rem_x = 0;
	var __rem_y = 0;

	self.isEmpty = () => (__fingers.size === 0);

	self.start = function(id, x, y, now) {
		if (__fingers.size >= 2 || __fingers.has(id)) {
			return []; // The third finger is ignored
		}
		__fingers.set(id, {"x": x, "y": y});
		let out = [];
		if (__fingers.size === 1) {
			let drag = (
				__last_tap !== null
				&& now - __last_tap.t <= __o.tapDragMs
				&& Math.hypot(x - __last_tap.x, y - __last_tap.y) <= __o.tapDragDistance
			);
			__gesture = {"kind": "one", "t0": now, "ax": x, "ay": y, "lx": x, "ly": y, "lt": now,
				"moved": false, "long": false, "drag": drag};
			__rem_x = __rem_y = 0;
		} else {
			__release(out, now);
			let c = __centroid();
			__gesture = {"kind": "two", "t0": now, "sx": c.x, "sy": c.y, "lx": c.x, "ly": c.y,
				"moved": false, "rx": 0, "ry": 0};
			__last_tap = null;
		}
		return out;
	};

	self.move = function(touches, now) {
		for (let touch of touches) {
			let finger = __fingers.get(touch.id);
			if (finger) {
				finger.x = touch.x;
				finger.y = touch.y;
			}
		}
		let g = __gesture;
		if (g === null) {
			return [];
		}
		let out = [];
		if (g.kind === "one") {
			let finger = __fingers.values().next().value;
			if (!g.moved) {
				if (Math.hypot(finger.x - g.ax, finger.y - g.ay) < __o.deadZone) {
					return out;
				}
				g.moved = true;
				if (g.drag) {
					__press(out, "left", now);
				}
			}
			let dx = finger.x - g.lx;
			let dy = finger.y - g.ly;
			let speed = Math.min(Math.hypot(dx, dy) / Math.max(1, now - g.lt), __o.maxSpeed);
			let k = __o.gain * (1 + __o.accel * speed);
			__rem_x += dx * k;
			__rem_y += dy * k;
			g.lx = finger.x;
			g.ly = finger.y;
			g.lt = now;
			let mx = Math.trunc(__rem_x);
			let my = Math.trunc(__rem_y);
			__rem_x -= mx;
			__rem_y -= my;
			if (mx || my) {
				out.push({"kind": "move", "x": mx, "y": my});
			}
		} else if (g.kind === "two" && __fingers.size === 2) {
			let c = __centroid();
			if (!g.moved) {
				if (Math.hypot(c.x - g.sx, c.y - g.sy) < __o.deadZone) {
					return out;
				}
				g.moved = true;
			}
			g.rx += c.x - g.lx;
			g.ry += c.y - g.ly;
			g.lx = c.x;
			g.ly = c.y;
			let wx = Math.trunc(g.rx / __o.pxPerNotch);
			let wy = Math.trunc(g.ry / __o.pxPerNotch);
			g.rx -= wx * __o.pxPerNotch;
			g.ry -= wy * __o.pxPerNotch;
			if (wx || wy) {
				out.push({"kind": "wheel", "x": wx, "y": wy});
			}
		}
		return out;
	};

	self.end = function(id, now) {
		if (!__fingers.has(id)) {
			return [];
		}
		__fingers.delete(id);
		let g = __gesture;
		let out = [];
		if (g === null) {
			return out;
		}
		if (g.kind === "one") {
			if (__left_held) {
				__release(out, now);
				__last_tap = null;
			} else if (!g.moved && !g.long && now - g.t0 <= __o.tapMs) {
				__click(out, "left", now);
				__last_tap = {"t": now, "x": g.ax, "y": g.ay};
			} else {
				__last_tap = null;
			}
			__gesture = null;
		} else if (g.kind === "two") {
			if (!g.moved && now - g.t0 <= __o.tapMs) {
				__click(out, "right", now);
			}
			// The finger which is left must not move the pointer
			__gesture = (__fingers.size > 0 ? {"kind": "drain"} : null);
		} else if (__fingers.size === 0) {
			__gesture = null;
		}
		return out;
	};

	// Called a bit after longPressMs from the start of a touch
	self.tick = function(now) {
		let g = __gesture;
		let out = [];
		if (g !== null && g.kind === "one" && !g.moved && !g.long && now - g.t0 >= __o.longPressMs) {
			g.long = true;
			__click(out, "right", now);
		}
		return out;
	};

	// A lost connection, a changed mode: nothing may stay pressed
	self.cancel = function(now) {
		let out = [];
		__release(out, now);
		__fingers.clear();
		__gesture = null;
		__last_tap = null;
		return out;
	};

	var __centroid = function() {
		let x = 0;
		let y = 0;
		for (let finger of __fingers.values()) {
			x += finger.x;
			y += finger.y;
		}
		return {"x": x / __fingers.size, "y": y / __fingers.size};
	};

	var __pressDelay = (now) => Math.max(0, __last_up_at + __o.minGapMs - now);

	var __press = function(out, button, now) {
		out.push({"kind": "button", "button": button, "state": true, "delay": __pressDelay(now)});
		if (button === "left") {
			__left_held = true;
		}
	};

	var __release = function(out, now) {
		if (__left_held) {
			__left_held = false;
			out.push({"kind": "button", "button": "left", "state": false, "delay": 0}); // Never held back
			__last_up_at = now;
		}
	};

	var __click = function(out, button, now) {
		let delay = __pressDelay(now);
		out.push({"kind": "button", "button": button, "state": true, "delay": delay});
		out.push({"kind": "button", "button": button, "state": false, "delay": delay + __o.clickHoldMs});
		__last_up_at = now + delay + __o.clickHoldMs;
	};
}
