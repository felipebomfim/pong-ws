const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");

const roleBadge = document.getElementById("roleBadge");
const hint = document.getElementById("hint");
const hardResetBtn = document.getElementById("hardResetBtn");

const overlay = document.getElementById("overlay");
const panelTitle = document.getElementById("panelTitle");
const panelSubtitle = document.getElementById("panelSubtitle");
const leftPill = document.getElementById("leftPill");
const rightPill = document.getElementById("rightPill");
const winPill = document.getElementById("winPill");
const readyBtn = document.getElementById("readyBtn");
const unreadyBtn = document.getElementById("unreadyBtn");

// IMPORTANTE pro mobile: evita scroll/zoom interferindo no controle.
// (Também recomendo colocar no CSS: #game { touch-action: none; })
canvas.style.touchAction = "none";

function resize() {
	const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
	canvas.width = Math.floor(window.innerWidth * dpr);
	canvas.height = Math.floor(window.innerHeight * dpr);
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener("resize", resize, { passive: true });
resize();

// WS URL
const wsProto = location.protocol === "https:" ? "wss" : "ws";
const wsUrl = `${wsProto}://${location.host}/ws`;

let ws;

let role = "SPECTATOR";
let FIELD = { w: 800, h: 450 };
let PADDLE = { w: 14, h: 110, inset: 22 };
let BALL = { r: 9 };
let WIN_SCORE = 7;

let status = "LOBBY"; // LOBBY | PLAYING | FINISHED
let winner = null;

let lobby = {
	players: { left: false, right: false },
	ready: { left: false, right: false },
};

let lastState = null;

// ---------- UI ----------
function showOverlay(show) {
	overlay.classList.toggle("show", show);
	overlay.setAttribute("aria-hidden", show ? "false" : "true");
}

function pill(el, text, kind) {
	el.textContent = text;
	el.classList.remove("ok", "warn");
	if (kind) el.classList.add(kind);
}

function updateRoleUI() {
	const r =
		role === "LEFT"
			? "LEFT (Esquerda)"
			: role === "RIGHT"
			? "RIGHT (Direita)"
			: "SPECTATOR";

	roleBadge.textContent = `Você: ${r}`;
	hint.textContent =
		"↑/↓ no teclado • No celular: arraste a raquete na sua metade";

	const canReady = role === "LEFT" || role === "RIGHT";
	readyBtn.disabled = !canReady;
	unreadyBtn.disabled = !canReady;
}

function updateLobbyUI() {
	winPill.textContent = `${WIN_SCORE} pts`;

	const leftConnected = lobby.players.left;
	const rightConnected = lobby.players.right;
	const leftReady = lobby.ready.left;
	const rightReady = lobby.ready.right;

	if (!leftConnected) pill(leftPill, "Aguardando...", "warn");
	else if (leftReady) pill(leftPill, "Pronto ✅", "ok");
	else pill(leftPill, "Conectado", null);

	if (!rightConnected) pill(rightPill, "Aguardando...", "warn");
	else if (rightReady) pill(rightPill, "Pronto ✅", "ok");
	else pill(rightPill, "Conectado", null);

	const bothConnected = leftConnected && rightConnected;
	const bothReady = bothConnected && leftReady && rightReady;

	if (status === "FINISHED") {
		panelTitle.textContent = "Fim de jogo";
		panelSubtitle.textContent = winner
			? `${winner} venceu! Para jogar novamente, os dois cliquem “Estou pronto”.`
			: "Para jogar novamente, os dois cliquem “Estou pronto”.";
		showOverlay(true);
		return;
	}

	if (!bothConnected) {
		panelTitle.textContent = "Pong WS";
		panelSubtitle.textContent = "Aguardando o outro jogador entrar...";
		showOverlay(true);
		return;
	}

	if (!bothReady) {
		panelTitle.textContent = "Pong WS";
		panelSubtitle.textContent =
			"Os dois precisam clicar “Estou pronto” para começar.";
		showOverlay(true);
		return;
	}

	if (status === "PLAYING") showOverlay(false);
}

// ---------- NET ----------
function send(obj) {
	if (!ws || ws.readyState !== WebSocket.OPEN) return;
	ws.send(JSON.stringify(obj));
}

function connect() {
	ws = new WebSocket(wsUrl);

	ws.addEventListener("open", () => {
		roleBadge.textContent = "Conectado...";
	});

	ws.addEventListener("close", () => {
		roleBadge.textContent = "Desconectado (reconectando...)";
		showOverlay(true);
		setTimeout(connect, 600);
	});

	ws.addEventListener("message", (ev) => {
		let msg;
		try {
			msg = JSON.parse(ev.data);
		} catch {
			return;
		}

		if (msg.type === "hello") {
			role = msg.role;
			FIELD = msg.field;
			PADDLE = msg.paddle;
			BALL = msg.ball;
			WIN_SCORE = msg.winScore;
			status = msg.status;
			lobby = msg.lobby;

			updateRoleUI();
			updateLobbyUI();
			return;
		}

		if (msg.type === "role") {
			role = msg.role;
			updateRoleUI();
			return;
		}

		if (msg.type === "lobby") {
			lobby = { players: msg.players, ready: msg.ready };
			status = msg.status;
			WIN_SCORE = msg.winScore ?? WIN_SCORE;
			updateLobbyUI();
			return;
		}

		if (msg.type === "finish") {
			winner = msg.winner;
			status = "FINISHED";
			updateLobbyUI();
			return;
		}

		if (msg.type === "state") {
			status = msg.status;
			winner = msg.winner ?? winner;
			lastState = msg;

			if (status === "PLAYING") showOverlay(false);
			return;
		}
	});
}

connect();

// ---------- KEYBOARD (ARROWS ONLY) ----------
const keys = new Set();

window.addEventListener("keydown", (e) => {
	keys.add(e.key);
	updateDirFromKeyboard();
});

window.addEventListener("keyup", (e) => {
	keys.delete(e.key);
	updateDirFromKeyboard();
});

let lastDirSent = 999;
let lastDirSentAt = 0;

function updateDirFromKeyboard() {
	if (status !== "PLAYING") return;
	if (role !== "LEFT" && role !== "RIGHT") return;

	const up = keys.has("ArrowUp");
	const down = keys.has("ArrowDown");
	const dir = up && !down ? -1 : down && !up ? 1 : 0;

	const now = performance.now();
	// manda só se mudou ou de tempos em tempos (evita flood)
	if (dir === lastDirSent && now - lastDirSentAt < 120) return;
	lastDirSent = dir;
	lastDirSentAt = now;

	send({ type: "input", dir });
}

// ---------- TOUCH (DRAG TO POSITION) ----------
function worldFit() {
	const sw = window.innerWidth;
	const sh = window.innerHeight;
	const scale = Math.min(sw / FIELD.w, sh / FIELD.h);
	const ox = (sw - FIELD.w * scale) / 2;
	const oy = (sh - FIELD.h * scale) / 2;
	return { scale, ox, oy };
}

function myHalfContains(x) {
	if (role === "LEFT") return x <= window.innerWidth / 2;
	if (role === "RIGHT") return x >= window.innerWidth / 2;
	return false;
}

// Converte clientY -> y normalizado (0..1) dentro do campo (considerando paddle height)
function clientYToTarget01(clientY) {
	const { scale, oy } = worldFit();

	const fieldY = (clientY - oy) / scale; // coords do campo (0..FIELD.h)
	const minY = PADDLE.h / 2;
	const maxY = FIELD.h - PADDLE.h / 2;

	const clamped = Math.max(minY, Math.min(maxY, fieldY));
	return (clamped - minY) / (maxY - minY);
}

let pointerActive = false;
let lastTargetSentAt = 0;
let lastTargetY = null;

function sendTarget01(y01) {
	if (status !== "PLAYING") return;
	if (role !== "LEFT" && role !== "RIGHT") return;

	const now = performance.now();
	// ~60Hz máximo
	if (
		now - lastTargetSentAt < 16 &&
		lastTargetY !== null &&
		Math.abs(lastTargetY - y01) < 0.002
	)
		return;

	lastTargetSentAt = now;
	lastTargetY = y01;

	send({ type: "target", y: y01 });
}

window.addEventListener("pointerdown", (e) => {
	if (role !== "LEFT" && role !== "RIGHT") return;
	if (!myHalfContains(e.clientX)) return;

	pointerActive = true;
	canvas.setPointerCapture?.(e.pointerId);

	sendTarget01(clientYToTarget01(e.clientY));
});

window.addEventListener("pointermove", (e) => {
	if (!pointerActive) return;
	sendTarget01(clientYToTarget01(e.clientY));
});

window.addEventListener("pointerup", () => {
	pointerActive = false;
});

window.addEventListener("pointercancel", () => {
	pointerActive = false;
});

// ---------- LOBBY BUTTONS ----------
readyBtn.addEventListener("click", () => send({ type: "ready", value: true }));
unreadyBtn.addEventListener("click", () =>
	send({ type: "ready", value: false })
);
hardResetBtn.addEventListener("click", () => send({ type: "requestReset" }));

// ---------- RENDER ----------
function roundRect(ctx, x, y, w, h, r) {
	const rr = Math.min(r, w / 2, h / 2);
	ctx.beginPath();
	ctx.moveTo(x + rr, y);
	ctx.arcTo(x + w, y, x + w, y + h, rr);
	ctx.arcTo(x + w, y + h, x, y + h, rr);
	ctx.arcTo(x, y + h, x, y, rr);
	ctx.arcTo(x, y, x + w, y, rr);
	ctx.closePath();
}

function draw() {
	const sw = window.innerWidth;
	const sh = window.innerHeight;

	ctx.clearRect(0, 0, sw, sh);

	const { scale, ox, oy } = worldFit();

	ctx.save();
	ctx.translate(ox, oy);
	ctx.scale(scale, scale);

	// field
	roundRect(ctx, 0, 0, FIELD.w, FIELD.h, 18);
	ctx.fillStyle = "rgba(255,255,255,0.06)";
	ctx.fill();
	ctx.strokeStyle = "rgba(255,255,255,0.14)";
	ctx.lineWidth = 2;
	ctx.stroke();

	// center line
	ctx.strokeStyle = "rgba(255,255,255,0.18)";
	ctx.lineWidth = 3;
	ctx.setLineDash([10, 12]);
	ctx.beginPath();
	ctx.moveTo(FIELD.w / 2, 18);
	ctx.lineTo(FIELD.w / 2, FIELD.h - 18);
	ctx.stroke();
	ctx.setLineDash([]);

	if (lastState) {
		const leftX = PADDLE.inset;
		const rightX = FIELD.w - PADDLE.inset - PADDLE.w;

		ctx.fillStyle = "rgba(124,246,255,0.9)";
		roundRect(
			ctx,
			leftX,
			lastState.left.y - PADDLE.h / 2,
			PADDLE.w,
			PADDLE.h,
			10
		);
		ctx.fill();

		ctx.fillStyle = "rgba(167,139,250,0.9)";
		roundRect(
			ctx,
			rightX,
			lastState.right.y - PADDLE.h / 2,
			PADDLE.w,
			PADDLE.h,
			10
		);
		ctx.fill();

		// ball glow
		ctx.beginPath();
		ctx.arc(lastState.ball.x, lastState.ball.y, BALL.r + 5, 0, Math.PI * 2);
		ctx.fillStyle = "rgba(255,255,255,0.10)";
		ctx.fill();

		ctx.beginPath();
		ctx.arc(lastState.ball.x, lastState.ball.y, BALL.r, 0, Math.PI * 2);
		ctx.fillStyle = "rgba(255,255,255,0.95)";
		ctx.fill();

		// score
		ctx.font = "900 42px ui-sans-serif, system-ui";
		ctx.textAlign = "center";
		ctx.textBaseline = "top";
		ctx.fillStyle = "rgba(255,255,255,0.72)";
		ctx.fillText(String(lastState.left.score), FIELD.w * 0.35, 18);
		ctx.fillText(String(lastState.right.score), FIELD.w * 0.65, 18);

		ctx.font = "800 12px ui-sans-serif, system-ui";
		ctx.fillStyle = "rgba(255,255,255,0.55)";
		ctx.fillText(`Meta: ${WIN_SCORE}`, FIELD.w / 2, 74);
	} else {
		ctx.font = "800 16px ui-sans-serif, system-ui";
		ctx.fillStyle = "rgba(255,255,255,0.75)";
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		ctx.fillText("Aguardando servidor...", FIELD.w / 2, FIELD.h / 2);
	}

	ctx.restore();
	requestAnimationFrame(draw);
}

draw();
    