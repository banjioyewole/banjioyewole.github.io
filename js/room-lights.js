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

const params = new URLSearchParams(location.search);
const stops = () => Array.from({ length: MAX_STOPS }, () => [0, 0, 0]);
// target: replaced by each poll; colours linear-light 0..1
const target = { colors: stops(), count: 0, intensity: 0 };
// what's drawn, eased toward the target every frame
const current = { colors: stops(), count: 0, mix: 0 };

// The lamps' colours, as the bridge last reported them (payload.chromatic.colors: XL ORB 1, NEW
// SILL, BIG GLOW and PONDERABLE in that order, every colour of a gradient light; only the ones that
// are on). Reported whether or not HYPERCHROMATIC is on, since light mode reads them too. Linear.
let lampColors = [];
let chromaticSwitch = false;   // Home Assistant's input_boolean.chromatic_mode

// ---------- HYPERCHROMATIC: the room's colours painted round the globe ----------
// The globe carries SLOTS colour slots round its spin axis, fixed to its surface, so they turn with
// it (a turn a minute, right to left across its face) and a colour stays the same all the way across
// the face. Colours are written two slots at a time (COLORS_ROUND colours round the globe, three
// across the face) and blended over neighbouring slots (a cubic B-spline), so there are no seams.
// A pair is given a new colour only when its middle passes the very back of the globe, out of
// sight; the blend reaches at most 75° either side of it, so the face (±90° of the eye) never sees
// a change happen. The new colour comes round the right edge as the globe turns. It is taken from
// the lamps in turn, as they are at that moment, so after the room changes the old colours stay on
// the globe until they have gone round the back.
// Near the poles every slot meets; there the colours blend into one, the average of them all, eased
// slowly so a pair changing round the back only nudges it.
// The dots behind take the face's colours across the screen: the right edge of the screen the
// globe's right edge, the left its left.
export const SLOTS = 12;
const COLORS_ROUND = SLOTS / 2;
const SLOT_ANGLE = (2 * Math.PI) / SLOTS;
const POLE_SECONDS = 4;
let slots = null;                       // linear colours, slot j centred at (j + 0.5) * SLOT_ANGLE
let pairWas = new Array(COLORS_ROUND).fill(null);
let face = 0, faceDir = 1;              // the globe's longitude facing the eye, and which way is right
const pole = [1, 1, 1];
let lampTurn = 0;                       // which lamp colour is taken next

const stripOn = () => chromaticSwitch && lampColors.length > 0;

function nextLampColor() {
  const c = lampColors[lampTurn % lampColors.length];
  lampTurn = (lampTurn + 1) % 1e6;
  return c.slice();
}
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// Where the camera is, in the globe's own frame (its y the spin axis): the eye, and the camera's
// right. The page calls this every frame; pairs that have just passed the back get new colours.
export function setGlobeView(eye, right) {
  face = Math.atan2(eye.z, eye.x);
  faceDir = wrapAngle(Math.atan2(right.z, right.x) - face) >= 0 ? 1 : -1;
  if (!stripOn()) { slots = null; return; }
  if (!slots) {
    slots = [];
    for (let k = 0; k < COLORS_ROUND; k++) { const c = nextLampColor(); slots.push(c, c.slice()); }
    for (let i = 0; i < 3; i++) pole[i] = slots.reduce((sum, c) => sum + c[i], 0) / SLOTS;
    pairWas.fill(null);
  }
  const back = face + Math.PI;
  for (let k = 0; k < COLORS_ROUND; k++) {
    const rel = wrapAngle((2 * k + 1) * SLOT_ANGLE - back);
    const was = pairWas[k];
    if (was !== null && Math.abs(rel) < Math.PI / 2 && Math.abs(was) < Math.PI / 2 && Math.sign(rel) !== Math.sign(was)) {
      const c = nextLampColor();
      slots[2 * k] = c;
      slots[2 * k + 1] = c.slice();
    }
    pairWas[k] = rel;
  }
}

// ---------- Light mode: the page goes light when the room is lit near-white ----------
// A lamp colour counts as near-white in either of two ways (written up in mdr.lambda.group's
// iMac/home-assistant.md, "Light mode"):
//  * Whiteness: its weakest channel over its strongest, in linear light, the share of it that is
//    plain white light. 4000K scores 0.38 (as the bridge converts a colour temperature); the line
//    is 0.30, so any colour with at least that much white in it counts, tinted or not: pastels
//    (the CF4 scene's pink is 0.33), cool whites.
//  * On the white light spectrum: within WHITE_DUV of the blackbody line, at WHITE_KELVIN or
//    cooler. Warm whites carry little whiteness (Hue's Read scene, 2890K, is 0.13) but sit right on
//    the line, so they count here: Read, Concentrate (4292K) and Energize (6410K) all do. Relax
//    (2237K), amber, coral and pink don't.
// The room is near-white when at least half its lamp colours are. It goes back to dark only when
// fewer than half pass looser versions of both tests, so a room on the line doesn't flicker, and
// eases over PAPER_SECONDS either way. ?paper=1 or ?paper=0 forces it, for testing.
const WHITENESS = { enter: 0.3, leave: 0.25 };
const WHITE_KELVIN = { enter: 2700, leave: 2600 };
const WHITE_DUV = { enter: 0.012, leave: 0.016 };
const PAPER_SECONDS = 2.5;
const PAPER_FORCED = params.has('paper') ? Number(params.get('paper')) : null;
let paperTarget = 0;
let paper = 0;

const whiteness = (rgb) => {
  const hi = Math.max(...rgb), lo = Math.min(...rgb);
  return hi > 1e-4 ? lo / hi : 0;
};
// The blackbody line in CIE 1960 uv (Krystek's fit, 1000K to 15000K and a little beyond).
const planckUv = (T) => [
  (0.860117757 + 1.54118254e-4 * T + 1.28641212e-7 * T * T) / (1 + 8.42420235e-4 * T + 7.08145163e-7 * T * T),
  (0.317398726 + 4.22806245e-5 * T + 4.20481691e-8 * T * T) / (1 - 2.89741816e-5 * T + 1.61456053e-7 * T * T),
];
// A linear sRGB colour's nearest colour temperature, and how far it is from the line (Duv).
function onWhiteLine([r, g, b]) {
  const X = 0.4124 * r + 0.3576 * g + 0.1805 * b, Y = 0.2126 * r + 0.7152 * g + 0.0722 * b, Z = 0.0193 * r + 0.1192 * g + 0.9505 * b;
  const d = X + 15 * Y + 3 * Z;
  if (d <= 1e-6) return { kelvin: 0, duv: 1 };
  const u = 4 * X / d, v = 6 * Y / d;
  let best = { kelvin: 0, duv: Infinity };
  for (let T = 1500; T <= 25000; T *= 1.01) {
    const [pu, pv] = planckUv(T), dist = Math.hypot(u - pu, v - pv);
    if (dist < best.duv) best = { kelvin: T, duv: dist };
  }
  return best;
}
function nearWhite(rgb, k) {
  if (whiteness(rgb) >= WHITENESS[k]) return true;
  const { kelvin, duv } = onWhiteLine(rgb);
  return kelvin >= WHITE_KELVIN[k] && duv <= WHITE_DUV[k];
}
function judgePaper(colors) {
  if (!colors.length) { paperTarget = 0; return; }
  const share = (k) => colors.filter((c) => nearWhite(c, k)).length / colors.length;
  if (share('enter') >= 0.5) paperTarget = 1;
  else if (share('leave') < 0.5) paperTarget = 0;
}

// How far into light mode the page is: 0 dark, 1 light, eased.
export const roomPaper = () => paper;

// Blending in linear light: a red-to-blue fade in gamma-encoded sRGB dips through mud.
const srgbToLinear = (c) => { c = Math.max(0, Math.min(1, c)); return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const linearToSrgb = (c) => { c = Math.max(0, Math.min(1, c)); return c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055; };

function bridgeUrl() {
  try {
    const fromQuery = params.get('lights');
    if (fromQuery) return fromQuery === '0' ? null : fromQuery;
    const stored = localStorage.getItem('lightBridgeUrl');
    if (stored) return stored;
  } catch { /* private browsing and the like: not worth failing over */ }
  return BRIDGE_DEFAULT;
}

function apply(payload) {
  const g = payload && payload.chromatic;
  chromaticSwitch = !!(g && g.on);
  lampColors = g && Array.isArray(g.colors) ? g.colors.filter(Array.isArray).map((rgb) => rgb.map((c) => srgbToLinear(c / 255))) : [];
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
  // the lamps one by one where the bridge has them; the area's lights otherwise
  judgePaper(lampColors.length ? lampColors : colors);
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
      lampColors = [];
      chromaticSwitch = false;
      paperTarget = 0;
      delay = POLL_MS_FAILED;
    }
  } finally {
    clearTimeout(timeout);
  }
  setTimeout(poll, delay);
}

// True while HYPERCHROMATIC is on (the page spreads the strip across the globe then).
export const chromaticOn = stripOn;

export function startRoomLights() {
  if (started) return;
  started = true;
  url = bridgeUrl();
  if (url) poll();
}

// Eases what's drawn toward the lights; true while anything is still moving (so a page that only
// draws when something changes knows to keep drawing).
export function updateRoomLights(dt) {
  const step = Math.max(0, Math.min(0.1, dt || 0.016));   // a stalled tab mustn't jump straight there
  const pt = PAPER_FORCED ?? paperTarget;
  const dp = pt - paper;
  paper = Math.abs(dp) < 1e-3 ? pt : paper + dp * (1 - Math.exp(-step / (PAPER_SECONDS / 3)));
  let moving = paper !== pt;

  if (stripOn()) {   // turning with the globe, every frame
    if (slots) {
      const k = 1 - Math.exp(-step / POLE_SECONDS);
      for (let i = 0; i < 3; i++) pole[i] += (slots.reduce((sum, c) => sum + c[i], 0) / SLOTS - pole[i]) * k;
    }
    return true;
  }
  const colorK = 1 - Math.exp(-step / FADE_SECONDS);
  for (let i = 0; i < MAX_STOPS; i++) {
    for (let c = 0; c < 3; c++) {
      const d = target.colors[i][c] - current.colors[i][c];
      current.colors[i][c] += d * colorK;
      if (Math.abs(d) > 1e-3) moving = true;
    }
  }
  const targetMix = target.count > 0 ? Math.min(1, target.intensity * 1.4) : 0;
  const dm = targetMix - current.mix;
  current.mix += dm * (1 - Math.exp(-step / MIX_SECONDS));
  if (Math.abs(dm) > 1e-3) moving = true;
  current.count = target.count;
  return moving;
}

// Fills the shader chunk's uniforms. The lamps' gradient: colours gamma-encoded sRGB 0..1, as MDR's
// shader takes them. The globe's slots and the pole: linear (the shader blends them in linear light).
// `paperOn`: whether this surface takes part in light mode (only where the page draws straight to
// the screen; see the page).
export function setRoomUniforms(u, paperOn = true) {
  u.paper.value = paperOn ? paper : 0;
  if (stripOn() && slots) {
    for (let j = 0; j < SLOTS; j++) u.stripLight.value[j].fromArray(slots[j]);
    u.stripPole.value.fromArray(pole);
    u.stripFace.value = face;
    u.stripDir.value = faceDir;
    u.stripOn.value = 1;
    u.roomMix.value = 1;
    return;
  }
  u.stripOn.value = 0;
  for (let i = 0; i < MAX_STOPS; i++) u.roomLight.value[i].fromArray(current.colors[i].map(linearToSrgb));
  u.roomCount.value = current.count;
  u.roomMix.value = current.mix;
}

// The uniforms the chunk below needs, for THREE (Vector3/Vector4 passed in, to keep this module
// free of the import).
export function roomUniforms({ Vector3, Vector4 }) {
  return {
    roomLight: { value: Array.from({ length: MAX_STOPS }, () => new Vector3()) },
    roomCount: { value: 0 }, roomMix: { value: 0 }, roomDrift: { value: 0 }, roomBox: { value: new Vector4(0, 0, 1, 1) },
    stripLight: { value: Array.from({ length: SLOTS }, () => new Vector3()) },
    stripPole: { value: new Vector3(1, 1, 1) },
    stripOn: { value: 0 }, stripFace: { value: 0 }, stripDir: { value: 1 },
    rightG: { value: new Vector3(1, 0, 0) },   // the camera's right, in the globe's own frame (the ink sets it)
    paper: { value: 0 },
  };
}

// Light mode's paper, gamma-encoded sRGB 0..1 (the page clears to it), and the ink: how dark, as a
// fraction of the room's colour at full brightness (squared first, which deepens its hue: a pale
// room's colour would otherwise come out as grey ink), so in a tinted room the ink takes its hue.
// White ink is #464646. INK_FULL: how bright a thing (as the eye sees it) already counts as full ink,
// so a strut is ink all over and a dim dot is about half-way.
export const PAPER_SRGB = [0.93, 0.93, 0.92];
const PAPER_LINEAR = PAPER_SRGB.map(srgbToLinear);
const INK = 0.06;
const INK_FULL = 0.8;

// The slots' colour at globe longitude theta: slot j centred at slot position j, each weighted by a
// cubic B-spline of its distance round the circle, so every colour blends over the two slots either
// side. Written out a slot at a time, every index fixed and no branch: looping over a uniform
// array by a changing index halved the kiosk Pi's frame rate.
const slotTerms = Array.from({ length: SLOTS }, (_, j) =>
  `x = abs(mod(at - ${j}.0 + ${SLOTS / 2}.0, ${SLOTS}.0) - ${SLOTS / 2}.0); a = max(0.0, 2.0 - x); b = max(0.0, 1.0 - x); c += stripLight[${j}] * (a * a * a - 4.0 * b * b * b);`).join('\n    ');

// The tint, as MDR's CRT shader (web/shaders/crt.frag.glsl, room_gradient and apply_room_tint)
// makes it: one stop per light across the screen, mostly left to right with a slight diagonal and
// a slow drift (across roomBox: the whole canvas); each lamp's colour as it reports it
// (ROOM_SATURATION below), at full brightness whatever the lamp's. In HYPERCHROMATIC the globe's
// slots instead: by longitude where the shader sets roomTheta (the struts and arrow), otherwise the
// face's colours across roomBox, right edge to right edge. Here the globe is white, so it multiplies
// a linear colour, before the output's colour space.
// In light mode (paper) the picture is redrawn as ink on paper: black becomes the paper, and a
// colour becomes that far (by its brightness, as the eye sees it) from the paper toward ink of the
// room's colour, so a lit strut is dark ink and a dim dot a pale one.
export const roomTintChunk = /* glsl */`
  #define ROOM_STOPS ${MAX_STOPS}
  #define SLOTS ${SLOTS}
  uniform vec3 roomLight[ROOM_STOPS];
  uniform float roomCount, roomMix, roomDrift;
  uniform vec4 roomBox;   // where the gradient runs, in drawing-buffer pixels: x, y (from the bottom), w, h
  uniform vec3 stripLight[SLOTS];   // linear; slot j centred at longitude (j + 0.5) of a slot
  uniform vec3 stripPole;           // linear; what the slots blend into at the poles
  uniform float stripOn, stripFace, stripDir;   // the longitude facing the eye; +1 or -1, which way is right
  uniform float paper;
  // Set by a shader that paints the slots onto the globe (see roomGlobeAt): a point's longitude in
  // the globe's own frame, and how near a pole it is (0 to 1). roomTheta 99: not set.
  float roomTheta = 99.0;
  float roomPoleK = 0.0;
  // Sets them for a point p in the globe's own frame, its y the spin axis.
  void roomGlobeAt(vec3 p) {
    float r = length(p);
    roomTheta = dot(p.xz, p.xz) < 1e-6 ? stripFace : atan(p.z, p.x);
    roomPoleK = smoothstep(0.93, 0.995, abs(p.y) / max(r, 1e-4));
  }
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
  vec3 slotColor(float theta) {
    float at = theta / ${(2 * Math.PI / SLOTS).toFixed(7)} - 0.5;
    vec3 c = vec3(0.0);
    float x, a, b;
    ${slotTerms}
    return c / 6.0;   // the B-spline's 1/6, once
  }
  // The slots' colour here, gamma-encoded as the lamps' gradient is, for the shared steps below: on
  // the globe at roomTheta, blending into the pole colour near the poles; elsewhere the face's
  // colours across the screen, t 0 its right edge and 1 its left.
  vec3 roomStrip(float t) {
    vec3 c;
    if (roomTheta > 90.0) c = slotColor(stripFace + stripDir * (1.5707963 - t * 3.1415927));
    else c = mix(slotColor(roomTheta), stripPole, roomPoleK);
    return pow(max(c, 0.0), vec3(1.0 / 2.2));
  }
  // The room's colour here as a linear multiplier (white when there's no room to show).
  vec3 roomColor() {
    if (roomMix <= 0.0) return vec3(1.0);
    vec2 uv = (gl_FragCoord.xy - roomBox.xy) / roomBox.zw;
    float diag = uv.x * 0.8 + (1.0 - uv.y) * 0.2;
    // the strip runs the other way, right to left, as the globe's face turns
    float back = (1.0 - uv.x) * 0.8 + (1.0 - uv.y) * 0.2;
    vec3 room = stripOn > 0.5 ? roomStrip(clamp(back, 0.0, 1.0)) : roomGradient(clamp(diag + roomDrift * roomMix, 0.0, 1.0));
    float hi = max(room.r, max(room.g, room.b));
    float lo = min(room.r, min(room.g, room.b));
    float range = hi - lo;
    // a white lamp has no hue worth stretching: it leaves the globe white. ROOM_SATURATION 0.0 keeps
    // the lamp's colour as reported (brightness-normalised only); 1.0 stretches it to full saturation
    // and pulls it toward the nearest primary, which flattened soft colours (pink came out red).
    const float ROOM_SATURATION = 0.0;
    vec3 asReported = room / max(hi, 0.001);
    vec3 stretched = pow((room - lo) / max(range, 0.001), vec3(3.0));
    vec3 pure = range < 0.004 ? vec3(1.0) : mix(asReported, stretched, ROOM_SATURATION);
    // sRGB to linear, near enough
    return mix(vec3(1.0), pow(pure, vec3(2.2)), roomMix);
  }
  vec3 roomTint(vec3 col) {
    vec3 tint = roomColor();
    vec3 dark = col * tint;
    if (paper <= 0.0) return dark;
    float seen = min(1.0, pow(clamp(max(col.r, max(col.g, col.b)), 0.0, 1.0), 1.0 / 2.2) / ${INK_FULL.toFixed(2)});
    vec3 light = mix(vec3(${PAPER_LINEAR.map((c) => c.toFixed(4)).join(', ')}), tint * tint * ${INK.toFixed(3)}, seen);
    return mix(dark, light, paper);
  }`;
