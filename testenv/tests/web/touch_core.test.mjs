// Run: node --test testenv/tests/web/
import test from "node:test";
import assert from "node:assert/strict";

import {TouchSlots, makeContacts} from "../../../web/share/js/kvm/touch_core.js";

// The same as tools.remap in web/share/js/tools.js
const remap = (value, in_min, in_max, out_min, out_max) => {
	let result = Math.round((value - in_min) * (out_max - out_min) / ((in_max - in_min) || 1) + out_min);
	return Math.min(Math.max(result, out_min), out_max);
};

// A 1920x1080 video, shown in a 1920x1080 stream box
const FULL = {"x": 0, "y": 0, "width": 1920, "height": 1080};
// The same video in a taller box: bars at the top and the bottom
const BARS = {"x": 0, "y": 100, "width": 1920, "height": 1080};


test("slots: first two fingers get 0 and 1, the third is ignored", () => {
	let slots = new TouchSlots();
	assert.equal(slots.start(7), 0);
	assert.equal(slots.start(3), 1);
	assert.equal(slots.start(9), -1);
	assert.equal(slots.slotOf(9), -1);
});

test("slots: the same finger keeps its slot", () => {
	let slots = new TouchSlots();
	slots.start(7);
	slots.start(3);
	assert.equal(slots.start(3), 1);
	assert.equal(slots.slotOf(7), 0);
});

test("slots: a lifted finger frees its slot, the other one keeps its own", () => {
	let slots = new TouchSlots();
	slots.start(7);
	slots.start(3);
	slots.end(7);
	assert.equal(slots.slotOf(3), 1);
	assert.equal(slots.start(11), 0);
});

test("slots: clear and isEmpty", () => {
	let slots = new TouchSlots();
	assert.ok(slots.isEmpty());
	slots.start(1);
	assert.ok(!slots.isEmpty());
	slots.clear();
	assert.ok(slots.isEmpty());
	assert.equal(slots.slotOf(1), -1);
});

test("contacts: corners and center of the whole frame", () => {
	let slots = new TouchSlots();
	slots.start(1);
	let at = (x, y) => makeContacts(slots, [{"identifier": 1, x, y}], FULL, remap)[0];
	assert.deepEqual(at(0, 0), {"id": 0, "tip": true, "x": -32768, "y": -32768});
	assert.deepEqual(at(1919, 1079), {"id": 0, "tip": true, "x": 32767, "y": 32767});
	let center = at(960, 540);
	assert.ok(Math.abs(center.x) <= 20 && Math.abs(center.y) <= 40);
});

test("contacts: black bars of the page are outside the video and clamp", () => {
	let slots = new TouchSlots();
	slots.start(1);
	let top = makeContacts(slots, [{"identifier": 1, "x": 500, "y": 10}], BARS, remap)[0];
	assert.equal(top.y, -32768);
	let inside = makeContacts(slots, [{"identifier": 1, "x": 500, "y": 100}], BARS, remap)[0];
	assert.equal(inside.y, -32768); // The first line of the video
	let bottom = makeContacts(slots, [{"identifier": 1, "x": 500, "y": 5000}], BARS, remap)[0];
	assert.equal(bottom.y, 32767);
});

test("contacts: the bars inside the video (a phone in the middle) count as the screen", () => {
	// A tap on the left edge of the phone image (x = 660 of 1920) must not become x = -32768
	let slots = new TouchSlots();
	slots.start(1);
	let phone_left = makeContacts(slots, [{"identifier": 1, "x": 660, "y": 540}], FULL, remap)[0];
	assert.ok(phone_left.x > -32768 + 10000 && phone_left.x < 0);
});

test("contacts: two fingers are sorted by slot, an unknown finger is dropped", () => {
	let slots = new TouchSlots();
	slots.start(8);
	slots.start(2);
	let contacts = makeContacts(slots, [
		{"identifier": 2, "x": 0, "y": 0},
		{"identifier": 5, "x": 0, "y": 0},
		{"identifier": 8, "x": 0, "y": 0},
	], FULL, remap);
	assert.deepEqual(contacts.map((c) => c.id), [0, 1]);
});

test("contacts: no fingers is an empty frame (lift all)", () => {
	assert.deepEqual(makeContacts(new TouchSlots(), [], FULL, remap), []);
});

test("contacts: fits the validators of the server", () => {
	let slots = new TouchSlots();
	slots.start(1);
	for (let [x, y] of [[-5000, -5000], [99999, 99999], [0, 0]]) {
		let c = makeContacts(slots, [{"identifier": 1, x, y}], FULL, remap)[0];
		assert.ok(c.x >= -32768 && c.x <= 32767 && c.y >= -32768 && c.y <= 32767);
		assert.ok(Number.isInteger(c.x) && Number.isInteger(c.y));
	}
});
