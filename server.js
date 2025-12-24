import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { WebSocketServer } from "ws";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = process.env.PORT ? Number(process.env.PORT) : 8080;

// ====== GAME CONFIG ======
const FIELD = { w: 800, h: 450 };
const PADDLE = { w: 14, h: 110, speed: 520, inset: 22 };
const BALL = { r: 9, speed: 430, speedMax: 860 };
const WIN_SCORE = 7; // máximo de pontos

// ====== HTTP STATIC ======
const publicDir = path.join(__dirname, "public");

function contentType(filePath) {
	const ext = path.extname(filePath).toLowerCase();
	if (ext === ".html") return "text/html; charset=utf-8";
	if (ext === ".css") return "text/css; charset=utf-8";
	if (ext === ".js") return "text/javascript; charset=utf-8";
	return "application/octet-stream";
}

const server = http.createServer((req, res) => {
	const url = new URL(req.url, `http://${req.headers.host}`);
	let pathname = url.pathname;

	if (pathname === "/ws") {
		res.writeHead(426, { "Content-Type": "text/plain; charset=utf-8" });
		res.end("WebSocket endpoint.");
		return;
	}
	if (pathname === "/") pathname = "/index.html";

	const filePath = path.join(publicDir, pathname);
	if (!filePath.startsWith(publicDir)) {
		res.writeHead(403);
		res.end("Forbidden");
		return;
	}

	fs.readFile(filePath, (err, data) => {
		if (err) {
			res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
			res.end("Not found");
			return;
		}
		res.writeHead(200, { "Content-Type": contentType(filePath) });
		res.end(data);
	});
});

// ====== WS SETUP ======
const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
	const url = new URL(req.url, `http://${req.headers.host}`);
	if (url.pathname !== "/ws") return socket.destroy();
	wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws));
});

// ====== UTIL ======
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

function safeSend(ws, obj) {
	try {
		if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
	} catch {}
}

function broadcast(obj) {
	const msg = JSON.stringify(obj);
	for (const ws of clients.keys()) {
		try {
			if (ws.readyState === ws.OPEN) ws.send(msg);
		} catch {}
	}
}

// ====== CLIENTS / LOBBY ======
/**
 * role: LEFT | RIGHT | SPECTATOR
 * ready: bool (players only)
 * inputDir: -1|0|1 (keyboard)
 * targetY: 0..1 (touch)
 * targetTs: timestamp (ms) last touch update
 */
const clients = new Map(); // ws -> clientInfo

function countRole(role) {
	let c = 0;
	for (const v of clients.values()) if (v.role === role) c++;
	return c;
}

function assignRole() {
	if (countRole("LEFT") === 0) return "LEFT";
	if (countRole("RIGHT") === 0) return "RIGHT";
	return "SPECTATOR";
}

function getClientByRole(role) {
	for (const info of clients.values()) {
		if (info.role === role) return info;
	}
	return null;
}

function lobbySnapshot() {
	const left = getClientByRole("LEFT");
	const right = getClientByRole("RIGHT");

	return {
		players: { left: !!left, right: !!right },
		ready: { left: left?.ready ?? false, right: right?.ready ?? false },
	};
}

function bothPlayersConnected() {
	return countRole("LEFT") > 0 && countRole("RIGHT") > 0;
}

function bothPlayersReady() {
	const snap = lobbySnapshot();
	return (
		snap.players.left &&
		snap.players.right &&
		snap.ready.left &&
		snap.ready.right
	);
}

function resetReadiness() {
	for (const c of clients.values()) {
		if (c.role === "LEFT" || c.role === "RIGHT") c.ready = false;
	}
}

function reassignIfNeeded() {
	const leftExists = countRole("LEFT") > 0;
	const rightExists = countRole("RIGHT") > 0;
	if (leftExists && rightExists) return;

	for (const [ws, info] of clients.entries()) {
		if (info.role === "SPECTATOR") {
			info.role = !leftExists ? "LEFT" : "RIGHT";
			info.ready = false;
			info.inputDir = 0;
			info.targetY = null;
			info.targetTs = 0;
			safeSend(ws, { type: "role", role: info.role });
			break;
		}
	}
}

// ====== GAME STATE ======
/**
 * status: LOBBY | PLAYING | FINISHED
 */
const game = {
	status: "LOBBY",
	tick: 0,
	winner: null,

	left: { y: FIELD.h / 2, vy: 0, score: 0 },
	right: { y: FIELD.h / 2, vy: 0, score: 0 },
	ball: { x: FIELD.w / 2, y: FIELD.h / 2, vx: 0, vy: 0 },
};

function resetBall(towardsRight = true) {
	game.ball.x = FIELD.w / 2;
	game.ball.y = FIELD.h / 2;

	const angle = Math.random() * 0.9 - 0.45;
	const dir = towardsRight ? 1 : -1;

	game.ball.vx = Math.cos(angle) * BALL.speed * dir;
	game.ball.vy = Math.sin(angle) * BALL.speed;
}

function resetMatch({ resetScore }) {
	game.left.y = FIELD.h / 2;
	game.right.y = FIELD.h / 2;
	game.left.vy = 0;
	game.right.vy = 0;

	if (resetScore) {
		game.left.score = 0;
		game.right.score = 0;
	}

	game.winner = null;
	game.status = "LOBBY";
	resetBall(Math.random() > 0.5);

	resetReadiness();
}

function startGameIfReady() {
	if (game.status === "PLAYING") return;
	if (!bothPlayersReady()) return;

	game.status = "PLAYING";
	game.winner = null;
	resetBall(Math.random() > 0.5);

	broadcast({
		type: "lobby",
		...lobbySnapshot(),
		status: game.status,
		winScore: WIN_SCORE,
	});
}

function finishGame(winner) {
	game.status = "FINISHED";
	game.winner = winner;

	broadcast({
		type: "finish",
		winner,
		leftScore: game.left.score,
		rightScore: game.right.score,
		winScore: WIN_SCORE,
	});

	// após terminar, exige ready dos dois pra recomeçar (zerando placar)
	resetReadiness();

	broadcast({
		type: "lobby",
		...lobbySnapshot(),
		status: game.status,
		winScore: WIN_SCORE,
	});
}

resetMatch({ resetScore: true });

// ====== INPUT -> VELOCITY (TOUCH TARGET + KEYBOARD FALLBACK) ======
const TOUCH_RECENT_MS = 250; // considera touch "ativo" por 250ms
const TOUCH_DEAD_PX = 6; // evita tremedeira
const TOUCH_KP = 9; // ganho do controlador (dif * kp = velocidade)

function desiredVyFor(role, currentY) {
	const c = getClientByRole(role);
	if (!c) return 0;

	const now = Date.now();
	const touchRecent = c.targetY != null && now - c.targetTs < TOUCH_RECENT_MS;

	if (touchRecent) {
		const minY = PADDLE.h / 2;
		const maxY = FIELD.h - PADDLE.h / 2;

		const targetPx = minY + c.targetY * (maxY - minY);
		const diff = targetPx - currentY;

		if (Math.abs(diff) < TOUCH_DEAD_PX) return 0;

		// controlador proporcional + clamp
		return clamp(diff * TOUCH_KP, -PADDLE.speed, PADDLE.speed);
	}

	// fallback teclado (dir)
	return c.inputDir * PADDLE.speed;
}

// ====== WS EVENTS ======
wss.on("connection", (ws) => {
	const role = assignRole();

	clients.set(ws, {
		role,
		ready: false,
		inputDir: 0,
		targetY: null,
		targetTs: 0,
	});

	safeSend(ws, {
		type: "hello",
		role,
		field: FIELD,
		paddle: PADDLE,
		ball: BALL,
		winScore: WIN_SCORE,
		status: game.status,
		lobby: lobbySnapshot(),
	});

	broadcast({
		type: "lobby",
		...lobbySnapshot(),
		status: game.status,
		winScore: WIN_SCORE,
	});

	ws.on("message", (data) => {
		let msg;
		try {
			msg = JSON.parse(String(data));
		} catch {
			return;
		}

		const client = clients.get(ws);
		if (!client) return;

		// ---- ready / lobby ----
		if (msg.type === "ready") {
			if (client.role !== "LEFT" && client.role !== "RIGHT") return;

			client.ready = !!msg.value;

			broadcast({
				type: "lobby",
				...lobbySnapshot(),
				status: game.status,
				winScore: WIN_SCORE,
			});

			// se terminou, "ready" significa "jogar de novo" (zera score quando ambos prontos)
			if (game.status === "FINISHED") {
				if (bothPlayersReady()) {
					game.left.score = 0;
					game.right.score = 0;
					game.status = "LOBBY";
					startGameIfReady();
				}
				return;
			}

			startGameIfReady();
			return;
		}

		// ---- hard reset ----
		if (msg.type === "requestReset") {
			if (client.role !== "LEFT" && client.role !== "RIGHT") return;

			resetMatch({ resetScore: true });

			broadcast({
				type: "lobby",
				...lobbySnapshot(),
				status: game.status,
				winScore: WIN_SCORE,
			});
			return;
		}

		// ---- inputs (only when playing) ----
		if (game.status !== "PLAYING") return;
		if (client.role !== "LEFT" && client.role !== "RIGHT") return;

		if (msg.type === "input") {
			const dir = clamp(Number(msg.dir ?? 0), -1, 1);
			client.inputDir = dir;
			return;
		}

		if (msg.type === "target") {
			const y = clamp(Number(msg.y), 0, 1);
			client.targetY = y;
			client.targetTs = Date.now();
			return;
		}
	});

	ws.on("close", () => {
		clients.delete(ws);
		reassignIfNeeded();

		// se saiu alguém, volta pro lobby e reseta readiness (evita começar sozinho)
		if (!bothPlayersConnected()) {
			game.status = "LOBBY";
			game.winner = null;
			resetReadiness();
		}

		broadcast({
			type: "lobby",
			...lobbySnapshot(),
			status: game.status,
			winScore: WIN_SCORE,
		});
	});
});

// ====== GAME LOOP ======
const FIXED_DT = 1 / 120;
const NET_HZ = 30;

let accumulator = 0;
let lastTime = Date.now();
let lastNet = 0;

function step(dt) {
	game.tick++;

	// paddles follow desired velocities
	game.left.vy = desiredVyFor("LEFT", game.left.y);
	game.right.vy = desiredVyFor("RIGHT", game.right.y);

	const minY = PADDLE.h / 2;
	const maxY = FIELD.h - PADDLE.h / 2;

	game.left.y = clamp(game.left.y + game.left.vy * dt, minY, maxY);
	game.right.y = clamp(game.right.y + game.right.vy * dt, minY, maxY);

	if (game.status !== "PLAYING") return;

	// move ball
	game.ball.x += game.ball.vx * dt;
	game.ball.y += game.ball.vy * dt;

	// wall bounce
	if (game.ball.y - BALL.r <= 0) {
		game.ball.y = BALL.r;
		game.ball.vy *= -1;
	} else if (game.ball.y + BALL.r >= FIELD.h) {
		game.ball.y = FIELD.h - BALL.r;
		game.ball.vy *= -1;
	}

	// paddles collision
	const leftX = PADDLE.inset + PADDLE.w / 2;
	const rightX = FIELD.w - PADDLE.inset - PADDLE.w / 2;

	// left paddle
	if (game.ball.vx < 0) {
		const halfH = PADDLE.h / 2;
		const halfW = PADDLE.w / 2;

		const withinY =
			game.ball.y >= game.left.y - halfH &&
			game.ball.y <= game.left.y + halfH;
		const hitX =
			game.ball.x - BALL.r <= leftX + halfW && game.ball.x > leftX;

		if (withinY && hitX) {
			game.ball.x = leftX + halfW + BALL.r;

			const offset = (game.ball.y - game.left.y) / halfH; // -1..1
			const angle = offset * 0.85;
			const speed = clamp(
				Math.hypot(game.ball.vx, game.ball.vy) * 1.04,
				BALL.speed,
				BALL.speedMax
			);

			game.ball.vx = Math.cos(angle) * speed;
			game.ball.vy = Math.sin(angle) * speed;
		}
	}

	// right paddle
	if (game.ball.vx > 0) {
		const halfH = PADDLE.h / 2;
		const halfW = PADDLE.w / 2;

		const withinY =
			game.ball.y >= game.right.y - halfH &&
			game.ball.y <= game.right.y + halfH;
		const hitX =
			game.ball.x + BALL.r >= rightX - halfW && game.ball.x < rightX;

		if (withinY && hitX) {
			game.ball.x = rightX - halfW - BALL.r;

			const offset = (game.ball.y - game.right.y) / halfH;
			const angle = Math.PI - offset * 0.85;
			const speed = clamp(
				Math.hypot(game.ball.vx, game.ball.vy) * 1.04,
				BALL.speed,
				BALL.speedMax
			);

			game.ball.vx = Math.cos(angle) * speed;
			game.ball.vy = Math.sin(angle) * speed;
		}
	}

	// scoring
	if (game.ball.x + BALL.r < 0) {
		game.right.score++;
		if (game.right.score >= WIN_SCORE) return finishGame("RIGHT");
		resetBall(false);
	} else if (game.ball.x - BALL.r > FIELD.w) {
		game.left.score++;
		if (game.left.score >= WIN_SCORE) return finishGame("LEFT");
		resetBall(true);
	}
}

function gameLoop() {
	const now = Date.now();
	const dt = (now - lastTime) / 1000;
	lastTime = now;

	accumulator += dt;
	accumulator = Math.min(accumulator, 0.25);

	while (accumulator >= FIXED_DT) {
		step(FIXED_DT);
		accumulator -= FIXED_DT;
	}

	const t = now / 1000;
	if (t - lastNet >= 1 / NET_HZ) {
		lastNet = t;

		broadcast({
			type: "state",
			status: game.status,
			winner: game.winner,
			left: { y: game.left.y, score: game.left.score },
			right: { y: game.right.y, score: game.right.score },
			ball: { x: game.ball.x, y: game.ball.y },
		});
	}

	setTimeout(gameLoop, 1000 / 240);
}

gameLoop();

server.listen(PORT, "0.0.0.0", () => {
	console.log(`Server: http://localhost:${PORT}`);
	console.log(`LAN: use seu IP, ex: http://192.168.x.y:${PORT}`);
});
