// PROTOTYPE, throwaway. The voice call orb: a glowing, fluid sphere drawn by one WebGL fragment shader.
//
//   const orb = createOrb(container);   // adds a <canvas> that fills `container`
//   orb.set({ phase, level });          // phase: off | loading | listening | user | thinking | speaking | muted; level: 0..1
//   orb.destroy();
//
// Each phase is a set of shader settings. The orb eases the live settings toward the phase's settings (about 400 ms),
// so a phase change never jumps. Times are summed per frame (time += dt * speed), so a speed change never jumps either.
// The colours come from the CSS custom property --accent of `container`, plus a cooler hue for depth.
// Without WebGL, a CSS radial-gradient sphere takes the place of the canvas.

const PHASES = {
    // speed: flow speed. energy: flow turbulence. swirl: rotation speed. vortex: inner twist. shimmer: loading arc.
    // bright, sat: brightness and saturation. glow: outer glow. breath: breathing. gain: level response. wobble: edge wobble.
    off: { speed: 0.10, energy: 0.32, swirl: 0.04, vortex: 0.0, shimmer: 0, bright: 0.55, sat: 0.55, glow: 0.22, breath: 0.25, gain: 0, wobble: 0 },
    loading: { speed: 0.40, energy: 0.42, swirl: 0.25, vortex: 0.6, shimmer: 1, bright: 0.78, sat: 0.9, glow: 0.38, breath: 0, gain: 0, wobble: 0 },
    listening: { speed: 0.30, energy: 0.48, swirl: 0.08, vortex: 0.3, shimmer: 0, bright: 0.95, sat: 1, glow: 0.55, breath: 1, gain: 0.25, wobble: 0.3 },
    user: { speed: 0.50, energy: 0.52, swirl: 0.12, vortex: 0.3, shimmer: 0, bright: 1.0, sat: 1.05, glow: 0.6, breath: 0.2, gain: 1.0, wobble: 1 },
    thinking: { speed: 0.75, energy: 0.72, swirl: 0.9, vortex: 3.2, shimmer: 0.25, bright: 0.9, sat: 1, glow: 0.48, breath: 0, gain: 0, wobble: 0 },
    speaking: { speed: 0.45, energy: 0.55, swirl: 0.14, vortex: 0.5, shimmer: 0, bright: 1.02, sat: 1.05, glow: 0.62, breath: 0, gain: 0.85, wobble: 0.45 },
    muted: { speed: 0.025, energy: 0.3, swirl: 0.0, vortex: 0.0, shimmer: 0, bright: 0.6, sat: 0.08, glow: 0.12, breath: 0, gain: 0, wobble: 0 },
};
const KEYS = Object.keys(PHASES.off);
const BLEND_TAU = 0.13; // s; 95% of a phase change is done after 3 tau, about 400 ms
const LEVEL_ATTACK = 0.045; // s
const LEVEL_RELEASE = 0.2; // s
const SPHERE = 0.7; // sphere radius as a part of half the canvas; the glow uses the rest

const VERT = `attribute vec2 aPos; void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 uRes;
uniform float uPx;      // one device pixel in uv units
uniform float uT;       // flow time
uniform float uRot;     // swirl angle
uniform float uVortex;
uniform float uSpin;    // loading arc angle
uniform float uShimmer;
uniform float uRadius;
uniform float uEnergy;
uniform float uBright;
uniform float uSat;
uniform float uGlow;
uniform float uWobble;
uniform float uWobT;
uniform float uDetail;
uniform float uDrive;
uniform vec3 uA;  // accent
uniform vec3 uB;  // cool hue
uniform vec3 uC;  // deep, dark cool

mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }

// A cheap fluid field: the point is pushed along sine waves of itself, a few times.
vec2 flow(vec2 p, float t, float e) {
    p += e * vec2(sin(p.y * 1.7 + t * 0.9 + 1.3), cos(p.x * 1.5 - t * 0.7 + 2.1));
    p += e * 0.5 * vec2(sin(p.y * 2.9 - t * 1.1 + 4.0), cos(p.x * 3.1 + t * 0.8 + 0.4));
    p += e * 0.25 * vec2(sin(p.y * 5.3 + t * 1.3 + 2.6), cos(p.x * 4.7 - t * 1.2 + 5.1));
    return p;
}

void main() {
    vec2 uv = (gl_FragCoord.xy - 0.5 * uRes) / (0.5 * min(uRes.x, uRes.y));
    float len = length(uv);
    float ang = atan(uv.y, uv.x);

    // Edge wobble: low sine harmonics around the rim, so the sphere stays round but feels alive.
    float w = sin(3.0 * ang + uWobT * 1.7) * 0.5 + sin(5.0 * ang - uWobT * 2.3) * 0.3 + sin(2.0 * ang + uWobT * 1.1 + 1.0) * 0.2;
    float r = uRadius * (1.0 + uWobble * w);
    float d = len / r;

    // Light arc for "loading": it turns around the sphere.
    float arc = pow(0.5 + 0.5 * cos(ang - uSpin), 8.0) * uShimmer;

    vec3 glowCol = mix(uA, uB, 0.35);
    vec4 outc = vec4(0.0);

    if (d < 1.0) {
        float z = sqrt(max(0.0, 1.0 - d * d));
        vec3 n = vec3(uv / r, z);

        // Two layers seen through the glass, at two depths: they move apart a little (parallax), which reads as depth.
        float tw = uRot + uVortex * (1.0 - d * d);
        // The offsets keep the flow's fixed point away from the centre, so the twist shows no pinch there.
        vec2 q1 = rot(tw) * (n.xy / (z + 0.55)) * (1.45 * uDetail) + vec2(0.9, -0.6);
        vec2 q2 = rot(-tw * 0.6 + 1.7) * (n.xy / (z + 1.1)) * (2.3 * uDetail);
        vec2 p1 = flow(q1, uT, uEnergy);
        vec2 p2 = flow(q2 + 3.7, uT * 0.8 + 11.0, uEnergy * 0.9);

        float s1 = sin(p1.x * 1.3 + p1.y * 0.9);
        float s2 = sin(length(p2) * 1.6 - uT * 0.5);
        float f3 = 0.5 + 0.5 * cos(p1.y * 1.1 - p2.x * 0.7);
        // Soft clouds and thin bright ribbons (where the wave crosses zero) in each layer.
        float cloudA = smoothstep(-0.2, 1.0, s1);
        float cloudB = smoothstep(-0.1, 1.0, s2);
        float ribA = exp(-abs(s1) * 5.0);
        float ribB = exp(-abs(s2) * 7.0);

        vec3 L = normalize(vec3(-0.45, 0.6, 0.7));
        float diff = 0.5 + 0.5 * dot(n, L);

        // Dark glass body; all colour is light inside it, added, then tone-mapped so bright parts glow, not clip.
        // The warm layer sits in front of the cool one, so the two colours do not add up to white.
        vec3 col = mix(uC, uA * 0.16, cloudA) * (0.5 + 0.7 * diff);
        col += uB * (cloudB * 0.5 + ribB * 0.45) * (0.55 + 0.45 * z) * (1.0 - 0.85 * cloudA);
        col += uA * (cloudA * (0.5 + 0.4 * f3) + ribA * (0.4 + 0.5 * uDrive)) * (0.6 + 0.4 * diff);
        // Hot cores where the layers meet.
        col += mix(uA, vec3(1.0), 0.35) * ribA * ribB * (0.5 + 1.1 * uDrive);
        // Inner light, stronger at the centre, follows the level.
        col += uA * (0.06 + 0.55 * uDrive) * z * z * z;

        // Fresnel rim: a light edge, warm at the top, cool at the bottom.
        float fres = pow(1.0 - z, 2.5);
        vec3 rimCol = mix(mix(uB, vec3(1.0), 0.3), mix(uA, vec3(1.0), 0.4), 0.5 + 0.5 * n.y);
        col += rimCol * fres * 0.75;
        col += mix(rimCol, vec3(1.0), 0.3) * arc * fres * 2.2;

        // Soft specular highlight.
        vec3 h = normalize(L + vec3(0.0, 0.0, 1.0));
        float spec = pow(max(0.0, dot(n, h)), 40.0);
        col += vec3(1.0) * spec * 0.3;

        col = vec3(1.0) - exp(-col * 1.1 * uBright);
        float lum = dot(col, vec3(0.299, 0.587, 0.114));
        col = clamp(mix(vec3(lum), col, uSat * 1.35), 0.0, 1.0);

        float aa = clamp((1.0 - d) * r / (1.5 * uPx), 0.0, 1.0);
        outc = vec4(col * aa, aa);
    }

    // Outer glow: soft falloff, fades out before the canvas edge so no square shows.
    float edge = max(0.0, len - r);
    float g = uGlow * (exp(-edge * 7.0) * 0.75 + exp(-edge * 22.0) * 0.6) * (1.0 + 3.5 * arc);
    g *= 1.0 - smoothstep(0.82, 1.0, len);
    vec3 gc = mix(vec3(dot(glowCol, vec3(0.299, 0.587, 0.114))), glowCol, uSat);
    float ga = clamp(g, 0.0, 1.0);
    // Premultiplied with a low alpha, the glow mostly adds light: it shines on dark themes and does not
    // put a dirty halo on light ones.
    outc += vec4(gc * ga, ga * 0.4) * (1.0 - outc.a);
    gl_FragColor = outc;
}`;

// --- colour -----------------------------------------------------------------------------------------------------

let probe; // a 1x1 2D canvas that turns any CSS colour into RGB
function parseColor(text, el) {
    text = text.trim();
    if (!text) return null;
    probe ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    if (probe) {
        probe.fillStyle = "#010203";
        probe.fillStyle = text;
        if (probe.fillStyle !== "#010203" || /^#0*10203$/i.test(text)) {
            probe.clearRect(0, 0, 1, 1);
            probe.fillRect(0, 0, 1, 1);
            const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
            return [r / 255, g / 255, b / 255];
        }
    }
    // The 2D canvas does not know this colour syntax: let CSS resolve it.
    const span = document.createElement("span");
    span.style.cssText = `display:none;color:${text}`;
    el.append(span);
    const m = getComputedStyle(span).color.match(/[\d.]+/g);
    span.remove();
    return m && m.length >= 3 ? m.slice(0, 3).map((v) => Number(v) / 255) : null;
}

function rgbToHsl([r, g, b]) {
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [h * 60, s, l];
}

function hslToRgb(h, s, l) {
    h = ((h % 360) + 360) % 360;
    const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
    const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
    return [f(0), f(8), f(4)];
}

// The accent, a cooler hue for the clouds at the back, and a dark tone of it for the body.
function palette(accent) {
    const [h, s] = rgbToHsl(accent);
    // A warm accent gets a blue partner; a blue or violet accent gets a deeper violet one.
    const coolHue = h >= 160 && h <= 300 ? h + 45 : 222;
    const coolSat = Math.min(0.85, Math.max(0.5, s * 0.9));
    return {
        a: accent,
        b: hslToRgb(coolHue, coolSat, 0.55),
        c: hslToRgb(coolHue + 12, Math.min(0.7, coolSat), 0.13),
    };
}

// --- orb --------------------------------------------------------------------------------------------------------

export function createOrb(container) {
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const target = { ...PHASES.off };
    const live = { ...PHASES.off };
    const clock = { t: Math.random() * 50, rot: 0, spin: 0, breath: 0, wob: 0 };
    let phase = "off";
    let levelIn = 0, level = 0;
    let visible = true, destroyed = false, raf = 0, last = 0, lastColorCheck = -1e9, accentText = null;
    let colors = palette([0.88, 0.64, 0.35]);
    let cssW = 0, cssH = 0;

    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    canvas.style.cssText = "display:block;width:100%;height:100%";
    container.append(canvas);

    const attrs = { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: "low-power" };
    let gl = canvas.getContext("webgl", attrs) || canvas.getContext("experimental-webgl", attrs);
    let prog = null, u = {}, fallback = null;
    if (!gl || !initGl()) startFallback();

    function initGl() {
        const shader = (type, src) => {
            const s = gl.createShader(type);
            gl.shaderSource(s, src);
            gl.compileShader(s);
            if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) {
                console.error("orb shader:", gl.getShaderInfoLog(s));
                return null;
            }
            return s;
        };
        const vs = shader(gl.VERTEX_SHADER, VERT), fs = shader(gl.FRAGMENT_SHADER, FRAG);
        if (!vs || !fs) return false;
        prog = gl.createProgram();
        gl.attachShader(prog, vs);
        gl.attachShader(prog, fs);
        gl.bindAttribLocation(prog, 0, "aPos");
        gl.linkProgram(prog);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS) && !gl.isContextLost()) {
            console.error("orb program:", gl.getProgramInfoLog(prog));
            return false;
        }
        gl.useProgram(prog);
        const buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        for (const name of ["uRes", "uPx", "uT", "uRot", "uVortex", "uSpin", "uShimmer", "uRadius", "uEnergy", "uBright", "uSat",
            "uGlow", "uWobble", "uWobT", "uDetail", "uDrive", "uA", "uB", "uC"]) u[name] = gl.getUniformLocation(prog, name);
        gl.disable(gl.BLEND);
        gl.clearColor(0, 0, 0, 0);
        return true;
    }

    function onLost(e) { e.preventDefault(); stop(); }
    function onRestored() { if (!destroyed && initGl()) kick(); }
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", onRestored);

    // --- size and visibility ---
    const ro = new ResizeObserver((entries) => {
        const box = entries[entries.length - 1].contentRect;
        cssW = box.width;
        cssH = box.height;
        resize();
        kick();
    });
    ro.observe(container);
    function resize() {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const w = Math.max(1, Math.round(cssW * dpr)), h = Math.max(1, Math.round(cssH * dpr));
        if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
        }
    }
    const io = new IntersectionObserver((entries) => {
        visible = entries[entries.length - 1].isIntersecting;
        visible ? kick() : stop();
    });
    io.observe(container);
    const onVisibility = () => (document.visibilityState === "visible" ? kick() : stop());
    document.addEventListener("visibilitychange", onVisibility);
    const onMotion = () => kick();
    reduced.addEventListener?.("change", onMotion);

    function readAccent(now) {
        if (now - lastColorCheck < 1000) return;
        lastColorCheck = now;
        const text = getComputedStyle(container).getPropertyValue("--accent").trim();
        if (text === accentText) return;
        accentText = text;
        const rgb = parseColor(text, container);
        if (rgb) colors = palette(rgb);
        if (fallback) paintFallback();
    }

    // --- loop ---
    function kick() {
        if (raf || destroyed || !visible || document.visibilityState === "hidden") return;
        last = 0;
        raf = requestAnimationFrame(frame);
    }
    function stop() {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
    }

    function frame(now) {
        raf = 0;
        if (destroyed) return;
        const calm = reduced.matches;
        // Reduced motion: about 8 slow frames a second, no breath, no wobble, no growth with level.
        if (calm && last && now - last < 125) {
            raf = requestAnimationFrame(frame);
            return;
        }
        const dt = last ? Math.min(0.1, (now - last) / 1000) : 1 / 60;
        last = now;
        readAccent(now);
        step(dt, calm);
        if (fallback) paintFallback();
        else draw(calm);
        raf = requestAnimationFrame(frame);
    }

    function step(dt, calm) {
        const k = 1 - Math.exp(-dt / BLEND_TAU);
        for (const key of KEYS) live[key] += (target[key] - live[key]) * k;
        const tau = levelIn > level ? LEVEL_ATTACK : LEVEL_RELEASE;
        level += (levelIn - level) * (1 - Math.exp(-dt / tau));
        const motion = calm ? 0.12 : 1;
        const drive = Math.pow(level, 0.8) * live.gain;
        clock.t += dt * (live.speed + drive * 1.1) * motion;
        clock.rot += dt * live.swirl * motion;
        clock.spin += dt * 3.2 * live.shimmer * motion;
        clock.breath += dt * (Math.PI * 2 / 3.6) * motion;
        clock.wob += dt * (1 + drive * 3) * motion;
    }

    function draw(calm) {
        if (!prog || gl.isContextLost() || !cssW || !cssH) return;
        const W = canvas.width, H = canvas.height;
        gl.viewport(0, 0, W, H);
        const drive = Math.pow(level, 0.8) * live.gain;
        const breath = calm ? 0 : live.breath * Math.sin(clock.breath);
        const grow = calm ? 0 : drive * 0.12;
        const size = Math.min(cssW, cssH);
        gl.uniform2f(u.uRes, W, H);
        gl.uniform1f(u.uPx, 2 / Math.min(W, H));
        gl.uniform1f(u.uT, clock.t);
        gl.uniform1f(u.uRot, clock.rot);
        gl.uniform1f(u.uVortex, live.vortex);
        gl.uniform1f(u.uSpin, clock.spin);
        gl.uniform1f(u.uShimmer, live.shimmer);
        gl.uniform1f(u.uRadius, SPHERE * (1 + breath * 0.035 + grow));
        gl.uniform1f(u.uEnergy, live.energy + drive * 0.22);
        gl.uniform1f(u.uBright, live.bright + drive * 0.22 + breath * 0.04);
        gl.uniform1f(u.uSat, live.sat);
        gl.uniform1f(u.uGlow, live.glow * (1 + breath * 0.25) + drive * 0.45);
        gl.uniform1f(u.uWobble, calm ? 0 : live.wobble * (0.006 + drive * 0.032));
        gl.uniform1f(u.uWobT, clock.wob);
        // Small orbs get bigger, fewer clouds, so they do not turn to mush.
        gl.uniform1f(u.uDetail, 0.65 + 0.35 * Math.min(1, Math.max(0, (size - 40) / 120)));
        gl.uniform1f(u.uDrive, drive);
        gl.uniform3fv(u.uA, colors.a);
        gl.uniform3fv(u.uB, colors.b);
        gl.uniform3fv(u.uC, colors.c);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // --- fallback: a CSS sphere ---
    function startFallback() {
        gl = null;
        canvas.remove();
        fallback = document.createElement("div");
        fallback.setAttribute("aria-hidden", "true");
        fallback.style.cssText = "width:100%;height:100%;border-radius:50%;will-change:transform,opacity,filter";
        container.append(fallback);
        paintFallback();
    }
    function paintFallback() {
        const css = (rgb, a = 1) => `rgba(${rgb.map((v) => Math.round(v * 255)).join(",")},${a})`;
        const drive = Math.pow(level, 0.8) * live.gain;
        const calm = reduced.matches;
        const breath = calm ? 0 : live.breath * Math.sin(clock.breath);
        // Two soft colour clouds orbit the centre (swirl, loading spin, flow), over a dark body.
        const a1 = clock.rot * 2 + clock.spin + clock.t * 0.8, a2 = -clock.rot * 1.5 + clock.t * 0.6 + 2.4;
        const at = (a, r) => `${(50 + r * Math.cos(a)).toFixed(1)}% ${(50 + r * Math.sin(a)).toFixed(1)}%`;
        fallback.style.background = `radial-gradient(circle at 36% 30%, ${css([1, 1, 1], 0.45)}, transparent 20%),`
            + `radial-gradient(circle at ${at(a1, 20)}, ${css(colors.a)}, transparent 62%),`
            + `radial-gradient(circle at ${at(a2, 24)}, ${css(colors.b)}, transparent 58%),`
            + `radial-gradient(circle at 50% 50%, ${css(colors.c)}, ${css(colors.c)})`;
        fallback.style.boxShadow = `inset 0 -10px 24px ${css(colors.c, 0.75)}, 0 0 ${Math.round(8 + 30 * (live.glow + drive * 0.5))}px ${css(colors.a, 0.45)}`;
        fallback.style.transform = `scale(${0.8 * (1 + breath * 0.035 + (calm ? 0 : drive * 0.12))})`;
        fallback.style.filter = `saturate(${live.sat}) brightness(${live.bright + drive * 0.2})`;
    }

    return {
        set({ phase: next, level: lvl } = {}) {
            if (next !== undefined && next !== phase && Object.hasOwn(PHASES, next)) {
                phase = next;
                Object.assign(target, PHASES[next]);
            }
            if (lvl !== undefined) levelIn = Math.min(1, Math.max(0, Number(lvl) || 0));
            kick();
        },
        destroy() {
            if (destroyed) return;
            destroyed = true;
            stop();
            ro.disconnect();
            io.disconnect();
            document.removeEventListener("visibilitychange", onVisibility);
            reduced.removeEventListener?.("change", onMotion);
            canvas.removeEventListener("webglcontextlost", onLost);
            canvas.removeEventListener("webglcontextrestored", onRestored);
            if (gl) gl.getExtension("WEBGL_lose_context")?.loseContext();
            gl = null;
            canvas.remove();
            fallback?.remove();
        },
    };
}
