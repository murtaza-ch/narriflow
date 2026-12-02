"use client";

import { type RefObject, useEffect, useRef } from "react";
import "./mesh-gradient.css";

/*
 * A small WebGL mesh gradient after the one on melius.com (measured in
 * `.scratch/landing-v6/research/melius-footer-spec.md`, "Gradient and grain"),
 * itself in the line of Stripe's MiniGL gradient. A plane of triangles covers
 * the canvas; each vertex is lifted by 3D simplex noise and coloured by
 * stacking noise-driven colour layers over the first colour. The fragment
 * shader only paints the blended vertex colour, so the colour fields drift and
 * fold as the plane moves.
 */

const VERTEX = `
precision highp float;
attribute vec3 position;
attribute vec2 uvNorm;
uniform vec2 resolution;
uniform float time;
uniform float seed;
uniform vec3 baseColor;
uniform vec3 layerColor[3];
uniform float layerCount;
uniform float density;
varying vec3 vColor;

// 3D simplex noise (Ashima Arts, MIT).
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }
float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(i.z + vec4(0.0, i1.z, i2.z, 1.0)) + i.y + vec4(0.0, i1.y, i2.y, 1.0)) + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x;
  p1 *= norm.y;
  p2 *= norm.z;
  p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}

void main() {
  float t = time * 0.000005;
  vec2 noiseCoord = resolution * uvNorm * vec2(0.00014, 0.00029) * density;

  // Vertex lift: amplitude 320 px, frequency (3, 4), speed 10, flow 3. Strongest mid-height, never downward.
  float lift = snoise(vec3(noiseCoord.x * 3.0 + t * 3.0, noiseCoord.y * 4.0, t * 10.0 + seed)) * 320.0;
  lift *= 1.0 - pow(abs(uvNorm.y), 2.0);
  lift = max(0.0, lift);
  // The tilt stretches the plane to twice the canvas height, so the lifted plane always covers it.
  float tilt = resolution.y / 2.0 * uvNorm.y;
  vec3 pos = vec3(position.x, position.y + tilt + lift, position.z);

  vec3 color = baseColor;
  for (int k = 0; k < 3; k++) {
    if (float(k) >= layerCount) break;
    float i = float(k + 1);
    float n = snoise(vec3(
      noiseCoord.x * (2.0 + i / 4.0) + t * (6.5 + 0.3 * i),
      noiseCoord.y * (3.0 + i / 4.0),
      t * (11.0 + 0.3 * i) + seed + 10.0 * i
    )) / 2.0 + 0.5;
    float amount = pow(smoothstep(0.1, 0.63 + 0.07 * i, n), 4.0);
    color = mix(color, layerColor[k], amount);
  }
  vColor = color;
  gl_Position = vec4(pos.x / (resolution.x / 2.0), pos.y / (resolution.y / 2.0), 0.0, 1.0);
}
`;

const FRAGMENT = `
precision highp float;
varying vec3 vColor;
void main() {
  gl_FragColor = vec4(vColor, 1.0);
}
`;

/** Starting shader clock (ms), as on the reference. */
const START_TIME = 1253106;
/** Longest frame step before the speed multiplier (ms). */
const MAX_STEP = 1000 / 15;

function rgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.replace("#", ""), 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.warn(JSON.stringify({ level: "warn", message: "mesh gradient shader failed", log: gl.getShaderInfoLog(shader) }));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export type MeshGradientProps = {
  /** Two to four hex colours; the first is the base, the rest are layered over it. */
  colors: readonly string[];
  /** Animates while true; otherwise holds the current frame (one frame is always drawn). */
  playing: boolean;
  /** Clock multiplier, read every frame (1 = the reference's resting speed). */
  speed?: RefObject<number>;
  /** Spatial frequency multiplier: above 1 packs more colour patches into the same width. */
  density?: number;
  className?: string;
};

/**
 * Fills its positioned parent with the gradient. Draws one frame as soon as it
 * mounts (fading in over 300 ms), then animates while `playing`. Without
 * WebGL it draws nothing, so whatever sits behind it shows instead.
 */
export function MeshGradient({ colors, playing, speed, density = 1, className }: MeshGradientProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const playingRef = useRef(playing);
  const controlRef = useRef<{ wake(): void } | null>(null);
  playingRef.current = playing;
  const colorKey = colors.join(",");

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext("webgl", { alpha: true, antialias: true, premultipliedAlpha: true });
    if (!gl) return;
    const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX);
    const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
    if (!vertex || !fragment) return;
    const program = gl.createProgram();
    if (!program) return;
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
    // biome-ignore lint/correctness/useHookAtTopLevel: WebGL's useProgram, not a React hook.
    gl.useProgram(program);

    const palette = colorKey.split(",").map(rgb);
    const where = (name: string) => gl.getUniformLocation(program, name);
    gl.uniform3fv(where("baseColor"), palette[0] ?? [0, 0, 0]);
    const layers = palette.slice(1, 4);
    const flat = new Float32Array(9);
    for (const [index, color] of layers.entries()) flat.set(color, index * 3);
    gl.uniform3fv(where("layerColor"), flat);
    gl.uniform1f(where("layerCount"), layers.length);
    gl.uniform1f(where("seed"), Math.random() * 100);
    gl.uniform1f(where("density"), density);
    const uResolution = where("resolution");
    const uTime = where("time");

    const positionBuffer = gl.createBuffer();
    const uvBuffer = gl.createBuffer();
    const indexBuffer = gl.createBuffer();
    const aPosition = gl.getAttribLocation(program, "position");
    const aUv = gl.getAttribLocation(program, "uvNorm");
    const wideIndex = gl.getExtension("OES_element_index_uint");
    let indexCount = 0;
    let indexType: number = gl.UNSIGNED_SHORT;

    const build = (width: number, height: number) => {
      // Segment density from the reference: 0.06 across and 0.16 down per CSS pixel.
      let columns = Math.max(1, Math.ceil(width * 0.06));
      let rows = Math.max(1, Math.ceil(height * 0.16));
      if (!wideIndex) {
        while ((columns + 1) * (rows + 1) > 65535) {
          columns = Math.ceil(columns / 2);
          rows = Math.ceil(rows / 2);
        }
      }
      const positions = new Float32Array((columns + 1) * (rows + 1) * 3);
      const uvs = new Float32Array((columns + 1) * (rows + 1) * 2);
      for (let y = 0; y <= rows; y++) {
        for (let x = 0; x <= columns; x++) {
          const i = y * (columns + 1) + x;
          const u = x / columns;
          const v = 1 - y / rows;
          positions[i * 3] = (u - 0.5) * width;
          positions[i * 3 + 1] = (v - 0.5) * height;
          uvs[i * 2] = u * 2 - 1;
          uvs[i * 2 + 1] = v * 2 - 1;
        }
      }
      const wide = (columns + 1) * (rows + 1) > 65535;
      const indices = wide ? new Uint32Array(columns * rows * 6) : new Uint16Array(columns * rows * 6);
      let n = 0;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < columns; x++) {
          const a = y * (columns + 1) + x;
          const b = a + 1;
          const c = a + columns + 1;
          const d = c + 1;
          indices[n++] = a;
          indices[n++] = c;
          indices[n++] = b;
          indices[n++] = b;
          indices[n++] = c;
          indices[n++] = d;
        }
      }
      indexCount = n;
      indexType = wide ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
      gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(aPosition);
      gl.vertexAttribPointer(aPosition, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(aUv);
      gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    };

    let clock = START_TIME;
    const draw = () => {
      gl.uniform1f(uTime, clock);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (indexCount) gl.drawElements(gl.TRIANGLES, indexCount, indexType, 0);
    };

    const fit = () => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(uResolution, width, height);
      build(width, height);
      draw();
    };

    let frame = 0;
    let last = 0;
    let skip = false;
    const tick = (now: number) => {
      frame = 0;
      if (!playingRef.current) {
        last = 0;
        return;
      }
      if (last) clock += Math.min(now - last, MAX_STEP) * (speed?.current ?? 1);
      last = now;
      // Paints every other frame, as the reference does; the clock still advances every frame.
      skip = !skip;
      if (!skip) draw();
      frame = requestAnimationFrame(tick);
    };
    const wake = () => {
      if (!frame && playingRef.current) frame = requestAnimationFrame(tick);
    };
    controlRef.current = { wake };

    fit();
    canvas.dataset.ready = "";
    const resize = new ResizeObserver(fit);
    resize.observe(canvas);
    wake();

    return () => {
      controlRef.current = null;
      cancelAnimationFrame(frame);
      resize.disconnect();
      gl.deleteBuffer(positionBuffer);
      gl.deleteBuffer(uvBuffer);
      gl.deleteBuffer(indexBuffer);
      gl.deleteProgram(program);
      gl.deleteShader(vertex);
      gl.deleteShader(fragment);
      delete canvas.dataset.ready;
    };
  }, [colorKey, speed, density]);

  useEffect(() => {
    if (playing) controlRef.current?.wake();
  }, [playing]);

  return <canvas ref={canvasRef} className={className ? `lp-mesh ${className}` : "lp-mesh"} />;
}

/** Film grain over a gradient (192 px tile, overlay at 0.3, stepping five times every 3 s while page motion is on). */
export function Grain() {
  return <span className="lp-grain lp-loop" aria-hidden="true" />;
}
