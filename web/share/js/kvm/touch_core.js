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
