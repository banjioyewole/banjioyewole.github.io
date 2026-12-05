// The room's lights, for the redaction project globe on the MDR kiosk iMac: a port of the MDR
// site's web/lights.js (mdr.lambda.group repo), so new-modality takes on the colours of the Hue
// lights in Room 1 (RU1) as the MDR site does.
//
// The kiosk runs a light bridge (mdr.lambda.group: iMac/light-bridge/) that re-serves Home
// Assistant's light states as JSON on loopback. Nothing here is needed for the globe to run: for
// every visitor who isn't the kiosk the fetch fails, polling backs off, and the mix stays at zero,
// so the globe keeps its own white.
//
// Where to find the bridge, overridable without a redeploy:
//   ?lights=http://10.0.0.213:8765/lights   (one-off, e.g. testing from another machine)
//   localStorage.lightBridgeUrl = "..."     (sticky)
//   ?lights=0                               (off)

const BRIDGE_DEFAULT = 'http://127.0.0.1:8765/lights';
export const MAX_STOPS = 4;           // must match ROOM_STOPS in the shader chunk below

const FADE_SECONDS = 1.2;             // the colour, most of the way to a new light state
const MIX_SECONDS = 2.0;              // the strength, slower, so lights going off drain away
const POLL_MS = 1000;
const POLL_MS_FAILED = 30000;         // a page with no bridge shouldn't spend its life retrying
const FAILURES_BEFORE_BACKOFF = 3;
const FETCH_TIMEOUT_MS = 2000;

const stops = () => Array.from({ length: MAX_STOPS }, () => [0, 0, 0]);
// target: replaced by each poll; colours linear-light 0..1
const target = { colors: stops(), count: 0, intensity: 0 };
// what's drawn, eased toward the target every frame
const current = { colors: stops(), count: 0, mix: 0 };
// HYPERCHROMATIC (Home Assistant's input_boolean.chromatic_mode, reported by the bridge): the colours of
// XL ORB 1, NEW SILL, BIG GLOW and PONDERABLE in that order (every colour of a gradient light), laid
// across the globe as a gradient that runs through them at CHROMATIC_RATE colours a second, moved on
// every frame (75 steps a second on the kiosk's tube): each stop is the colour CHROMATIC_SPREAD
// further on than the one before, so the globe always holds several of the room's colours at once
// and they stream across it. Linear light 0..1.
const CHROMATIC_RATE = Number(new URLSearchParams(location.search).get('chromaticrate')) || 12;
const CHROMATIC_SPREAD = Number(new URLSearchParams(location.search).get('chromaticspread')) || 1;
let chromatic = [];
let chromaticPhase = 0;   // in colours: 2.5 is half-way from the third to the fourth

// Blending in linear light: a red-to-blue fade in gamma-encoded sRGB dips through mud.
const srgbToLinear = (c) => { c = Math.max(0, Math.min(1, c)); return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const linearToSrgb = (c) => { c = Math.max(0, Math.min(1, c)); return c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055; };

function bridgeUrl() {
  try {
    const fromQuery = new URLSearchParams(location.search).get('lights');
    if (fromQuery) return fromQuery === '0' ? null : fromQuery;
    const stored = localStorage.getItem('lightBridgeUrl');
    if (stored) return stored;
  } catch { /* private browsing and the like: not worth failing over */ }
  return BRIDGE_DEFAULT;
}

function apply(payload) {
  const g = payload && payload.chromatic;
  chromatic = g && g.on && Array.isArray(g.colors) ? g.colors.filter(Array.isArray).map((rgb) => rgb.map((c) => srgbToLinear(c / 255))) : [];
  const colors = [];
  let intensity = 0;
  for (const light of (payload && payload.lights) || []) {
    if (colors.length >= MAX_STOPS) break;
    if (!light || !light.on || !Array.isArray(light.rgb)) continue;
    // brightness stays out of the colour: a dim lamp tints as strongly, it just counts for less
    colors.push(light.rgb.map((c) => srgbToLinear(c / 255)));
    intensity += typeof light.brightness === 'number' ? light.brightness : 1;
  }
  target.count = colors.length;
  target.intensity = colors.length ? intensity / colors.length : 0;
  // unused stops hold the last real colour, so a light dropping out collapses the gradient smoothly
  for (let i = 0; i < MAX_STOPS; i++) {
    if (colors.length) target.colors[i] = colors[Math.min(i, colors.length - 1)];
  }
}

let url = null, failures = 0, started = false;
async function poll() {
  let delay = POLL_MS;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(url, { signal: controller.signal, cache: 'no-store' });
    if (!resp.ok) throw new Error(`bridge returned ${resp.status}`);
    apply(await resp.json());
    failures = 0;
  } catch (err) {
    failures++;
    if (failures === FAILURES_BEFORE_BACKOFF) console.info('light bridge unreachable, backing off:', err && err.message);
    if (failures >= FAILURES_BEFORE_BACKOFF) {
      target.count = 0;
      target.intensity = 0;
      chromatic = [];
      delay = POLL_MS_FAILED;
    }
  } finally {
    clearTimeout(timeout);
  }
  setTimeout(poll, delay);
}

// True while HYPERCHROMATIC is on (the page spreads the gradient across the globe then).
export const chromaticOn = () => chromatic.length > 0;

export function startRoomLights() {
  if (started) return;
  started = true;
  url = bridgeUrl();
  if (url) poll();
}

// Eases what's drawn toward the lights; true while anything is still moving (so a page that only
// draws when something changes knows to keep drawing).
export function updateRoomLights(dt) {
  if (chromatic.length) {   // moving every frame
    chromaticPhase = (chromaticPhase + Math.max(0, dt || 0) * CHROMATIC_RATE) % chromatic.length;
    return true;
  }
  dt = Math.max(0, Math.min(0.1, dt || 0.016));   // a stalled tab mustn't jump straight there
  const colorK = 1 - Math.exp(-dt / FADE_SECONDS);
  let moving = false;
  for (let i = 0; i < MAX_STOPS; i++) {
    for (let c = 0; c < 3; c++) {
      const d = target.colors[i][c] - current.colors[i][c];
      current.colors[i][c] += d * colorK;
      if (Math.abs(d) > 1e-3) moving = true;
    }
  }
  const targetMix = target.count > 0 ? Math.min(1, target.intensity * 1.4) : 0;
  const dm = targetMix - current.mix;
  current.mix += dm * (1 - Math.exp(-dt / MIX_SECONDS));
  if (Math.abs(dm) > 1e-3) moving = true;
  current.count = target.count;
  return moving && current.mix + Math.abs(dm) > 1e-3;
}

// Fills the shader chunk's uniforms: colours gamma-encoded sRGB 0..1, as MDR's shader takes them.
// `lag` (seconds): in HYPERCHROMATIC, where the colours were that long ago (the dots trail the globe).
export function setRoomUniforms(u, lag = 0) {
  if (chromatic.length) {
    const n = chromatic.length;
    for (let s = 0; s < MAX_STOPS; s++) {
      const at = (((chromaticPhase - lag * CHROMATIC_RATE + s * CHROMATIC_SPREAD) % n) + n) % n;
      const i = Math.floor(at), f = at - i;
      const a = chromatic[i], b = chromatic[(i + 1) % n];
      // blended in linear light, so a fade doesn't dip through mud
      u.roomLight.value[s].fromArray([0, 1, 2].map((c) => linearToSrgb(a[c] + (b[c] - a[c]) * f)));
    }
    u.roomCount.value = MAX_STOPS;
    u.roomMix.value = 1;
    return;
  }
  for (let i = 0; i < MAX_STOPS; i++) u.roomLight.value[i].fromArray(current.colors[i].map(linearToSrgb));
  u.roomCount.value = current.count;
  u.roomMix.value = current.mix;
}

// The tint, as MDR's CRT shader (web/shaders/crt.frag.glsl, room_gradient and apply_room_tint)
// makes it: one stop per light across the screen, mostly left to right with a slight diagonal and
// a slow drift (across roomBox: the whole canvas, or in HYPERCHROMATIC the globe's square); each lamp's hue stretched to full saturation and pulled toward the nearest primary
// (the bulbs can't reach them), at full brightness whatever the lamp's. Here the globe is white,
// so it multiplies a linear colour, before the output's colour space.
export const roomTintChunk = /* glsl */`
  #define ROOM_STOPS ${MAX_STOPS}
  uniform vec3 roomLight[ROOM_STOPS];
  uniform float roomCount, roomMix, roomDrift;
  uniform vec4 roomBox;   // where the gradient runs, in drawing-buffer pixels: x, y (from the bottom), w, h
  vec3 roomGradient(float t) {
    if (roomCount < 1.5) return roomLight[0];
    if (roomCount < 2.5) return mix(roomLight[0], roomLight[1], t);
    if (roomCount < 3.5) {
      float s = t * 2.0;
      return s < 1.0 ? mix(roomLight[0], roomLight[1], s) : mix(roomLight[1], roomLight[2], s - 1.0);
    }
    float s = t * 3.0;
    if (s < 1.0) return mix(roomLight[0], roomLight[1], s);
    if (s < 2.0) return mix(roomLight[1], roomLight[2], s - 1.0);
    return mix(roomLight[2], roomLight[3], s - 2.0);
  }
  vec3 roomTint(vec3 col) {
    if (roomMix <= 0.0) return col;
    vec2 uv = (gl_FragCoord.xy - roomBox.xy) / roomBox.zw;
    float t = clamp(uv.x * 0.8 + (1.0 - uv.y) * 0.2 + roomDrift * roomMix, 0.0, 1.0);
    vec3 room = roomGradient(t);
    float hi = max(room.r, max(room.g, room.b));
    float lo = min(room.r, min(room.g, room.b));
    float range = hi - lo;
    // a white lamp has no hue worth stretching: it leaves the globe white
    vec3 pure = range < 0.004 ? vec3(1.0) : pow((room - lo) / range, vec3(3.0));
    // sRGB to linear, near enough
    vec3 tint = mix(vec3(1.0), pow(pure, vec3(2.2)), roomMix);
    return col * tint;
  }`;

