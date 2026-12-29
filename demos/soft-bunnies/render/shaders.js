// All shaders, in GLSL. The light, the materials and the grading of the picture are the ones of the path tracer of the desktop
// window (native/studio.py, native/render/post.cu); what it finds with rays is estimated here with a few pictures.

import { FAR, NEAR } from "../camera.js";

export const SPHERES = 12, MOST_BODIES = 16, LIGHTS = 24;  // stand-ins per body; directions in which the lamp is sampled

const COMMON = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler3D;
#define SPHERES ${SPHERES}
layout(std140) uniform Frame {
  mat4 viewProjection, lampProjection;
  vec4 eye;                    // and the number of bodies
  vec4 lamp, rim, top;         // directions towards the three lights; lamp: and the tangent of its angular radius
  vec4 volumeLo, volumeSize;   // where light is known in space; volumeLo: and how many spheres one stands for
  vec4 canvas;                 // size in pixels, exposure, strength of the light
  vec4 detail;                 // taps for a shadow, steps through a body, size and levels of the lamp map
  vec4 colours[${MOST_BODIES}];
  vec4 spheres[${MOST_BODIES * SPHERES}];  // centre, radius
};
uniform sampler3D skyVolume;     // baked: how much of the sky a point sees, and from where
uniform sampler3D lampVolume;    // how much of the lamp it sees between the walls
uniform sampler2D lampMap;       // from the lamp: light behind the bodies, height of the first one
uniform sampler2D heightMap;     // the same height times how much is covered, and how much is covered
uniform sampler2D exitDepth;     // from the camera: where the view leaves the first body
uniform sampler2D behind;        // the picture without the first body
uniform sampler2D image, image2;

const float NEAR = ${NEAR.toFixed(2)}, FAR = ${FAR.toFixed(2)}, PI = 3.14159265;
// The three lights as radiance, and what a surface facing them reflects of it when it is white
const vec3 LAMP = vec3(46.0, 42.3, 37.7), RIM = vec3(3.7, 4.4, 5.0), TOP = vec3(3.0, 2.85, 2.7);
const vec3 LAMP_ON = 0.0607 * LAMP, RIM_ON = 0.075 * RIM, TOP_ON = 0.106 * TOP;
const vec3 DOME = vec3(0.93, 0.97, 1.06);
const vec3 SKY = 0.185 * DOME;               // mean of the dome
const vec3 BACKDROP = vec3(0.02, 0.025, 0.034);
const float LAMP_MAP_WIDTH = 9.0;            // in the world

vec3 inVolume(vec3 p) { return (p - volumeLo.xyz) / volumeSize.xyz; }
float lampAt(vec3 p) { return textureLod(lampVolume, inVolume(p).xzy, 0.0).x; }

// Mean of the sky seen from p, and its direction
vec4 skyAt(vec3 p) {
  vec4 s = textureLod(skyVolume, inVolume(p), 0.0);
  return vec4(s.x, s.yzw - 0.50196);
}
// The part of a light in the sky that is not behind walls
float seen(vec4 sky, vec3 direction) { return clamp(sky.x + 3.0 * dot(sky.yzw, direction), 0.0, 1.0); }

// Shadow of the bodies on a surface that gets light of the sky around n; and the colour that they give to it instead
vec4 bodyShade(vec3 p, vec3 n, int own) {
  float open = 1.0, larger = 1.25 * sqrt(volumeLo.w);
  vec3 glow = vec3(0);
  for (int b = 0; b < int(eye.w); b++) {
    vec3 far = spheres[b * SPHERES].xyz - p;  // the first sphere is in the middle
    float near = 1.0 - smoothstep(0.9, 1.7, dot(far, far)), sum = 0.0;
    if (b == own || near <= 0.0) continue;
    for (int k = b * SPHERES; k < (b + 1) * SPHERES; k += int(volumeLo.w)) {
      vec3 d = spheres[k].xyz - p;
      float q = dot(d, d), r = spheres[k].w * larger;
      float o = max(dot(n, d) / sqrt(q) + 0.15, 0.0) * r * r / max(q, r * r) * max(1.0 - q / (25.0 * r * r), 0.0) * near;
      open *= 1.0 - 0.75 * o;
      sum += o;
    }
    glow += sum * colours[b].rgb;
  }
  return vec4(glow, open);
}

// In the picture of the lamp: place, and height towards the lamp
vec3 inLampMap(vec3 p) { return vec3(0.5 + 0.5 * (lampProjection * vec4(p, 1)).xy, dot(p, lamp.xyz)); }

// ------------------------------------------------------------ the jelly
const float DEPTH = 0.30;      // where the colour is the one of the body
const float SCATTER = 1.8;     // per length
const float KEPT = 0.6;        // mean cosine: scattering changes the direction only a little
const float IOR = 1.4;

vec3 absorption(int body) { return log(colours[body].rgb) / -DEPTH; }
float phase(float c, float g) { float d = 1.0 + g * g - 2.0 * g * c; return (1.0 - g * g) / (4.0 * PI * d * sqrt(d)); }
float fresnel(float c, float f0) { return f0 + (1.0 - f0) * pow(1.0 - clamp(c, 0.0, 1.0), 5.0); }
`;

const WHOLE = `${COMMON}
void main() { gl_Position = vec4(gl_VertexID == 1 ? 3 : -1, gl_VertexID == 2 ? 3 : -1, 0, 1); }`;

// Fine surfaces that follow the tetrahedra, as surface.py does: Phong Deformation (James 2020), the mean of the linear embedding
// and of the extrapolation from deformation gradients averaged at the vertices.
const SKIN = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
layout(location = 0) in vec3 reach;     // see skin.js
layout(location = 1) in vec3 restNormal;
layout(location = 2) in uvec4 corners;  // of the tet, among the vertices of all bodies
layout(location = 3) in vec4 weights;
layout(location = 4) in float body;
uniform sampler2D shape;                // three texels per vertex: component of the place, row of the gradient
out vec4 place;
out vec3 normal;
void main() {
  vec4 rows[3] = vec4[3](vec4(0), vec4(0), vec4(0));
  vec4 w = weights / dot(weights, vec4(1));
  int width = textureSize(shape, 0).x;
  for (int j = 0; j < 4; j++) {
    int at = 3 * int(corners[j]);
    for (int r = 0; r < 3; r++) rows[r] += w[j] * texelFetch(shape, ivec2((at + r) % width, (at + r) / width), 0);
  }
  vec4 q = vec4(1, 0.5 * reach);
  place = vec4(dot(rows[0], q), dot(rows[1], q), dot(rows[2], q), body);
  // Normals turn with the cofactors of the gradient, so no triangles are needed here
  vec3 n = vec3(dot(cross(rows[1].yzw, rows[2].yzw), restNormal), dot(cross(rows[2].yzw, rows[0].yzw), restNormal),
    dot(cross(rows[0].yzw, rows[1].yzw), restNormal));
  normal = n / max(length(n), 1e-20);
  gl_Position = vec4(0);
}`;

const NOTHING = `#version 300 es
precision mediump float;
void main() {}`;

const BODY = `${COMMON}
layout(location = 0) in vec4 place;
layout(location = 1) in vec3 normal;
out vec4 p;
out vec3 n;
void main() {
  p = place;
  n = normal;
  gl_Position = viewProjection * vec4(place.xyz, 1);
}`;

// ------------------------------------------------------------ the lamp between the walls
const WALLS = `#version 300 es
layout(location = 0) in vec3 place;
uniform mat4 projection;
void main() { gl_Position = projection * vec4(place, 1); }`;

// One layer of the volume, at one height: the part of the lamp that is not behind a wall
const LAMP_LAYER = `${COMMON}
precision highp sampler2DArrayShadow;
uniform sampler2DArrayShadow walls;
uniform mat4 projections[${LIGHTS}];
uniform vec3 cell;  // size of the layer in points, and the height of this one from 0 to 1
out vec4 result;
void main() {
  vec4 p = vec4(volumeLo.xyz + volumeSize.xyz * vec3(gl_FragCoord.x / cell.x, cell.z, gl_FragCoord.y / cell.y), 1);
  float sum = 0.0;
  for (int k = 0; k < ${LIGHTS}; k++) {
    vec3 q = 0.5 + 0.5 * (projections[k] * p).xyz;
    sum += texture(walls, vec4(q.xy, k, q.z + 0.005));  // points just inside a wall belong to its dark side, if that is near
  }
  result = vec4(sum / float(${LIGHTS}));
}`;

// ------------------------------------------------------------ the bodies from the lamp
// First optical depth, by adding the surfaces with a sign, and the greatest height, by blending with a maximum. Then a chain of
// smaller, softer pictures, for soft shadows and for the light inside the bodies.
const FROM_LAMP = `${COMMON}
layout(location = 0) in vec4 place;
out vec3 height;
void main() {
  float h = dot(place.xyz, lamp.xyz);
  height = vec3(h, h - dot(spheres[int(place.w) * SPHERES].xyz, lamp.xyz), place.w);  // the second is a small number
  gl_Position = vec4((lampProjection * vec4(place.xyz, 1)).xy, 0, 1);
}`;
const OPTICAL_DEPTH = `${COMMON}
in vec3 height;
out vec4 result;
void main() {
  vec3 s = absorption(int(height.z + 0.5)) + SCATTER * (1.0 - KEPT) * 0.7;
  result = vec4(s * (gl_FrontFacing ? height.y : -height.y), height.x);
}`;
const TRANSMITTANCE = `${COMMON}
layout(location = 0) out vec4 result;
layout(location = 1) out vec4 height;
void main() {
  vec4 s = texelFetch(image, ivec2(gl_FragCoord.xy), 0);
  result = vec4(exp(-max(s.rgb, vec3(0))), s.a);
  height = s.a > -19.0 ? vec4(s.a, 1, 0, 1) : vec4(0, 0, 0, 1);
}`;
const HALVE = `${COMMON}
layout(location = 0) out vec4 result;
layout(location = 1) out vec4 height;
void main() {
  vec2 texel = 1.0 / vec2(textureSize(image, 0)), c = gl_FragCoord.xy * 2.0 * texel;
  result = textureLod(image, c, 0.0) * 0.25;
  height = textureLod(image2, c, 0.0) * 0.25;
  for (int k = 0; k < 4; k++) {
    vec2 at = c + 1.4 * vec2((k & 1) * 2 - 1, (k >> 1) * 2 - 1) * texel;
    result += textureLod(image, at, 0.0) * 0.1875;
    height += textureLod(image2, at, 0.0) * 0.1875;
  }
  result.a = -20.0;  // the greatest height
  for (int k = 0; k < 4; k++) result.a = max(result.a, texelFetch(image, ivec2(gl_FragCoord.xy) * 2 + ivec2(k & 1, k >> 1), 0).a);
}`;

// ------------------------------------------------------------ the arena and the floor around it
const ARENA = `${COMMON}
layout(location = 0) in vec3 place;
layout(location = 1) in vec3 normal;
out vec3 p;
out vec3 n;
void main() {
  p = place;
  n = normal;
  gl_Position = viewProjection * vec4(place, 1);
}`;
const STONE = `${COMMON}
in vec3 p;
in vec3 n;
out vec4 result;

// Shadows get softer with the distance to the body that throws them, and take its colour.
vec3 lampThroughBodies(vec3 at) {
  vec3 q = inLampMap(at);
  if (any(greaterThan(abs(q.xy - 0.5), vec2(0.499)))) return vec3(1);
  // Mean height of the bodies: under one its own, beside it of those around
  vec2 over = textureLod(heightMap, q.xy, detail.w - 4.0).xy, around = textureLod(heightMap, q.xy, detail.w - 2.0).xy;
  if (around.y < 1e-3) return vec3(1);
  float above = mix(around.x / around.y, over.x / max(over.y, 1e-3), smoothstep(0.0, 0.6, over.y)) - q.z;
  float radius = clamp(above, 0.03, 2.0) * lamp.w / LAMP_MAP_WIDTH;  // of the half shadow, as part of the map
  float level = clamp(log2(radius * detail.z) - 1.5, 0.0, detail.w - 1.0);
  vec3 sum = vec3(0);
  for (int k = 0; k < int(detail.x); k++) {  // a few more places hide the squares of the small pictures
    float a = 2.399963 * float(k);
    sum += textureLod(lampMap, q.xy + 0.6 * radius * sqrt((float(k) + 0.5) / detail.x) * vec2(cos(a), sin(a)), level).rgb;
  }
  return mix(vec3(1), sum / detail.x, smoothstep(0.0, 0.05, above) * smoothstep(1e-3, 0.02, around.y));
}

void main() {
  vec3 v = normalize(eye.xyz - p), m = normalize(n), flat_ = cross(dFdx(p), dFdy(p));
  if (dot(m, flat_) * dot(v, flat_) < 0.0) m = -m;  // some parts of the mesh are open and have their front inside
  bool ground = p.y < 1e-3;
  vec3 at = p + 0.06 * m, albedo = ground ? vec3(0.06, 0.066, 0.08) : vec3(0.11, 0.115, 0.14);
  vec4 sky = skyAt(at), shade = bodyShade(p, m, -1);
  float open = max(sky.x + 2.0 * dot(sky.yzw, m), 0.0), lit = lampAt(at);
  vec3 direct = lit * lampThroughBodies(p);
  vec3 light = 0.9 * max(dot(m, lamp.xyz), 0.0) * direct * LAMP_ON;
  vec3 soft = open * SKY + max(dot(m, rim.xyz), 0.0) * seen(sky, rim.xyz) * RIM_ON + max(dot(m, top.xyz), 0.0) * seen(sky, top.xyz) * TOP_ON;
  light += shade.a * (soft + max(1.0 - open, 0.0) * vec3(0.17, 0.165, 0.165));     // the last: from the stone around
  light += 0.30 * shade.rgb * (0.25 + lit);                                        // what the bodies pass on
  // A weak shine
  float a = ground ? 0.20 : 0.27, c = dot(m, normalize(v + lamp.xyz)), t = c * c * (a * a - 1.0) + 1.0, f = fresnel(dot(m, v), 0.04);
  vec3 shine = f * (0.8 * open * shade.a * SKY + (ground ? 0.16 : 0.28) * direct * LAMP_ON * a * a / (t * t) * smoothstep(0.0, 0.3, dot(m, lamp.xyz)));
  float fade = smoothstep(7.0, 22.0, length(p.xz)) * float(ground);
  result = vec4(mix((albedo * light + shine) * canvas.w, BACKDROP, fade), 1);
}`;

// ------------------------------------------------------------ the bodies as the camera sees them
// What is behind the first body on the way of the view is drawn before (FAR), so that the first one can show it, bent and coloured.
const JELLY = `${COMMON}
in vec4 p;
in vec3 n;
out vec4 result;

float distanceOf(float depth) { return NEAR * FAR / (FAR - depth * (FAR - NEAR)); }

// How far the view goes through the body whose front it meets at this place. At the edge of a surface the pixel can belong to
// another one, then a neighbour knows.
float thickness() {
  float here = distanceOf(gl_FragCoord.z), best = 1e9;
  ivec2 most = textureSize(exitDepth, 0) - 1;
  for (int k = 0; k < 5; k++) {
    ivec2 q = ivec2(gl_FragCoord.xy) + (k == 0 ? ivec2(0) : k < 3 ? ivec2(2 * k - 3, 0) : ivec2(0, 2 * k - 7));
    float d = distanceOf(texelFetch(exitDepth, clamp(q, ivec2(0), most), 0).x) - here;
    if (d > 1e-3 && d < best) {
      best = d;
      if (k == 0) break;
    }
  }
  return best > 1.6 ? 0.1 : min(best, 1.4);
}

// Light of the lamp that reaches a point inside a body
vec3 lampInside(vec3 at, vec3 sigma) {
  vec3 q = inLampMap(at);
  float way = any(greaterThan(abs(q.xy - 0.5), vec2(0.49))) ? 0.25 : max(textureLod(lampMap, q.xy, 1.0).a - q.z, 0.0);
  return lampAt(at) * exp(-(sigma + 0.5) * way * 0.8);  // refraction shortens it
}

// Light that comes out of a body where the view goes from 'from' along t: what is behind it, absorbed, and what is scattered
// inside on the way. focus: a round body gathers the light of the lamp on its far side.
vec3 through(vec3 from, vec3 t, float way, int body, vec3 back, vec4 shade, float focus, int steps) {
  vec3 sigma = absorption(body), light = vec3(0), left = vec3(1), colour = colours[body].rgb;
  float len = way / float(steps), c = dot(t, lamp.xyz);
  float once = phase(c, KEPT), often = phase(c, 0.15);  // scattered several times it has almost no direction
  for (int k = 0; k < steps; k++) {
    vec3 at = from + t * len * (float(k) + 0.5);
    vec4 sky = skyAt(at);
    vec3 half_ = exp(-(sigma + SCATTER * 0.75) * len * 0.5);  // most of what is scattered does not get to the eye
    left *= half_;
    vec3 around = SKY * (sky.x + 0.25) + 0.5 * (RIM_ON * seen(sky, rim.xyz) + TOP_ON * seen(sky, top.xyz));
    vec3 lampHere = lampInside(at, sigma) * LAMP_ON * PI * (once + 0.8 * often) * focus;
    light += left * len * 0.85 * SCATTER * (lampHere * colour * 1.15 + colour * around * shade.a + 0.08 * shade.rgb * colour);
    left *= half_;
  }
  return light * canvas.w + left * back;
}

// A bright rectangle around 'centre', of this half size in tangents, with soft borders
float window(vec3 d, vec3 centre, vec2 size) {
  float z = dot(d, centre);
  if (z <= 0.0) return 0.0;
  vec3 u = normalize(cross(vec3(0, 1, 0), centre));
  vec2 q = abs(vec2(dot(d, u), dot(d, cross(centre, u)))) / (z * size);
  return smoothstep(1.0, 0.88, max(q.x, q.y));
}

// The studio in direction d
vec3 environment(vec3 d) {
  float up = d.y < 0.5 ? mix(0.12, 0.19, clamp((d.y - 0.05) / 0.45, 0.0, 1.0)) : mix(0.19, 0.22, 2.0 * d.y - 1.0);
  return up * DOME + LAMP * window(d, lamp.xyz, vec2(0.268, 0.2126)) + RIM * window(d, rim.xyz, vec2(0.194, 0.577))
    + TOP * window(d, top.xyz, vec2(0.577, 0.194));
}

vec3 reflection(vec3 m, vec3 v, float f) {
  vec3 r = reflect(-v, m);
  float open = seen(skyAt(p.xyz + 0.05 * m), r);
  vec3 stone = vec3(0.13, 0.125, 0.125);
  return f * canvas.w * mix(stone, environment(r), smoothstep(-0.05, 0.1, r.y) * smoothstep(0.05, 0.45, open));
}

void main() {
  int body = int(p.w + 0.5);
  vec3 m = normalize(n), v = normalize(eye.xyz - p.xyz);
  float c = dot(m, v);
#ifdef FAR_SIDE
  // Only what lies behind the point where the view leaves the first body
  if (distanceOf(gl_FragCoord.z) < distanceOf(texelFetch(exitDepth, ivec2(gl_FragCoord.xy), 0).x) + 0.004) discard;
  vec4 shade = bodyShade(p.xyz, m, body);
  vec3 light = through(p.xyz, -m, 0.4, body, 0.1 * vec3(canvas.w), shade, 1.0, 1);
#else
  float way = thickness();
  vec3 t = refract(-v, m, 1.0 / IOR);
  vec4 leaves = viewProjection * vec4(p.xyz + t * way, 1);
  vec3 back = textureLod(behind, 0.5 + 0.5 * leaves.xy / leaves.w, 0.0).rgb;
  vec4 shade = bodyShade(p.xyz, m, body);
  vec3 light = through(p.xyz, t, way, body, back, shade, 1.0 + 1.3 * smoothstep(-0.1, 0.9, -dot(m, lamp.xyz)), int(detail.y));
#endif
  float f = fresnel(c, 0.028);
  result = vec4(min((1.0 - f) * light + reflection(m, v, f), vec3(8)), 1);
}`;

// ------------------------------------------------------------ grading, from the size of the drawing to the size of the page
const FINISH = `${COMMON}
out vec4 result;

// AgX (Troy Sobotka), polynomial fit by Benjamin Wrensch (MIT), with a little more contrast and saturation
vec3 agx(vec3 c) {
  c = mat3(0.842479062253094, 0.0423282422610123, 0.0423756549057051, 0.0784335999999992, 0.878468636469772, 0.0784336,
    0.0792237451477643, 0.0791661274605434, 0.879142973793104) * c;
  vec3 x = clamp((log2(max(c, vec3(1e-10))) + 12.47393) / 16.499999, 0.0, 1.0), y = x * x, z = y * y;
  c = 15.5 * z * y - 40.14 * z * x + 31.96 * z - 6.868 * y * x + 0.4298 * y + 0.1191 * x - 0.00232;
  c = pow(max(c, vec3(0)), vec3(1.5));
  c = mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, 1.35);
  return mat3(1.19687900512017, -0.0528968517574562, -0.0529716355144438, -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
    -0.0990297440797205, -0.0989611768448433, 1.15107367264116) * c;
}

void main() {
  vec2 uv = gl_FragCoord.xy / canvas.xy, e = 2.0 * uv - 1.0;
  vec3 c = textureLod(image, uv, 0.0).rgb * canvas.z * (1.0 - 0.175 * dot(e * e, vec2(0.7, 0.5)));
  float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;  // against bands
  result = vec4(agx(c) + noise / 255.0, 1);
}`;

/** name: [vertex shader, fragment shader] */
export const PROGRAMS = {
  skin: [SKIN, NOTHING], walls: [WALLS, NOTHING], lampLayer: [WHOLE, LAMP_LAYER],
  opticalDepth: [FROM_LAMP, OPTICAL_DEPTH], transmittance: [WHOLE, TRANSMITTANCE], halve: [WHOLE, HALVE],
  exit: [BODY, NOTHING], arena: [ARENA, STONE], farBody: [BODY, JELLY.replace("precision highp float;", "precision highp float;\n#define FAR_SIDE")],
  nearBody: [BODY, JELLY], finish: [WHOLE, FINISH],
};
export const OUTPUTS = { skin: ["place", "normal"] };  // that transform feedback keeps
