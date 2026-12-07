<script lang="ts">
	/**
	 * "Live line" — an interactive, simulated top-down camera view of a
	 * conveyor, showing what Codustry's vision AI does on a production line.
	 *
	 * Pure canvas + rAF, no dependencies. Four modes (inspect / count / read /
	 * safety), a decision-threshold slider, and click-to-inspect on any unit.
	 * Pauses offscreen; with reduced motion or `?noanim` it renders a single
	 * static frame that still responds to mode / threshold changes.
	 */
	import { onMount } from 'svelte';
	import { BRAND } from '$lib/marketing/content';
	import type { AiSection } from '$lib/marketing/content';

	type Demo = AiSection['demo'];
	type ModeKey = Demo['modes'][number]['key'];

	let { demo }: { demo: Demo } = $props();

	let mode = $state<ModeKey>('inspect');
	let threshold = $state(0.5);
	let stats = $state({ units: 0, flagged: 0, rate: 0, alerts: 0 });
	let selected = $state<{
		id: number;
		code: string;
		score: number;
		defect: boolean;
	} | null>(null);

	const activeMode = $derived(demo.modes.find((md) => md.key === mode) ?? demo.modes[0]);

	let canvas: HTMLCanvasElement | undefined = $state();
	// Static renders (reduced motion) need a redraw hook when inputs change.
	let redraw: (() => void) | undefined;
	$effect(() => {
		void mode;
		void threshold;
		redraw?.();
	});

	const INK = '#181C38';
	const FLOOR = '#FAFAF8';
	const MONO = 'ui-monospace, SFMono-Regular, Menlo, "IBM Plex Sans Thai", monospace';

	onMount(() => {
		if (!canvas) return;
		const cv = canvas;
		const ctx = cv.getContext('2d');
		if (!ctx) return;

		const isStatic =
			window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
			new URLSearchParams(window.location.search).has('noanim');

		// ── Scene state ──────────────────────────────────────────
		type Unit = {
			id: number;
			x: number;
			y: number;
			vy: number;
			rot: number;
			score: number;
			defectSpot: { dx: number; dy: number; r: number } | null;
			code: string;
			scanned: boolean;
			scanT: number;
			diverted: boolean;
			counted: boolean;
		};
		let w = 0,
			h = 0,
			size = 40,
			beltY = 0,
			beltH = 0;
		let units: Unit[] = [];
		let nextId = 1;
		let spawnAcc = 0;
		let beltOffset = 0;
		let speed = 0; // px/s, eased toward target
		let t = 0;
		const counters = { units: 0, flagged: 0, alerts: 0 };
		const scanTimes: number[] = [];
		const readLog: { code: string; t: number }[] = [];
		const worker = { x: 0, y: 0, phase: 0, timer: 0, inZone: false, visible: false };
		let pausedFor = 0;

		// Deterministic-ish pseudo random so the static frame is stable.
		let seed = 7;
		const rnd = () => {
			seed = (seed * 16807) % 2147483647;
			return (seed - 1) / 2147483646;
		};
		const LETTERS = 'ABCDEFGHJKLMNPRSTUVWXYZ';
		const makeUnit = (x: number): Unit => {
			const bad = rnd() < 0.2;
			const score = bad ? 0.55 + rnd() * 0.43 : 0.02 + rnd() * 0.42;
			return {
				id: nextId++,
				x,
				y: beltY + (rnd() - 0.5) * beltH * 0.18,
				vy: 0,
				rot: (rnd() - 0.5) * 0.18,
				score,
				defectSpot:
					score > 0.35
						? { dx: (rnd() - 0.5) * 0.5, dy: (rnd() - 0.5) * 0.5, r: 0.1 + score * 0.12 }
						: null,
				code: `LT-${24 + Math.floor(rnd() * 3)}${LETTERS[Math.floor(rnd() * LETTERS.length)]}${Math.floor(
					rnd() * 10,
				)}${LETTERS[Math.floor(rnd() * LETTERS.length)]}`,
				scanned: false,
				scanT: 0,
				diverted: false,
				counted: false,
			};
		};

		// Geometry (recomputed on resize)
		const roi = { x: 0, y: 0, w: 0, h: 0 };
		const zone = { x: 0, y: 0, w: 0, h: 0 };
		let divertX = 0;
		let baseSpeed = 0;

		function layout() {
			const dpr = Math.min(window.devicePixelRatio || 1, 2);
			w = cv.clientWidth;
			h = cv.clientHeight;
			cv.width = Math.round(w * dpr);
			cv.height = Math.round(h * dpr);
			ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
			size = Math.max(26, Math.min(64, h * 0.13));
			beltH = size * 1.9;
			beltY = h * 0.6;
			roi.w = size * 2.1;
			roi.h = beltH + size * 0.6;
			roi.x = w * 0.42 - roi.w / 2;
			roi.y = beltY - roi.h / 2;
			zone.x = w * 0.58;
			zone.w = w * 0.3;
			zone.y = beltY - beltH / 2 - h * 0.34;
			zone.h = h * 0.3;
			divertX = w * 0.7;
			baseSpeed = Math.max(60, w * 0.11);
			if (speed === 0) speed = baseSpeed;
			// Re-seed units along the belt so the line is never empty.
			seed = 7;
			nextId = 1;
			units = [];
			const gap = size * 2.3;
			for (let x = w - gap * 0.4; x > -size; x -= gap) units.unshift(makeUnit(x));
			// Units already past the camera arrive pre-scanned.
			for (const u of units) {
				if (u.x > roi.x + roi.w / 2) {
					u.scanned = true;
					u.scanT = 1;
					u.counted = true;
				}
			}
			// …and defects already past the divert gate are gone down the chute.
			units = units.filter((u) => !(u.x >= divertX && u.score >= threshold));
			counters.units = units.filter((u) => u.scanned).length;
			worker.y = zone.y + zone.h * 0.55;
			worker.x = w + size;
		}

		// ── Simulation ───────────────────────────────────────────
		function step(dt: number) {
			t += dt;
			const workerActive = mode === 'safety';
			// Worker cycle: walk in → linger → walk out → wait.
			if (workerActive) {
				worker.timer += dt;
				const inX = zone.x + zone.w * 0.45;
				const outX = w + size * 1.5;
				const cycle = 10;
				const c = worker.timer % cycle;
				let target: number;
				if (c < 3.2) target = outX + (inX - outX) * (c / 3.2);
				else if (c < 5.6) target = inX + Math.sin((c - 3.2) * 2) * size * 0.15;
				else if (c < 8.2) target = inX + (outX - inX) * ((c - 5.6) / 2.6);
				else target = outX;
				worker.x = target;
				worker.visible = worker.x < w + size;
				const inside =
					worker.x > zone.x &&
					worker.x < zone.x + zone.w &&
					worker.y > zone.y &&
					worker.y < zone.y + zone.h;
				if (inside && !worker.inZone) counters.alerts++;
				worker.inZone = inside;
			} else {
				worker.visible = false;
				worker.inZone = false;
				worker.timer = 0;
			}
			if (worker.inZone) pausedFor = 0.8;
			else pausedFor = Math.max(0, pausedFor - dt);

			const target = pausedFor > 0 ? 0 : baseSpeed;
			speed += (target - speed) * Math.min(1, dt * (target === 0 ? 6 : 1.6));
			const dx = speed * dt;
			beltOffset = (beltOffset + dx) % (size * 0.7);

			// Spawn
			spawnAcc += dx;
			const gap = size * 2.3;
			if (spawnAcc >= gap) {
				spawnAcc -= gap;
				units.push(makeUnit(-size));
			}

			const scanLine = roi.x + roi.w / 2;
			for (const u of units) {
				if (u.diverted) {
					u.x += dx * 0.55;
					u.vy += 900 * dt;
					u.y += u.vy * dt;
					u.rot += dt * 1.4;
				} else {
					u.x += dx;
				}
				if (!u.scanned && u.x >= scanLine) {
					u.scanned = true;
					u.scanT = 0;
					counters.units++;
					scanTimes.push(t);
					if (scanTimes.length > 24) scanTimes.shift();
					readLog.unshift({ code: u.code, t });
					if (readLog.length > 5) readLog.pop();
				}
				if (u.scanned) u.scanT = Math.min(1, u.scanT + dt * 4);
				if (mode === 'inspect' && u.scanned && !u.counted && u.x >= divertX) {
					u.counted = true;
					if (u.score >= threshold) {
						u.diverted = true;
						counters.flagged++;
					}
				} else if (u.scanned && !u.counted && u.x >= divertX) {
					u.counted = true;
				}
			}
			units = units.filter((u) => u.x < w + size * 2 && u.y < h + size * 2);
		}

		// ── Drawing helpers ──────────────────────────────────────
		function brackets(x: number, y: number, bw: number, bh: number, color: string, len = 8) {
			ctx!.strokeStyle = color;
			ctx!.lineWidth = 1.5;
			ctx!.beginPath();
			const l = Math.min(len, bw / 3, bh / 3);
			// TL
			ctx!.moveTo(x, y + l);
			ctx!.lineTo(x, y);
			ctx!.lineTo(x + l, y);
			// TR
			ctx!.moveTo(x + bw - l, y);
			ctx!.lineTo(x + bw, y);
			ctx!.lineTo(x + bw, y + l);
			// BR
			ctx!.moveTo(x + bw, y + bh - l);
			ctx!.lineTo(x + bw, y + bh);
			ctx!.lineTo(x + bw - l, y + bh);
			// BL
			ctx!.moveTo(x + l, y + bh);
			ctx!.lineTo(x, y + bh);
			ctx!.lineTo(x, y + bh - l);
			ctx!.stroke();
		}
		function tag(x: number, y: number, text: string, bg: string, fg = INK) {
			ctx!.font = `600 10.5px ${MONO}`;
			const tw = ctx!.measureText(text).width + 10;
			ctx!.fillStyle = bg;
			ctx!.fillRect(x, y - 16, tw, 15);
			ctx!.fillStyle = fg;
			ctx!.textBaseline = 'middle';
			ctx!.fillText(text, x + 5, y - 8.5);
		}

		function drawUnit(u: Unit) {
			ctx!.save();
			ctx!.translate(u.x, u.y);
			ctx!.rotate(u.rot);
			// Carton, top-down
			ctx!.fillStyle = '#C9B48A';
			ctx!.beginPath();
			ctx!.roundRect(-size / 2, -size / 2, size, size, 3);
			ctx!.fill();
			ctx!.strokeStyle = 'rgba(11,14,34,0.35)';
			ctx!.lineWidth = 1;
			ctx!.beginPath();
			ctx!.moveTo(-size / 2, 0);
			ctx!.lineTo(size / 2, 0);
			ctx!.stroke();
			// Tape strip
			ctx!.fillStyle = 'rgba(255,255,255,0.18)';
			ctx!.fillRect(-size * 0.1, -size / 2, size * 0.2, size);
			// Printed label (what OCR reads)
			ctx!.fillStyle = '#F4F1EA';
			ctx!.fillRect(size * 0.08, size * 0.12, size * 0.34, size * 0.24);
			ctx!.fillStyle = 'rgba(11,14,34,0.55)';
			for (let i = 0; i < 3; i++) {
				ctx!.fillRect(size * 0.11, size * (0.16 + i * 0.065), size * (0.28 - i * 0.06), 1.4);
			}
			// Defect: a dent / tear
			if (u.defectSpot) {
				const { dx, dy, r } = u.defectSpot;
				ctx!.fillStyle = `rgba(70,40,30,${0.25 + u.score * 0.55})`;
				ctx!.beginPath();
				ctx!.ellipse(dx * size, dy * size, r * size, r * size * 0.6, 0.6, 0, Math.PI * 2);
				ctx!.fill();
				ctx!.strokeStyle = `rgba(40,20,15,${u.score * 0.8})`;
				ctx!.lineWidth = 1.2;
				ctx!.beginPath();
				ctx!.moveTo(dx * size - r * size, dy * size);
				ctx!.lineTo(dx * size + r * size * 1.2, dy * size + r * size * 0.4);
				ctx!.stroke();
			}
			ctx!.restore();
		}

		function drawOverlay(u: Unit) {
			if (!u.scanned) return;
			const a = u.scanT;
			const pad = 5;
			const bx = u.x - size / 2 - pad,
				by = u.y - size / 2 - pad,
				bs = size + pad * 2;
			ctx!.globalAlpha = a;
			if (mode === 'inspect') {
				const bad = u.score >= threshold;
				const col = bad ? BRAND.pink : BRAND.mint;
				brackets(bx, by, bs, bs, col);
				if (bad) {
					ctx!.fillStyle = 'rgba(250,128,152,0.12)';
					ctx!.fillRect(bx, by, bs, bs);
				}
				tag(bx, by, `${bad ? demo.canvas.defect : demo.canvas.ok} ${u.score.toFixed(2)}`, col);
			} else if (mode === 'count') {
				brackets(bx, by, bs, bs, BRAND.cyan);
				tag(bx, by, `#${String(u.id).padStart(4, '0')}`, BRAND.cyan);
			} else if (mode === 'read') {
				// Box around the label only
				ctx!.save();
				ctx!.translate(u.x, u.y);
				ctx!.rotate(u.rot);
				brackets(size * 0.04, size * 0.08, size * 0.42, size * 0.32, BRAND.indigo, 5);
				ctx!.restore();
				tag(bx, by, `${demo.canvas.read} ${u.code}`, BRAND.indigo, '#fff');
			} else {
				brackets(bx, by, bs, bs, 'rgba(24,28,56,0.3)');
			}
			ctx!.globalAlpha = 1;
			if (selected && selected.id === u.id) {
				ctx!.strokeStyle = INK;
				ctx!.lineWidth = 1;
				ctx!.setLineDash([3, 3]);
				ctx!.strokeRect(bx - 4, by - 4, bs + 8, bs + 8);
				ctx!.setLineDash([]);
			}
		}

		function drawWorker() {
			if (!worker.visible) return;
			const r = size * 0.32;
			ctx!.save();
			ctx!.translate(worker.x, worker.y);
			// shadow
			ctx!.fillStyle = 'rgba(24,28,56,0.12)';
			ctx!.beginPath();
			ctx!.ellipse(3, 4, r * 1.5, r * 1.05, 0, 0, Math.PI * 2);
			ctx!.fill();
			// shoulders (hi-vis vest)
			ctx!.fillStyle = '#E8F25A';
			ctx!.beginPath();
			ctx!.ellipse(0, 0, r * 1.45, r * 0.95, 0, 0, Math.PI * 2);
			ctx!.fill();
			// helmet
			ctx!.fillStyle = BRAND.amber;
			ctx!.beginPath();
			ctx!.arc(0, 0, r * 0.72, 0, Math.PI * 2);
			ctx!.fill();
			ctx!.restore();
			const pad = 8;
			const bx = worker.x - r * 1.45 - pad,
				by = worker.y - r * 1.45 - pad,
				bw = r * 2.9 + pad * 2,
				bh = r * 2.9 + pad * 2;
			const col = worker.inZone ? BRAND.pink : BRAND.amber;
			brackets(bx, by, bw, bh, col);
			tag(bx, by, `${demo.canvas.person} 0.96`, col);
		}

		function draw() {
			const c = ctx!;
			c.clearRect(0, 0, w, h);
			// Floor
			c.fillStyle = FLOOR;
			c.fillRect(0, 0, w, h);
			c.strokeStyle = 'rgba(24,28,56,0.05)';
			c.lineWidth = 1;
			const g = 32;
			c.beginPath();
			for (let x = 0; x < w; x += g) {
				c.moveTo(x + 0.5, 0);
				c.lineTo(x + 0.5, h);
			}
			for (let y = 0; y < h; y += g) {
				c.moveTo(0, y + 0.5);
				c.lineTo(w, y + 0.5);
			}
			c.stroke();

			// Safety zone (always faintly marked; live in safety mode)
			const safety = mode === 'safety';
			const zoneCol = worker.inZone ? BRAND.pink : BRAND.amber;
			c.save();
			c.globalAlpha = safety ? 1 : 0.25;
			c.fillStyle = worker.inZone ? 'rgba(250,128,152,0.14)' : 'rgba(255,193,93,0.06)';
			c.fillRect(zone.x, zone.y, zone.w, zone.h);
			// hazard hatch on the edge
			c.strokeStyle = zoneCol;
			c.setLineDash([6, 5]);
			c.lineWidth = 1.5;
			c.strokeRect(zone.x, zone.y, zone.w, zone.h);
			c.setLineDash([]);
			c.restore();
			c.save();
			c.globalAlpha = safety ? 1 : 0.45;
			tag(zone.x, zone.y + 16, `▲ ${demo.canvas.zone}`, zoneCol);
			c.restore();

			// Belt
			const top = beltY - beltH / 2;
			c.fillStyle = '#ECECF1';
			c.fillRect(0, top, w, beltH);
			c.strokeStyle = 'rgba(24,28,56,0.07)';
			c.lineWidth = 2;
			const step = size * 0.7;
			c.beginPath();
			for (let x = -step + beltOffset; x < w + step; x += step) {
				c.moveTo(x, top + 3);
				c.lineTo(x, top + beltH - 3);
			}
			c.stroke();
			c.fillStyle = 'rgba(24,28,56,0.18)';
			c.fillRect(0, top - 3, w, 3);
			c.fillRect(0, top + beltH, w, 3);

			// Divert chute (inspect)
			if (mode === 'inspect') {
				c.fillStyle = 'rgba(250,128,152,0.08)';
				c.beginPath();
				c.moveTo(divertX - size * 0.2, top + beltH + 3);
				c.lineTo(divertX + size * 2.2, top + beltH + 3);
				c.lineTo(divertX + size * 2.8, h);
				c.lineTo(divertX + size * 0.4, h);
				c.closePath();
				c.fill();
				c.strokeStyle = 'rgba(250,128,152,0.35)';
				c.setLineDash([4, 4]);
				c.beginPath();
				c.moveTo(divertX, top - 6);
				c.lineTo(divertX, top + beltH + 6);
				c.stroke();
				c.setLineDash([]);
			}

			for (const u of units) drawUnit(u);

			// Camera ROI + scan sweep
			c.strokeStyle = 'rgba(37,203,255,0.55)';
			c.setLineDash([2, 4]);
			c.lineWidth = 1;
			c.strokeRect(roi.x, roi.y, roi.w, roi.h);
			c.setLineDash([]);
			brackets(roi.x, roi.y, roi.w, roi.h, BRAND.cyan, 12);
			const sweep = roi.y + ((Math.sin(t * 2.4) + 1) / 2) * roi.h;
			const grad = c.createLinearGradient(0, sweep - 18, 0, sweep);
			grad.addColorStop(0, 'rgba(37,203,255,0)');
			grad.addColorStop(1, 'rgba(37,203,255,0.28)');
			c.fillStyle = grad;
			c.fillRect(roi.x, sweep - 18, roi.w, 18);
			c.fillStyle = BRAND.cyan;
			c.fillRect(roi.x, sweep, roi.w, 1);
			c.font = `600 10px ${MONO}`;
			c.textBaseline = 'bottom';
			c.fillStyle = 'rgba(24,28,56,0.7)';
			c.fillText('CAM-02 · ROI', roi.x, roi.y - 6);

			for (const u of units) drawOverlay(u);
			if (mode === 'safety') drawWorker();

			// HUD
			c.font = `500 10.5px ${MONO}`;
			c.textBaseline = 'top';
			c.fillStyle = 'rgba(255,255,255,0.55)';
			const blink = Math.floor(t * 2) % 2 === 0 || isStatic;
			c.fillStyle = blink ? BRAND.pink : 'rgba(250,128,152,0.3)';
			c.beginPath();
			c.arc(16, 18, 3.5, 0, Math.PI * 2);
			c.fill();
			c.fillStyle = 'rgba(24,28,56,0.6)';
			c.fillText('REC  LINE-A  CAM-02', 26, 12);
			c.textBaseline = 'bottom';
			c.fillStyle = 'rgba(24,28,56,0.4)';
			c.fillText('EDGE · 30 FPS · 14 ms', 12, h - 10);

			if (mode === 'read' && readLog.length) {
				c.textBaseline = 'top';
				const lx = w - 150;
				c.fillStyle = 'rgba(255,255,255,0.9)';
				c.fillRect(lx - 10, 8, 148, 16 + readLog.length * 16);
				readLog.forEach((r, i) => {
					c.fillStyle = `rgba(24,28,56,${0.9 - i * 0.15})`;
					c.fillText(`✓ ${r.code}`, lx, 14 + i * 16);
				});
			}

			if (pausedFor > 0 && mode === 'safety') {
				const text = `■ ${demo.canvas.paused}`;
				c.font = `700 12px ${MONO}`;
				const tw = c.measureText(text).width + 24;
				c.fillStyle = BRAND.pink;
				c.fillRect(w / 2 - tw / 2, 10, tw, 24);
				c.fillStyle = INK;
				c.textBaseline = 'middle';
				c.fillText(text, w / 2 - tw / 2 + 12, 22.5);
			}
		}

		// ── Loop / lifecycle ─────────────────────────────────────
		let raf = 0;
		let running = false;
		let last = 0;
		let statAcc = 0;
		function syncStats() {
			let rate = 0;
			if (scanTimes.length > 2) {
				const span = scanTimes[scanTimes.length - 1] - scanTimes[0];
				if (span > 0) rate = Math.round(((scanTimes.length - 1) / span) * 60);
			}
			stats = { units: counters.units, flagged: counters.flagged, rate, alerts: counters.alerts };
		}
		function frame(now: number) {
			if (!running) return;
			const dt = Math.min(0.05, (now - last) / 1000 || 0);
			last = now;
			step(dt);
			draw();
			statAcc += dt;
			if (statAcc > 0.2) {
				statAcc = 0;
				syncStats();
			}
			raf = requestAnimationFrame(frame);
		}
		function start() {
			if (running || isStatic) return;
			running = true;
			last = performance.now();
			raf = requestAnimationFrame(frame);
		}
		function stop() {
			running = false;
			cancelAnimationFrame(raf);
		}

		layout();
		if (isStatic) {
			// One representative frame: a worker mid-zone for safety, otherwise the line.
			worker.x = zone.x + zone.w * 0.45;
			redraw = () => {
				worker.visible = mode === 'safety';
				worker.inZone = mode === 'safety';
				pausedFor = mode === 'safety' ? 1 : 0;
				draw();
			};
			redraw();
			syncStats();
		}

		function onClick(e: MouseEvent) {
			const rect = cv.getBoundingClientRect();
			const px = e.clientX - rect.left;
			const py = e.clientY - rect.top;
			let best: Unit | null = null;
			let bestD = size;
			for (const u of units) {
				const d = Math.hypot(u.x - px, u.y - py);
				if (d < bestD) {
					bestD = d;
					best = u;
				}
			}
			if (best) {
				selected = {
					id: best.id,
					code: best.code,
					score: best.score,
					defect: best.score >= threshold,
				};
				if (isStatic) draw();
			}
		}
		cv.addEventListener('click', onClick);

		const ro = new ResizeObserver(() => {
			layout();
			if (isStatic) redraw?.();
		});
		ro.observe(cv);
		const io = new IntersectionObserver(([entry]) => {
			if (entry?.isIntersecting) start();
			else stop();
		});
		io.observe(cv);

		return () => {
			stop();
			ro.disconnect();
			io.disconnect();
			cv.removeEventListener('click', onClick);
			redraw = undefined;
		};
	});

	// Keep the open detail card's verdict honest as the threshold moves.
	const selectedVerdict = $derived(selected ? selected.score >= threshold : false);
</script>

<div class="ai-demo overflow-hidden rounded-2xl border border-[#181C38]/10 bg-white">
	<!-- Toolbar -->
	<div
		class="flex flex-col gap-4 border-b border-[#181C38]/10 px-4 py-3 md:flex-row md:items-center md:justify-between md:px-5"
	>
		<div class="flex items-center gap-3">
			<span class="relative flex h-2 w-2" aria-hidden="true">
				<span class="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#5AEDC5] opacity-60"
				></span>
				<span class="relative inline-flex h-2 w-2 rounded-full bg-[#5AEDC5]"></span>
			</span>
			<p class="text-xs font-medium tracking-[0.2em] text-[#181C38]/55 uppercase">{demo.label}</p>
		</div>
		<div class="flex flex-wrap gap-1.5" role="group" aria-label={demo.label}>
			{#each demo.modes as md (md.key)}
				<button
					type="button"
					aria-pressed={mode === md.key}
					onclick={() => (mode = md.key)}
					class={`rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors ${
						mode === md.key
							? 'border border-[#181C38] bg-[#181C38] text-white'
							: 'border border-[#181C38]/15 text-[#181C38]/70 hover:border-[#181C38]/40 hover:text-[#181C38]'
					}`}
				>
					{md.label}
				</button>
			{/each}
		</div>
	</div>

	<!-- Stage -->
	<div class="relative">
		<canvas
			bind:this={canvas}
			class="block aspect-[4/3] w-full cursor-crosshair md:aspect-[5/2]"
			aria-hidden="true"
		></canvas>

		{#if selected}
			<div
				class="absolute right-3 bottom-3 w-56 rounded-xl border border-[#181C38]/10 bg-white/95 p-4 font-mono text-[11px] text-[#181C38]/80 shadow-lg backdrop-blur"
			>
				<div class="flex items-center justify-between">
					<span class="text-[#181C38]/50">UNIT #{String(selected.id).padStart(4, '0')}</span>
					<button
						type="button"
						class="text-[#181C38]/50 hover:text-[#181C38]"
						aria-label="Close"
						onclick={() => (selected = null)}>✕</button
					>
				</div>
				<p class="mt-2 text-[#181C38]">{demo.canvas.read} · {selected.code}</p>
				<div class="mt-3 flex items-center justify-between">
					<span class="text-[#181C38]/50">score</span>
					<span>{selected.score.toFixed(2)}</span>
				</div>
				<div class="relative mt-1.5 h-1.5 rounded-full bg-[#181C38]/10">
					<div
						class="absolute inset-y-0 left-0 rounded-full"
						style={`width:${selected.score * 100}%;background:${selectedVerdict ? BRAND.pink : BRAND.mint}`}
					></div>
					<div
						class="absolute -top-1 h-3.5 w-px bg-[#181C38]"
						style={`left:${threshold * 100}%`}
						aria-hidden="true"
					></div>
				</div>
				<p
					class="mt-3 font-semibold"
					style={`color:${selectedVerdict ? BRAND.pink : BRAND.mint}`}
				>
					{selectedVerdict ? demo.canvas.defect : demo.canvas.ok}
				</p>
			</div>
		{/if}
	</div>

	<!-- Controls + stats -->
	<div class="grid gap-5 border-t border-[#181C38]/10 px-4 py-4 md:grid-cols-12 md:items-center md:px-5">
		<div class="md:col-span-5">
			<p class="text-sm leading-relaxed text-[#181C38]/75">{activeMode.caption}</p>
			<p class="mt-1 text-xs text-[#181C38]/45">{demo.hint}</p>
		</div>
		<label class="flex items-center gap-3 md:col-span-3">
			<span class="text-[11px] font-medium tracking-[0.15em] text-[#181C38]/50 uppercase"
				>{demo.threshold}</span
			>
			<input
				type="range"
				min="0.05"
				max="0.95"
				step="0.01"
				bind:value={threshold}
				class="ai-range w-full"
				aria-valuetext={threshold.toFixed(2)}
			/>
			<span class="w-9 font-mono text-xs text-[#181C38]/80 tabular-nums">{threshold.toFixed(2)}</span>
		</label>
		<dl class="grid grid-cols-4 gap-3 md:col-span-4">
			{#each [
				{ k: demo.stats.units, v: stats.units, c: BRAND.cyan },
				{ k: demo.stats.flagged, v: stats.flagged, c: BRAND.pink },
				{ k: demo.stats.rate, v: stats.rate, c: BRAND.mint },
				{ k: demo.stats.alerts, v: stats.alerts, c: BRAND.amber },
			] as s (s.k)}
				<div>
					<dt class="flex items-center gap-1.5 truncate text-[10px] tracking-[0.12em] text-[#181C38]/50 uppercase"><span class="inline-block h-1.5 w-1.5 shrink-0 rotate-45 rounded-[1px]" style={`background:${s.c}`}></span>{s.k}</dt>
					<dd class="mt-0.5 font-mono text-lg text-[#181C38] tabular-nums">
						{s.v}
					</dd>
				</div>
			{/each}
		</dl>
	</div>
	<p class="border-t border-[#181C38]/5 px-4 py-2 text-[11px] text-[#181C38]/40 md:px-5">
		{demo.disclaimer}
	</p>
</div>

<style>
	.ai-range {
		appearance: none;
		height: 4px;
		border-radius: 999px;
		background: rgba(24, 28, 56, 0.12);
		outline: none;
	}
	.ai-range::-webkit-slider-thumb {
		appearance: none;
		width: 16px;
		height: 16px;
		border-radius: 999px;
		background: #181c38;
		box-shadow: 0 0 0 4px rgba(90, 237, 197, 0.45);
		cursor: grab;
	}
	.ai-range::-moz-range-thumb {
		width: 16px;
		height: 16px;
		border: 0;
		border-radius: 999px;
		background: #181c38;
		cursor: grab;
	}
	.ai-range:focus-visible::-webkit-slider-thumb {
		box-shadow: 0 0 0 4px rgba(90, 237, 197, 0.8);
	}
</style>
