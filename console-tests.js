// PiKVM touch tests, to paste into the browser console on the PiKVM web page.
// Pasting only defines "tt". Nothing is sent until you call a command.
// The commands make REAL touches on the connected phone.
//
//   tt.preview(true)   print the messages instead of sending them
//   tt.connect()       connect (not needed in preview mode)
//   tt.release()       lift all fingers and stop the running gesture

window.tt = (() => {
	// Client coordinates: -32768..32767, (0, 0) is the center of the PHONE screen
	const NEAR = 29000;  // About 6% from the edges, to stay away from edge gestures
	const STEP_MS = 20;

	let ws = null;
	let previewing = false;
	let running = false;
	let stopped = false;

	const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

	const send = (contacts) => {
		const message = JSON.stringify({"event_type": "touch", "event": {"contacts": contacts}});
		if (previewing) {
			console.log(message);
		} else if (ws !== null && ws.readyState === WebSocket.OPEN) {
			ws.send(message);
		} else {
			throw new Error("Not connected. Run: await tt.connect()");
		}
	};

	const finger = (id, x, y) => ({"id": id, "tip": true, "x": Math.round(x), "y": Math.round(y)});

	// Runs one gesture at a time, and always ends it with all the fingers lifted
	const gesture = async (name, body) => {
		if (running) {
			console.warn("Another gesture is running. Wait, or call tt.release()");
			return;
		}
		running = true;
		stopped = false;
		const frame = async (contacts, ms) => {
			if (stopped) {
				throw new Error("stopped");
			}
			send(contacts);
			await sleep(ms);
		};
		try {
			await body(frame);
			send([]);
			console.log(`${name}: all messages sent. Now check the phone.`);
		} catch (error) {
			console.warn(`${name}: ${error.message}`);
			try {
				send([]);
			} catch (_) {
				console.warn("Can't send the lift. Check the phone for a stuck finger!");
			}
		} finally {
			running = false;
		}
	};

	// Moves one or more fingers along straight lines. Each path is [x1, y1, x2, y2]
	const move = async (frame, paths, steps) => {
		for (let step = 0; step <= steps; step++) {
			const part = step / steps;
			await frame(paths.map(([x1, y1, x2, y2], id) => (
				finger(id, x1 + (x2 - x1) * part, y1 + (y2 - y1) * part)
			)), STEP_MS);
		}
	};

	const tap = (x=0, y=0) => gesture(`tap(${x}, ${y})`, (frame) => frame([finger(0, x, y)], 100));

	const longPress = (x=0, y=0, ms=1000) => gesture("longPress", (frame) => frame([finger(0, x, y)], ms));

	const swipe = (x1, y1, x2, y2, steps=20) => gesture("swipe", (frame) => move(frame, [[x1, y1, x2, y2]], steps));

	// Two fingers on a horizontal line through the center, moving apart or together
	const pinch = (name, from, to) => gesture(name, async (frame) => {
		await move(frame, [[-from, 0, -to, 0], [from, 0, to, 0]], 25);
	});

	return {
		"preview": (on) => {
			previewing = !!on;
			console.log(previewing ? "Preview: nothing is sent" : "LIVE: commands touch the phone");
		},

		"connect": (url=null) => new Promise((resolve, reject) => {
			url = url || `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/ws?stream=0`;
			if (ws !== null) {
				ws.close();
			}
			ws = new WebSocket(url);
			ws.onopen = () => {
				console.log("Connected:", url);
				resolve();
			};
			ws.onerror = () => reject(new Error(`Can't connect to ${url}`));
			ws.onclose = () => console.log("Connection closed");
		}),

		"close": () => {
			if (ws !== null) {
				ws.close();
				ws = null;
			}
		},

		"release": () => {
			stopped = true;
			send([]);
		},

		"tap": tap,
		"longPress": longPress,
		"swipe": swipe,

		// Position checks, one at a time
		"center": () => tap(0, 0),
		"topLeft": () => tap(-NEAR, -NEAR),
		"topRight": () => tap(NEAR, -NEAR),
		"bottomLeft": () => tap(-NEAR, NEAR),
		"bottomRight": () => tap(NEAR, NEAR),

		"swipeUp": () => swipe(0, 15000, 0, -15000),
		"swipeDown": () => swipe(0, -15000, 0, 15000),
		"swipeLeft": () => swipe(15000, 0, -15000, 0),
		"swipeRight": () => swipe(-15000, 0, 15000, 0),

		"zoomIn": () => pinch("zoomIn", 3000, 15000),
		"zoomOut": () => pinch("zoomOut", 15000, 3000),
	};
})();

console.log("tt is ready. Nothing was sent. Try first: tt.preview(true); tt.center()");
