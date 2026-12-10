// PiKVM touch tests, to paste into the browser console on the PiKVM web page.
// Pasting only defines "tt". Nothing is sent until you call a command.
// The commands make REAL touches on the connected phone.
//
// Every command RETURNS a text, which the console prints even when console.log is hidden.
// Run the commands with await, for example:  await tt.center()
//
//   tt.help()                 the list of commands
//   tt.preview(true)          only print the messages, send nothing
//   await tt.connect()        connect (not needed in preview mode)
//   tt.setPhoneArea(0.3, 0.7) where the phone is inside the video, see below
//   tt.release()              lift all fingers and stop the running gesture
//
// WHERE IS THE PHONE: Android takes the whole video frame as its touch screen, black bars
// included. The commands here use coordinates relative to the PHONE: (0, 0) is its center,
// -32768 and 32767 are its edges. Tell tt where the phone is, as fractions of the frame
// width, for example a phone that fills 30% to 70% of the width: tt.setPhoneArea(0.3, 0.7)
// The height is always the whole frame. Without it the phone is the whole frame.

window.tt = (() => {
	const NEAR = 29000;  // About 6% from the edges, to stay away from edge gestures
	const STEP_MS = 20;

	let ws = null;
	let previewing = false;
	let running = false;
	let stopped = false;
	let area = {"left": 0, "right": 1};  // The phone inside the frame, as fractions of the width
	let previewed = [];

	const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

	// Phone coordinates (-32768..32767) to frame coordinates, the ones the server takes
	const toFrameX = (x) => {
		const center = (area.left + area.right) / 2;
		const half = (area.right - area.left) / 2;
		const frame = (center + (x / 32768) * half) * 65535 - 32768;
		return Math.round(Math.min(Math.max(frame, -32768), 32767));
	};

	const send = (contacts) => {
		const message = JSON.stringify({"event_type": "touch", "event": {"contacts": contacts}});
		if (previewing) {
			previewed.push(message);
		} else if (ws !== null && ws.readyState === WebSocket.OPEN) {
			ws.send(message);
		} else {
			throw new Error("Not connected. Run: await tt.connect()");
		}
	};

	const finger = (id, x, y) => ({"id": id, "tip": true, "x": toFrameX(x), "y": Math.round(y)});

	// Runs one gesture at a time, and always ends it with all the fingers lifted.
	// Returns a text with the result.
	const gesture = async (name, body, hint="Now check the phone.") => {
		if (running) {
			return "Another gesture is running. Wait, or call tt.release()";
		}
		running = true;
		stopped = false;
		previewed = [];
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
			if (previewing) {
				const count = previewed.length;
				const shown = (count > 4 ? [...previewed.slice(0, 2), `... (${count - 3} more)`, previewed[count - 1]] : previewed);
				return `${name}: PREVIEW, ${count} messages, nothing was sent:\n${shown.join("\n")}`;
			}
			return `${name}: sent. ${hint}`;
		} catch (error) {
			let text = `ERROR in ${name}: ${error.message}`;
			try {
				send([]);
			} catch (_) {
				text += ". Can't send the lift. Check the phone for a stuck finger!";
			}
			console.warn(text);
			return text;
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

	const longPress = (x=0, y=0, ms=1000) => gesture(`longPress(${x}, ${y}, ${ms})`, (frame) => frame([finger(0, x, y)], ms));

	// A finger held still, to check that Android does not let go of it
	const hold = (ms=5000) => gesture(`hold(${ms})`, (frame) => frame([finger(0, 0, 0)], ms),
		`While it ran, Pointer location should have kept showing X/Y for the whole ${ms / 1000} seconds. ` +
		"If it switched to dX/dY (a lifted finger) after a moment, write down after how long.");

	const swipe = (x1, y1, x2, y2, steps=20) => gesture(`swipe(${x1}, ${y1}, ${x2}, ${y2})`, (frame) => move(frame, [[x1, y1, x2, y2]], steps));

	// Two fingers on a horizontal line through the center, moving apart or together
	const pinch = (name, from, to) => gesture(name, async (frame) => {
		await move(frame, [[-from, 0, -to, 0], [from, 0, to, 0]], 25);
	});

	const HELP = [
		"await tt.connect()            connect; tt.preview(true) first to only print the messages",
		"tt.setPhoneArea(0.3, 0.7)     where the phone is in the frame (fractions of the width)",
		"await tt.center()             a tap in the middle",
		"await tt.topLeft() ... bottomRight()   taps near the corners of the PHONE",
		"await tt.hold()               a finger held still for 5 s (checks the keepalive)",
		"await tt.longPress(0, 0, 1000)",
		"await tt.swipeUp() / swipeDown() / swipeLeft() / swipeRight()",
		"await tt.zoomIn() / zoomOut()   two fingers",
		"tt.release()                  lift all fingers and stop",
		"tt.status()                   connection, preview and phone area",
	].join("\n");

	return {
		"help": () => HELP,

		"status": () => `connected: ${ws !== null && ws.readyState === WebSocket.OPEN}, preview: ${previewing}, ` +
			`phone area: ${area.left}..${area.right} of the width`,

		"preview": (on) => {
			previewing = !!on;
			return (previewing ? "Preview: nothing is sent" : "LIVE: commands touch the phone");
		},

		"setPhoneArea": (left=0, right=1) => {
			if (!(left >= 0 && right <= 1 && left < right)) {
				return "ERROR: need 0 <= left < right <= 1, for example tt.setPhoneArea(0.3, 0.7). Nothing changed.";
			}
			area = {left, right};
			return `Phone area: ${left}..${right} of the frame width. Coordinates (0, 0) are the center of the phone.`;
		},

		"connect": (url=null) => new Promise((resolve, reject) => {
			url = url || `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/ws?stream=0`;
			if (ws !== null) {
				ws.close();
			}
			ws = new WebSocket(url);
			ws.onopen = () => resolve(`${previewing ? "Connected (but preview is ON, nothing is sent)" : "Connected (LIVE)"}: ${url}`);
			ws.onerror = () => reject(new Error(`Can't connect to ${url}`));
			ws.onclose = () => console.log("Connection closed");
		}),

		"close": () => {
			if (ws !== null) {
				ws.close();
				ws = null;
			}
			return "Closed";
		},

		"release": () => {
			stopped = true;
			try {
				send([]);
			} catch (error) {
				return `Can't send the lift: ${error.message}`;
			}
			return "All fingers lifted";
		},

		"tap": tap,
		"longPress": longPress,
		"hold": hold,
		"swipe": swipe,

		// Position checks, one at a time. (0, 0) is the center of the phone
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

"tt is ready. Nothing was sent. Try: tt.help()";
