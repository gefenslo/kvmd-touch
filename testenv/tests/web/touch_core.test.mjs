// Run: node --test testenv/tests/web/
import test from "node:test";
import assert from "node:assert/strict";

import {TouchSlots, makeContacts, drawnFrame, TouchMouse} from "../../../web/share/js/kvm/touch_core.js";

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


// drawnFrame(): where the browser really draws the video frame for an element with object-fit
const REAL = {"width": 1920, "height": 1080};
const rectOf = (left, top, width, height) => ({left, top, width, height});
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 0.01, `${message}: ${actual} != ${expected}`);
const contactAt = (frame, x, y) => {
	let slots = new TouchSlots();
	slots.start(1);
	return makeContacts(slots, [{"identifier": 1, x, y}], frame, remap)[0];
};

test("frame: contain in an element of the same shape is the element", () => {
	let frame = drawnFrame(rectOf(10, 20, 1920, 1080), "contain", REAL, "50% 50%");
	assert.deepEqual(frame, {"x": 10, "y": 20, "width": 1920, "height": 1080});
	let center = contactAt(frame, 10 + 960, 20 + 540);
	assert.ok(Math.abs(center.x) <= 20 && Math.abs(center.y) <= 40);
});

test("frame: contain in a taller element has bars at the top and the bottom (as before)", () => {
	let frame = drawnFrame(rectOf(0, 0, 960, 1000), "contain", REAL, "50% 50%");
	near(frame.width, 960, "width");
	near(frame.height, 540, "height");
	near(frame.x, 0, "x");
	near(frame.y, 230, "y");
	// The same numbers as the old getGeometry() gave for this element
	let old = {"x": 0, "y": 230, "width": 960, "height": 540};
	assert.deepEqual(contactAt(frame, 300, 400), contactAt(old, 300, 400));
});

test("frame: cover in a taller element is wider than the element, its left edge is negative", () => {
	// The enlarged view: a 1000x1000 element, the 16:9 frame fills the height and is cropped at the sides
	let frame = drawnFrame(rectOf(0, 0, 1000, 1000), "cover", REAL, "50% 50%");
	near(frame.height, 1000, "height");
	near(frame.width, 1000 * 1920 / 1080, "width");
	assert.ok(frame.x < 0);
	near(frame.x, (1000 - frame.width) / 2, "x");
	// The center of the element is the center of the frame
	let center = contactAt(frame, 500, 500);
	assert.ok(Math.abs(center.x) <= 20 && Math.abs(center.y) <= 40);
	// The left edge of the element is not the left edge of the frame: the cropped part is further left
	let left = contactAt(frame, 0, 500);
	assert.ok(left.x > -32768 + 5000, `left x ${left.x}`);
	assert.ok(left.x < 0);
	// The top and the bottom of the element are the top and the bottom of the frame
	assert.equal(contactAt(frame, 500, 0).y, -32768);
	assert.equal(contactAt(frame, 500, 999).y, 32767);
});

test("frame: cover in a wider element is cropped at the top and the bottom", () => {
	let frame = drawnFrame(rectOf(0, 0, 1920, 600), "cover", REAL, "50% 50%");
	near(frame.width, 1920, "width");
	near(frame.height, 1080, "height");
	near(frame.y, -240, "y");
});

test("frame: the touch is clamped to the frame", () => {
	let frame = drawnFrame(rectOf(100, 100, 960, 1000), "contain", REAL, "50% 50%");
	// Above and below the frame (in the bars), and far outside
	assert.equal(contactAt(frame, 500, 110).y, -32768);
	assert.equal(contactAt(frame, 500, 1090).y, 32767);
	assert.equal(contactAt(frame, -500, 500).x, -32768);
	assert.equal(contactAt(frame, 99999, 500).x, 32767);
});

test("frame: fill uses two scales", () => {
	let frame = drawnFrame(rectOf(0, 0, 500, 500), "fill", REAL, "50% 50%");
	near(frame.x, 0, "x");
	near(frame.y, 0, "y");
	near(frame.width, 500, "width");
	near(frame.height, 500, "height");
	assert.equal(contactAt(frame, 499, 0).x, 32767);
	assert.equal(contactAt(frame, 0, 499).y, 32767);
});

test("frame: none and scale-down", () => {
	let none = drawnFrame(rectOf(0, 0, 1000, 500), "none", REAL, "50% 50%");
	assert.deepEqual(none, {"x": -460, "y": -290, "width": 1920, "height": 1080});
	// scale-down never makes it bigger
	let small = drawnFrame(rectOf(0, 0, 3840, 2160), "scale-down", REAL, "50% 50%");
	assert.deepEqual(small, {"x": 960, "y": 540, "width": 1920, "height": 1080});
	let shrunk = drawnFrame(rectOf(0, 0, 960, 540), "scale-down", REAL, "50% 50%");
	assert.deepEqual(shrunk, {"x": 0, "y": 0, "width": 960, "height": 540});
});

test("frame: object-position", () => {
	let left = drawnFrame(rectOf(0, 0, 1000, 1000), "cover", REAL, "0% 50%");
	near(left.x, 0, "left x");
	let right = drawnFrame(rectOf(0, 0, 1000, 1000), "cover", REAL, "100% 50%");
	near(right.x, 1000 - 1000 * 1920 / 1080, "right x");
	let px = drawnFrame(rectOf(0, 0, 1000, 1000), "cover", REAL, "-30px 0%");
	near(px.x, -30, "px x");
	near(px.y, 0, "px y");
	// Nonsense falls back to the center
	let junk = drawnFrame(rectOf(0, 0, 1000, 1000), "cover", REAL, "calc(1em) auto");
	near(junk.x, (1000 - 1000 * 1920 / 1080) / 2, "junk x");
	let none = drawnFrame(rectOf(0, 0, 1000, 1000), "cover", REAL, undefined);
	near(none.x, (1000 - 1000 * 1920 / 1080) / 2, "undefined position");
});

test("frame: the enlarged view with a phone in the middle of the frame", () => {
	// The phone is the middle 25% of the frame width (37.5% .. 62.5%). In the enlarged view of the
	// team (a tall element, cover) the phone is what you see, and a touch on the corner of the phone
	// as drawn must arrive at the corner of the phone in frame coordinates.
	let rect = rectOf(300, 0, 1000, 1200);
	let frame = drawnFrame(rect, "cover", REAL, "50% 50%");
	let phone_left_px = frame.x + frame.width * 0.375; // where the phone's left edge is on the screen
	let top_left = contactAt(frame, phone_left_px, rect.top + 1);
	let expect_x = Math.round(-32768 + 0.375 * 65535);
	assert.ok(Math.abs(top_left.x - expect_x) <= 40, `x ${top_left.x} != ${expect_x}`);
	// One pixel below the top of the frame (the element is exactly as tall as the frame here)
	assert.ok(Math.abs(top_left.y - Math.round(-32768 + 65535 / (frame.height - 1))) <= 1, `y ${top_left.y}`);
	// The phone's right edge too
	let phone_right_px = frame.x + frame.width * 0.625;
	let right = contactAt(frame, phone_right_px, rect.top + 600);
	let expect_right = Math.round(-32768 + 0.625 * 65535);
	assert.ok(Math.abs(right.x - expect_right) <= 40, `x ${right.x} != ${expect_right}`);
});

test("frame: an element or a frame without a size falls back to the element box", () => {
	assert.deepEqual(
		drawnFrame(rectOf(5, 6, 100, 50), "cover", {"width": 0, "height": 0}, "50% 50%"),
		{"x": 5, "y": 6, "width": 100, "height": 50},
	);
	assert.deepEqual(
		drawnFrame(rectOf(5, 6, 0, 0), "cover", REAL, "50% 50%"),
		{"x": 5, "y": 6, "width": 0, "height": 0},
	);
});

test("frame: switching the layout changes the mapping of the very same finger", () => {
	// A finger at the same place on the screen means a different place of the frame after the
	// layout changed. That is why the frame is read on every event and not cached.
	let normal = drawnFrame(rectOf(0, 0, 1000, 563), "contain", REAL, "50% 50%");
	let enlarged = drawnFrame(rectOf(0, 0, 1000, 1000), "cover", REAL, "50% 50%");
	let a = contactAt(normal, 100, 300);
	let b = contactAt(enlarged, 100, 300);
	assert.notEqual(a.x, b.x);
});

// Touch as a relative mouse (for the iPhone)
const clicks = (actions, button) => actions.filter((a) => a.kind === "button" && a.button === button);
const pairs = (actions) => actions.map((a) => [a.button, a.state]);

test("mouse: a tap is a left click, press then release", () => {
	let m = new TouchMouse();
	assert.deepEqual(m.start(1, 100, 100, 0), []);
	let out = m.end(1, 80);
	assert.deepEqual(pairs(out), [["left", true], ["left", false]]);
	assert.equal(out[0].delay, 0);
	assert.ok(out[1].delay > out[0].delay);
	assert.ok(m.isEmpty());
});

test("mouse: a finger which moves a little is still a tap", () => {
	let m = new TouchMouse();
	m.start(1, 100, 100, 0);
	assert.deepEqual(m.move([{id: 1, x: 103, y: 102}], 20), []);
	assert.equal(clicks(m.end(1, 90), "left").length, 2);
});

test("mouse: a slow touch is not a tap", () => {
	let m = new TouchMouse();
	m.start(1, 100, 100, 0);
	assert.deepEqual(m.end(1, 400), []);
});

test("mouse: dragging moves the pointer and does not click", () => {
	let m = new TouchMouse();
	m.start(1, 100, 100, 0);
	let moves = [];
	for (let i = 1; i <= 10; i++) {
		moves.push(...m.move([{id: 1, x: 100 + i * 10, y: 100}], i * 16));
	}
	assert.ok(moves.length > 0);
	assert.ok(moves.every((a) => a.kind === "move" && a.x > 0 && a.y === 0));
	assert.deepEqual(m.end(1, 200), []);
});

test("mouse: the movement is smooth, nothing is lost to rounding", () => {
	let m = new TouchMouse({gain: 1, accel: 0});
	m.start(1, 0, 0, 0);
	let sum = m.move([{id: 1, x: 10, y: 0}], 16).reduce((s, a) => s + a.x, 0); // leaves the dead zone
	for (let i = 0; i < 100; i++) { // 100 steps of 0.4 px: 40 px more
		let out = m.move([{id: 1, x: 10 + (i + 1) * 0.4, y: 0}], 32 + i * 16);
		sum += out.reduce((s, a) => s + a.x, 0);
	}
	assert.ok(Math.abs(sum - 50) <= 1, `sum ${sum}`);
});

test("mouse: a fast finger goes further than a slow one", () => {
	let go = (ms) => {
		let m = new TouchMouse();
		m.start(1, 0, 0, 0);
		let sum = 0;
		for (let i = 1; i <= 10; i++) {
			sum += m.move([{id: 1, x: i * 20, y: 0}], i * ms).reduce((s, a) => s + a.x, 0);
		}
		return sum;
	};
	assert.ok(go(8) > go(80));
});

test("mouse: a double tap is two clicks", () => {
	let m = new TouchMouse();
	m.start(1, 50, 50, 0);
	m.end(1, 50);
	m.start(1, 52, 50, 120);
	let out = m.end(1, 170);
	assert.deepEqual(pairs(out), [["left", true], ["left", false]]);
});

test("mouse: a press never comes sooner than the minimum gap after a release", () => {
	let m = new TouchMouse({minGapMs: 60, clickHoldMs: 40});
	m.start(1, 0, 0, 0);
	let first = m.end(1, 10);              // press at 10, release at 50
	let releaseAt = 10 + first[1].delay;
	m.start(1, 0, 0, 52);
	let second = m.end(1, 60);
	let pressAt = 60 + second[0].delay;
	assert.ok(pressAt - releaseAt >= 60, `gap ${pressAt - releaseAt}`);
});

test("mouse: tap, touch again and drag holds the left button", () => {
	let m = new TouchMouse();
	m.start(1, 50, 50, 0);
	m.end(1, 50);
	m.start(1, 52, 50, 150);
	let out = m.move([{id: 1, x: 90, y: 50}], 170);
	assert.deepEqual([out[0].kind, out[0].button, out[0].state], ["button", "left", true]);
	assert.ok(out.some((a) => a.kind === "move"));
	assert.deepEqual(pairs(m.end(1, 400)), [["left", false]]);
});

test("mouse: a second touch which does not move is a second click and not a drag", () => {
	let m = new TouchMouse();
	m.start(1, 50, 50, 0);
	m.end(1, 50);
	m.start(1, 50, 50, 150);
	assert.deepEqual(m.move([{id: 1, x: 51, y: 50}], 160), []);
	assert.equal(clicks(m.end(1, 200), "left").length, 2);
});

test("mouse: holding still is a right click, and the lift does not add a left click", () => {
	let m = new TouchMouse();
	m.start(1, 50, 50, 0);
	assert.deepEqual(m.tick(300), []);
	assert.deepEqual(pairs(m.tick(650)), [["right", true], ["right", false]]);
	assert.deepEqual(m.tick(700), [], "only once");
	assert.deepEqual(m.end(1, 800), []);
});

test("mouse: the long press does not fire after the finger moved", () => {
	let m = new TouchMouse();
	m.start(1, 50, 50, 0);
	m.move([{id: 1, x: 90, y: 50}], 100);
	assert.deepEqual(m.tick(650), []);
});

test("mouse: two fingers dragging up scroll with the sign of the fingers, the pointer stays", () => {
	let m = new TouchMouse({pxPerNotch: 20});
	m.start(1, 100, 300, 0);
	m.start(2, 160, 300, 5);
	let all = [];
	for (let i = 1; i <= 10; i++) {
		all.push(...m.move([{id: 1, x: 100, y: 300 - i * 20}, {id: 2, x: 160, y: 300 - i * 20}], 5 + i * 16));
	}
	assert.ok(all.every((a) => a.kind === "wheel"));
	assert.equal(all.reduce((s, a) => s + a.y, 0), -10);
	assert.equal(all.reduce((s, a) => s + a.x, 0), 0);
	assert.deepEqual(m.end(1, 300), []);
	assert.deepEqual(m.end(2, 305), []);
	assert.ok(m.isEmpty());
});

test("mouse: scrolling sideways works too", () => {
	let m = new TouchMouse({pxPerNotch: 20});
	m.start(1, 100, 300, 0);
	m.start(2, 160, 300, 5);
	let sum = 0;
	for (let i = 1; i <= 5; i++) {
		sum += m.move([{id: 1, x: 100 + i * 20, y: 300}, {id: 2, x: 160 + i * 20, y: 300}], 5 + i * 16)
			.reduce((s, a) => s + a.x, 0);
	}
	assert.equal(sum, 5);
});

test("mouse: a two finger tap is a right click, the finger which is left does not move the pointer", () => {
	let m = new TouchMouse();
	m.start(1, 100, 100, 0);
	m.start(2, 160, 100, 5);
	assert.deepEqual(pairs(m.end(1, 80)), [["right", true], ["right", false]]);
	assert.deepEqual(m.move([{id: 2, x: 200, y: 140}], 100), []);
	assert.deepEqual(m.end(2, 120), []);
	assert.ok(m.isEmpty());
	m.start(3, 10, 10, 500); // and the next single finger works as usual
	assert.equal(clicks(m.end(3, 540), "left").length, 2);
});

test("mouse: the second finger releases a drag which was started by the first", () => {
	let m = new TouchMouse();
	m.start(1, 50, 50, 0);
	m.end(1, 50);
	m.start(1, 52, 50, 150);
	m.move([{id: 1, x: 90, y: 50}], 170);
	assert.deepEqual(pairs(m.start(2, 200, 200, 200)), [["left", false]]);
});

test("mouse: a third finger is ignored", () => {
	let m = new TouchMouse();
	m.start(1, 0, 0, 0);
	m.start(2, 50, 0, 1);
	assert.deepEqual(m.start(3, 100, 0, 2), []);
	assert.deepEqual(m.end(3, 10), []);
});

test("mouse: cancel releases a held button", () => {
	let m = new TouchMouse();
	m.start(1, 50, 50, 0);
	m.end(1, 50);
	m.start(1, 52, 50, 150);
	m.move([{id: 1, x: 90, y: 50}], 170);
	assert.deepEqual(pairs(m.cancel(180)), [["left", false]]);
	assert.ok(m.isEmpty());
	assert.deepEqual(m.cancel(190), []);
});
