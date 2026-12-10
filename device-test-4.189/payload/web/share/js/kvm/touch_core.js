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

// touches: [{identifier, x, y}] in pixels, relative to the stream box.
// geo: the area of the video inside the stream box, as from Stream.getGeometry().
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
