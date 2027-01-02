// 手描き風の描き方。平らな色で塗り、物の境目に黒い線を引く。
import * as THREE from "three";

// 影は1段だけ。細かい陰は付けない
const ramp = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255]), 2, 1);
ramp.minFilter = ramp.magFilter = THREE.NearestFilter;
ramp.needsUpdate = true;
export const flat = (o) => {
  const { roughness, metalness, ...rest } = o;
  return new THREE.MeshToonMaterial({ ...rest, gradientMap: ramp });
};

const VERT = "varying vec2 v; void main(){ v = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";
// 奥行き（tD）は highp で読む。粗く読む端末では、平らな面にも線が出てしまう。
const INKFRAG = `
varying vec2 v; uniform sampler2D tC, tN; uniform highp sampler2D tD; uniform vec2 px; uniform float near, far, dpr, boil;
float z(vec2 p){ float d = texture2D(tD, p).x; return near * far / (far - d * (far - near)); }
vec3 n(vec2 p){ vec4 q = texture2D(tN, p); return q.a < 0.5 ? vec3(0.0) : q.xyz * 2.0 - 1.0; }
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y); }
float edge(vec2 p, float w){
  vec2 a = px * w; float c = z(p);
  float l = z(p - vec2(a.x,0.)), r = z(p + vec2(a.x,0.)), u = z(p + vec2(0.,a.y)), d = z(p - vec2(0.,a.y));
  float lap = max(abs(l + r - 2.0*c), abs(u + d - 2.0*c)) / min(c, min(min(l,r),min(u,d)));
  vec3 nc = n(p);
  float nd = max(max(distance(nc, n(p - vec2(a.x,0.))), distance(nc, n(p + vec2(a.x,0.)))), max(distance(nc, n(p + vec2(0.,a.y))), distance(nc, n(p - vec2(0.,a.y)))));
  return max(smoothstep(0.02, 0.05, lap), smoothstep(0.55, 0.95, nd));
}
void main(){
  vec4 c = texture2D(tC, v);
  vec3 rgb = c.a > 0.0 ? c.rgb / c.a : vec3(0.0);
  rgb = mix(rgb * 12.92, 1.055 * pow(max(rgb, 0.0), vec3(1.0/2.4)) - 0.055, step(0.0031308, rgb));
  vec2 s = gl_FragCoord.xy / dpr;
  vec2 wob = (vec2(noise(s / 26.0 + boil * 7.3), noise(s / 26.0 + 40.0 + boil * 3.1)) - 0.5) * 2.6 * dpr * px;
  float pen = 0.75 + 0.7 * noise(s / 38.0 + 9.0);
  vec2 p = v + wob; float dist = min(z(p), min(z(p + px * 2.0 * dpr), z(p - px * 2.0 * dpr)));
  float w = mix(1.25, 0.6, smoothstep(9.0, 42.0, dist)) * pen * dpr;
  float e = 0.0; vec2 h = px * 0.33;
  e += edge(p + h * vec2(1., .3), w); e += edge(p + h * vec2(-.3, 1.), w); e += edge(p + h * vec2(-1., -.3), w); e += edge(p + h * vec2(.3, -1.), w);
  e = e * 0.25 * mix(1.0, 0.32, smoothstep(14.0, 70.0, dist));
  vec3 ink = vec3(0.047, 0.059, 0.055);
  float a = c.a + e * (1.0 - c.a);
  gl_FragColor = vec4(mix(rgb * c.a, ink, e), a);
}`;

export function makeInk(renderer, hide) {
  const opt = { type: THREE.HalfFloatType, samples: 4 };
  const col = new THREE.WebGLRenderTarget(4, 4, opt),
    nor = new THREE.WebGLRenderTarget(4, 4);
  nor.depthTexture = new THREE.DepthTexture(4, 4);
  nor.depthTexture.type = THREE.UnsignedIntType;
  const nm = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide });
  const u = {
    tC: { value: col.texture },
    tN: { value: nor.texture },
    tD: { value: nor.depthTexture },
    px: { value: new THREE.Vector2() },
    near: { value: 0.1 },
    far: { value: 500 },
    dpr: { value: 1 },
    boil: { value: 0 },
  };
  const quad = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.ShaderMaterial({
      uniforms: u,
      vertexShader: VERT,
      fragmentShader: INKFRAG,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
      toneMapped: false,
    }),
  );
  quad.frustumCulled = false;
  const qs = new THREE.Scene();
  qs.add(quad);
  const qc = new THREE.Camera();
  const size = new THREE.Vector2();
  return {
    depth: u.tD,
    px: u.px,
    render(scene, camera, over) {
      renderer.getDrawingBufferSize(size);
      if (col.width !== size.x || col.height !== size.y) {
        col.setSize(size.x, size.y);
        nor.setSize(size.x, size.y);
        u.px.value.set(1 / size.x, 1 / size.y);
      }
      u.dpr.value = renderer.getPixelRatio();
      u.near.value = camera.near;
      u.far.value = camera.far;
      const was = hide.map((o) => o.visible);
      renderer.setRenderTarget(col);
      renderer.clear();
      renderer.render(scene, camera);
      hide.forEach((o) => {
        o.visible = false;
      });
      scene.overrideMaterial = nm;
      const fog = scene.fog;
      scene.fog = null;
      const sm = renderer.shadowMap.autoUpdate;
      renderer.shadowMap.autoUpdate = false;
      renderer.setRenderTarget(nor);
      renderer.clear();
      renderer.render(scene, camera);
      renderer.shadowMap.autoUpdate = sm;
      scene.overrideMaterial = null;
      scene.fog = fog;
      hide.forEach((o, i) => {
        o.visible = was[i];
      });
      renderer.setRenderTarget(null);
      renderer.clear();
      renderer.render(qs, qc);
      if (over) {
        renderer.autoClear = false;
        renderer.render(over, camera);
        renderer.autoClear = true;
      }
    },
  };
}
