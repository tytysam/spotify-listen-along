// The lava lamp: metaballs drawn by one fragment shader on a full-screen triangle (WebGL2).
// Rendered at about half resolution and scaled up by CSS: the look is soft, so it costs a fraction of full size.

import type { Rgb } from "./colors";
import { advance, blobsAt, seedBlobs, type Pull } from "./sim";
import { COUNT_MAX } from "./settings";

export interface RenderSettings {
  speed: number;
  count: number;
  size: number;
  intensity: number;
  gooeyness: number;
  softness: number;
  interactive: boolean;
}

const VERT = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform int uCount;
uniform vec4 uBlobs[${COUNT_MAX}]; // x, y, radius (pixels), tone
uniform vec3 uColA;
uniform vec3 uColB;
uniform float uPow;   // falloff: lower = fields reach further = blobs merge from further apart
uniform float uSoft;  // edge width around the threshold
uniform float uAlpha;
out vec4 outColor;
void main() {
  vec2 p = gl_FragCoord.xy;
  float field = 0.0;
  float tone = 0.0;
  for (int i = 0; i < ${COUNT_MAX}; i++) {
    if (i >= uCount) break;
    vec4 b = uBlobs[i];
    vec2 d = p - b.xy;
    // 1.0 exactly at the blob's radius, whatever the falloff, so size and gooeyness stay independent.
    float v = pow((b.z * b.z) / max(dot(d, d), 1.0), uPow);
    field += v;
    tone += v * b.w;
  }
  float edge = smoothstep(1.0 - uSoft, 1.0 + uSoft, field);
  vec3 col = mix(uColA, uColB, clamp(tone / max(field, 1e-4), 0.0, 1.0));
  // A slightly brighter core where blobs pile up, like light through wax.
  col = mix(col, min(col * 1.1 + 0.05, 1.0), smoothstep(1.2, 3.0, field));
  float a = edge * uAlpha;
  outColor = vec4(col * a, a); // premultiplied
}`;

const RENDER_SCALE = 0.5;

export class LavaRenderer {
  private gl: WebGL2RenderingContext;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private seeds = seedBlobs(COUNT_MAX);
  private settings: RenderSettings | null = null;
  private clock = 0;
  private last = 0;
  private raf = 0;
  private colA: Rgb = [1, 0.66, 0];
  private colB: Rgb = [1, 0.82, 0.48];
  private targetA: Rgb = this.colA;
  private targetB: Rgb = this.colB;
  private pointer: { x: number; y: number } | null = null;
  private pull: Pull = { x: 0.5, y: 0.5, strength: 0 };
  /** A tap's pull: full strength at the tap, fading over a second or so. */
  private tap = 0;
  private ro: ResizeObserver;
  private blobData = new Float32Array(COUNT_MAX * 4);
  private program: WebGLProgram;
  private buffer: WebGLBuffer;
  private shaders: WebGLShader[] = [];

  /**
   * "unsupported" only when the browser has no WebGL2 at all. Anything else that goes wrong while setting up
   * (a lost context, a shader that won't compile) is "failed", and logged.
   */
  static create(canvas: HTMLCanvasElement): LavaRenderer | "unsupported" | "failed" {
    const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: "low-power" });
    if (!gl) return "unsupported";
    if (gl.isContextLost()) return "failed";
    try {
      return new LavaRenderer(canvas, gl);
    } catch (err) {
      console.error("[visualizer] couldn't start:", err);
      return "failed";
    }
  }

  private constructor(
    private canvas: HTMLCanvasElement,
    gl: WebGL2RenderingContext,
  ) {
    this.gl = gl;
    const program = (this.program = gl.createProgram());
    for (const [type, src] of [
      [gl.VERTEX_SHADER, VERT],
      [gl.FRAGMENT_SHADER, FRAG],
    ] as const) {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) ?? "shader");
      gl.attachShader(program, sh);
      this.shaders.push(sh);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "link");
    gl.useProgram(program);

    // One triangle that covers the screen.
    this.buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(program, "aPos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    for (const name of ["uRes", "uCount", "uBlobs", "uColA", "uColB", "uPow", "uSoft", "uAlpha"]) this.u[name] = gl.getUniformLocation(program, name);

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
    this.resize();
  }

  setSettings(s: RenderSettings) {
    this.settings = s;
  }

  /** New target colors; they blend in over about a second, or at once with `immediate`. */
  setColors(a: Rgb, b: Rgb, immediate = false) {
    this.targetA = a;
    this.targetB = b;
    if (immediate) {
      this.colA = a;
      this.colB = b;
    }
  }

  /** The mouse position (0..1, y down), or null when it leaves the window. */
  setPointer(p: { x: number; y: number } | null) {
    this.pointer = p;
    if (p) this.pull = { ...this.pull, x: p.x, y: p.y };
  }

  /** A tap: pull blobs toward it briefly. */
  pulse(x: number, y: number) {
    this.pull = { ...this.pull, x, y };
    this.tap = 1;
  }

  get running() {
    return this.raf !== 0;
  }

  start() {
    if (this.raf) return;
    this.last = performance.now();
    const loop = (now: number) => {
      const dt = (now - this.last) / 1000;
      this.last = now;
      this.step(dt);
      this.draw();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  /** Draws one frame without advancing time (reduced motion, or while stopped). */
  drawStill() {
    this.colA = this.targetA;
    this.colB = this.targetB;
    this.draw();
  }

  /**
   * Frees what this renderer made, but leaves the context itself alive: the canvas can be reused (React's StrictMode
   * mounts effects twice in development), and getContext() would hand back a context we'd killed.
   */
  destroy() {
    this.stop();
    this.ro.disconnect();
    const { gl } = this;
    gl.deleteBuffer(this.buffer);
    for (const sh of this.shaders) gl.deleteShader(sh);
    gl.deleteProgram(this.program);
  }

  private step(dt: number) {
    const s = this.settings;
    if (!s) return;
    this.clock = advance(this.clock, dt, s.speed);
    const ease = (rate: number) => 1 - Math.exp(-Math.min(dt, 0.1) * rate);
    const mix = (from: Rgb, to: Rgb): Rgb => from.map((v, i) => v + (to[i]! - v) * ease(2.5)) as Rgb;
    this.colA = mix(this.colA, this.targetA);
    this.colB = mix(this.colB, this.targetB);
    this.tap = Math.max(0, this.tap - dt * 0.8);
    const target = s.interactive ? Math.max(this.pointer ? 1 : 0, this.tap) : 0;
    this.pull.strength += (target - this.pull.strength) * ease(3);
  }

  private resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr * RENDER_SCALE));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr * RENDER_SCALE));
    if (this.canvas.width === w && this.canvas.height === h) return;
    this.canvas.width = w;
    this.canvas.height = h;
    this.gl.viewport(0, 0, w, h);
    if (!this.raf) this.draw();
  }

  private draw() {
    const s = this.settings;
    const { gl, canvas, u } = this;
    if (!s) return;
    const w = canvas.width;
    const h = canvas.height;
    const unit = Math.min(w, h);
    const blobs = blobsAt(this.seeds, this.clock, s.count, s.size, s.interactive ? this.pull : undefined);
    blobs.forEach((b, i) => {
      this.blobData.set([b.x * w, (1 - b.y) * h, b.r * unit, b.tone], i * 4); // GL's y is up
    });
    gl.uniform2f(u.uRes!, w, h);
    gl.uniform1i(u.uCount!, blobs.length);
    gl.uniform4fv(u.uBlobs!, this.blobData);
    gl.uniform3fv(u.uColA!, this.colA);
    gl.uniform3fv(u.uColB!, this.colB);
    gl.uniform1f(u.uPow!, 1.6 - s.gooeyness * 0.9);
    gl.uniform1f(u.uSoft!, 0.03 + s.softness * 0.55);
    gl.uniform1f(u.uAlpha!, 0.06 + s.intensity * 0.84);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
