import * as THREE from '/three/three.module.js';
import {
  skyVertex, skyFragment, starVertex, softPoint, clusterVertex, surfaceVertex, planetFragment,
  airFragment, vortexVertex, vortexPoint, dustVertex, dustFragment,
  crystalVertex, crystalFragment, shardVertex, shardFragment, facetSparkVertex, facetSparkFragment, evolutionVertex
} from './shaders.js';
import { hash, planetAppearance, random } from './planet-appearance.js';

const FORMS = ['chaos', 'vortex', 'planet', 'crystal', 'energy'];
const YAW = new THREE.Vector3(0, 1, 0);
const TAU = Math.PI * 2;
const BASE_DISTANCE = 25;
const FOV = 44;
const FRAME_HEIGHT = 2 * BASE_DISTANCE * Math.tan(FOV * Math.PI / 360);
const STAR_COUNT = 7400;
// Screen fractions at the overview camera. Depth and spread stay in world space.
const STAR_CLUSTERS = [
  { x: .48, y: .20, z: -96, width: .051, height: .023, tilt: .43 },
  { x: .76, y: .57, z: -111, width: .071, height: .027, tilt: .68 },
  { x: .31, y: .84, z: -79, width: .061, height: .026, tilt: -.33 },
  { x: .57, y: .89, z: -118, width: .066, height: .024, tilt: .32 },
];
const SKY_BEACONS = [[.24,.86,-94], [.54,.82,-101], [.205,.229,-113]];

function attributes(count, seed, position) {
  const geometry = new THREE.BufferGeometry();
  const xyz = new Float32Array(count * 3);
  const seeds = new Float32Array(count * 3);
  const next = random(seed);
  for (let index = 0; index < count; index += 1) {
    let i = index * 3;
    seeds[i] = next();
    seeds[i + 1] = next();
    seeds[i + 2] = next();
    if (position) position(xyz, i, next);
  }
  geometry.setAttribute('position', new THREE.BufferAttribute(xyz, 3));
  geometry.setAttribute('seeds', new THREE.BufferAttribute(seeds, 3));
  return geometry;
}

function loop(radius, depth, tilt, color, opacity, phase = 0, length = TAU) {
  const coordinates = [];
  for (let i = 0; i <= 160; i += 1) {
    const a = phase + length * i / 160;
    const x = Math.cos(a) * radius;
    const y = Math.sin(a) * radius * depth;
    coordinates.push(new THREE.Vector3(
      x * Math.cos(tilt) - y * Math.sin(tilt),
      x * Math.sin(tilt) + y * Math.cos(tilt),
      Math.sin(a) * radius * .42
    ));
  }
  return new THREE.Line(new THREE.BufferGeometry().setFromPoints(coordinates),
    new THREE.LineBasicMaterial({ color, opacity, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
}

function arc(radius, depth, tilt, start, end, strength, color) {
  const data = new Float32Array(193 * 3);
  const intensity = new Float32Array(193);
  for (let index = 0; index < intensity.length; index += 1) {
    const t = index / (intensity.length - 1);
    const a = THREE.MathUtils.lerp(start, end, t);
    const x = Math.cos(a) * radius;
    const y = Math.sin(a) * radius * depth;
    data.set([x * Math.cos(tilt) - y * Math.sin(tilt),
      x * Math.sin(tilt) + y * Math.cos(tilt), -Math.sin(a) * radius * .46], index * 3);
    const near = .34 + .66 * Math.max(0, -Math.sin(a));
    const taper = Math.pow(Math.sin(Math.PI * t), .77);
    intensity[index] = near * taper * (.76 + .24 * Math.cos(a * 7. + .6));
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(data, 3));
  geometry.setAttribute('intensity', new THREE.BufferAttribute(intensity, 1));
  return new THREE.Line(geometry, new THREE.ShaderMaterial({
    uniforms: { color: { value: new THREE.Color(color) }, strength: { value: strength } },
    vertexShader: `attribute float intensity; varying float light;
      void main(){light=intensity;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader: `uniform vec3 color; uniform float strength; varying float light;
      void main(){gl_FragColor=vec4(color,light*strength);}`,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  }));
}

function dispose(group) {
  group.traverse(object => {
    object.geometry?.dispose();
    object.material?.dispose();
  });
}

// Downsample only emissive highlights, keeping the dark background outside the halo.
class HighlightGlow {
  constructor(renderer) {
    this.renderer = renderer;
    const type = renderer.extensions.has('EXT_color_buffer_float') ? THREE.HalfFloatType : THREE.UnsignedByteType;
    const gl = renderer.getContext();
    const format = type === THREE.HalfFloatType ? gl.RGBA16F : gl.RGBA8;
    const sampleCounts = gl.getInternalformatParameter(gl.RENDERBUFFER, format, gl.SAMPLES) || [];
    const samples = [...sampleCounts].find(count => count <= 4) || 0;
    this.frame = new THREE.WebGLRenderTarget(1, 1, { type, samples, resolveDepthBuffer: false });
    this.near = new THREE.WebGLRenderTarget(1, 1, { type, depthBuffer: false });
    this.far = new THREE.WebGLRenderTarget(1, 1, { type, depthBuffer: false });
    this.sampleOffset = new THREE.Vector2();
    this.direction = new THREE.Vector2();
    this.stage = new THREE.Scene();
    const pass = (uniforms, fragmentShader) => new THREE.ShaderMaterial({
      uniforms, vertexShader: skyVertex, fragmentShader, depthTest: false, depthWrite: false
    });
    this.extract = pass({ frame: { value: this.frame.texture }, offset: { value: this.sampleOffset } }, `
      varying vec2 vUv; uniform sampler2D frame; uniform vec2 offset;
      vec3 bright(vec2 uv) {
        vec3 c=texture2D(frame,uv).rgb;
        float peak=max(max(c.r,c.g),c.b);
        return c*smoothstep(.54,.99,peak);
      }
      void main() {
        vec2 d=offset*.45;
        vec3 light=bright(vUv+vec2(d.x,d.y))+bright(vUv+vec2(d.x,-d.y))
          +bright(vUv+vec2(-d.x,d.y))+bright(vUv-d);
        gl_FragColor=vec4(light*.25,1.);
      }
    `);
    this.blur = pass({ field: { value: this.near.texture }, direction: { value: this.direction } }, `
      varying vec2 vUv; uniform sampler2D field; uniform vec2 direction;
      void main(){
        vec3 glow=texture2D(field,vUv).rgb*.245;
        glow+=(texture2D(field,vUv+direction*1.3).rgb+texture2D(field,vUv-direction*1.3).rgb)*.23;
        glow+=(texture2D(field,vUv+direction*3.2).rgb+texture2D(field,vUv-direction*3.2).rgb)*.10;
        glow+=(texture2D(field,vUv+direction*5.6).rgb+texture2D(field,vUv-direction*5.6).rgb)*.03;
        gl_FragColor=vec4(glow,1.);
      }
    `);
    this.combine = pass({ frame: { value: this.frame.texture }, glow: { value: this.near.texture } }, `
      varying vec2 vUv; uniform sampler2D frame,glow;
      void main(){
        vec3 color=texture2D(frame,vUv).rgb;
        float peak=max(max(color.r,color.g),color.b);
        color/=max(1.,peak);
        vec3 halo=texture2D(glow,vUv).rgb;
        color=1.-(1.-color)*exp(-halo*.65);
        gl_FragColor=vec4(color,1.);
      }
    `);
    this.plane = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.extract);
    this.plane.frustumCulled = false;
    this.stage.add(this.plane);
  }

  resize(width, height) {
    this.frame.setSize(width, height);
    const x = Math.ceil(width / 5), y = Math.ceil(height / 5);
    this.near.setSize(x, y);
    this.far.setSize(x, y);
    this.sampleOffset.set(1/x, 1/y);
  }

  draw(camera) {
    const { renderer } = this;
    const pass = (target, material) => {
      renderer.setRenderTarget(target);
      this.plane.material = material;
      renderer.render(this.stage, camera);
    };
    pass(this.near, this.extract);
    this.blur.uniforms.field.value = this.near.texture;
    this.direction.set(1 / this.near.width, 0);
    pass(this.far, this.blur);
    this.blur.uniforms.field.value = this.far.texture;
    this.direction.set(0, 1 / this.near.height);
    pass(this.near, this.blur);
    pass(null, this.combine);
  }

  dispose() {
    this.plane.geometry.dispose();
    this.extract.dispose();
    this.blur.dispose();
    this.combine.dispose();
    this.frame.dispose();
    this.near.dispose();
    this.far.dispose();
  }
}

function atmosphere(color, radius, intensity) {
  return new THREE.Mesh(new THREE.PlaneGeometry(radius * 2, radius * 2), new THREE.ShaderMaterial({
    uniforms: { glow: { value: new THREE.Color(color) }, intensity: { value: intensity } },
    vertexShader: 'varying vec2 v;void main(){v=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: 'varying vec2 v;uniform vec3 glow;uniform float intensity;void main(){float d=length(v-.5)*2.;float a=exp(-4.7*d*d)*(1.-smoothstep(.75,1.,d));gl_FragColor=vec4(glow,a*intensity);}',
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
}

function filament(radius, width, start, turn, strength, color, incline = 0) {
  const mesh = new THREE.Mesh(new THREE.TorusGeometry(radius, width, 6, 108, turn), new THREE.ShaderMaterial({
    uniforms: { strength: { value: strength }, tint: { value: new THREE.Color(color) } },
    vertexShader: `varying float along;void main(){along=uv.x;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader: `varying float along;uniform float strength;uniform vec3 tint;
      void main(){
        float taper=smoothstep(0.,.065,along)*(1.-smoothstep(.935,1.,along));
        float heat=.77+.23*sin(along*12.5);
        vec3 hot=mix(vec3(.69,.83,1.04),vec3(1.18,.78,.44),step(.19,tint.r-tint.b));
        gl_FragColor=vec4(mix(tint,hot,.78)*strength*heat,taper);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  mesh.rotation.set(incline, 0, start, 'XYZ');
  return mesh;
}

function shardCloud(seed) {
  const rng = random(seed ^ 918297);
  const count = 91;
  const shape = new THREE.OctahedronGeometry(1);
  const drift = new Float32Array(count * 4);
  const material = new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 }, opacity: { value: 1 } },
    vertexShader: shardVertex, fragmentShader: shardFragment,
  });
  const shards = new THREE.InstancedMesh(shape, material, count);
  const placement = new THREE.Object3D();
  for (let i = 0; i < count; i++) {
    const angle = rng() * TAU;
    const radius = .18 + Math.pow(rng(),.71) * .92;
    const depth = (rng() - .5) * 1.36;
    const size = (.013 + .057 * Math.pow(rng(),3.2)) * (1 - .29 * radius);
    placement.position.set(Math.cos(angle)*radius*1.04, Math.sin(angle)*radius*.86, depth);
    placement.scale.set(size*(.7+rng()), size*(.66+rng()*1.4), size*(.67+rng()));
    placement.rotation.set(rng()*TAU, rng()*TAU, rng()*TAU);
    placement.updateMatrix();
    shards.setMatrixAt(i, placement.matrix);
    drift.set([rng()*.79, rng()*TAU, .03+rng()*.10, rng()], i*4);
  }
  shape.setAttribute('drift', new THREE.InstancedBufferAttribute(drift, 4));
  return shards;
}

function facetSparks(surface) {
  const coordinates = new Map();
  const position = surface.attributes.position;
  for (let i = 0; i < position.count; i++) {
    const xyz = [position.getX(i), position.getY(i), position.getZ(i)];
    coordinates.set(xyz.map(value => Math.round(value * 1e5)).join('/'), xyz);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([...coordinates.values()].flat(), 3));
  const material = new THREE.ShaderMaterial({
    uniforms: { ratio: { value: 1 } },
    vertexShader: facetSparkVertex, fragmentShader: facetSparkFragment,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const sparks = new THREE.Points(geometry, material);
  sparks.scale.setScalar(1.009);
  return sparks;
}

const turbulenceLobes = [
  [-.64,-.34,.22,.13], [-.40,-.32,-.04,.16], [-.36,.05,.09,.13],
  [-.12,-.10,.28,.13], [.12,.15,-.12,.13], [.36,.40,.14,.14],
  [.44,.56,-.13,.12], [.56,-.17,.11,.16], [.22,-.35,-.12,.13],
  [-.11,.48,-.04,.14], [.61,.22,-.27,.12], [-.57,.29,.05,.10],
];

function clusterGeometry(seed, scatter) {
  return attributes(scatter ? 2250 : 8600, seed, (xyz, i, rng) => {
    const angle = rng()*TAU;
    const latitude = rng()*2-1;
    const plane = Math.sqrt(1-latitude*latitude);
    if (scatter) {
      const r = Math.pow(rng(),1.32)*1.18;
      xyz.set([plane*Math.cos(angle)*r, plane*Math.sin(angle)*r*.85, latitude*r*.89], i);
      return;
    }
    const lobe = turbulenceLobes[Math.floor(rng()*turbulenceLobes.length)];
    const radius = Math.sqrt(-2 * Math.log(Math.max(.012,rng()))) * lobe[3];
    xyz.set([lobe[0]+plane*Math.cos(angle)*radius*1.3,
      lobe[1]+plane*Math.sin(angle)*radius, lobe[2]+latitude*radius*1.31], i);
  });
}

function makeForm(kind, seed, coreOnly = false, appearance) {
  const group = new THREE.Group();
  const layers = [];
  if (kind === 'energy' || kind === 'chaos') {
    const halo = atmosphere(kind === 'energy' ? 0xee6035 : 0xae69ff, 1.25, .25);
    halo.position.z = -.28;
    group.add(halo);
  }
  let mesh, rings;
  if (kind === 'planet') {
    const style = appearance.style;
    const tint = new THREE.Vector3(...appearance.tint);
    const material = new THREE.ShaderMaterial({
      uniforms: {
        time: { value: 0 }, opacity: { value: 1 }, coverage: { value: 1 }, worldStyle: { value: style },
        geology: { value: new THREE.Vector3(...appearance.geology) }, tint: { value: tint },
        worldTraits: { value: new THREE.Vector3(appearance.terrainScale, appearance.coastShift, appearance.bands) },
        clouds: { value: new THREE.Vector2(appearance.cloudScale, appearance.cloudThreshold) },
      },
      vertexShader: surfaceVertex, fragmentShader: planetFragment,
    });
    mesh = new THREE.Mesh(new THREE.SphereGeometry(.84, 72, 48), material);
    mesh.rotation.z = appearance.tilt;
    group.add(mesh);
    const air = new THREE.Mesh(new THREE.SphereGeometry(appearance.atmosphereRadius, 72, 48), new THREE.ShaderMaterial({
      uniforms: { opacity: { value: 1 }, worldStyle: { value: style }, worldTint: { value: tint } },
      vertexShader: surfaceVertex, fragmentShader: airFragment,
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    group.add(air);
    layers.push(air);
    if (appearance.ringCount) {
      rings = new THREE.Group();
      const bands = [[1.23,-3.2,.05,1.42,0xc9a98b], [1.39,.21,3.28,.85,0xaf9a86], [1.53,-2.72,-.31,.63,0xaca3bd]];
      for (const [radius, start, end, intensity, color] of bands.slice(0, appearance.ringCount)) {
        rings.add(arc(1 + (radius - 1) * appearance.ringSpread, appearance.ringDepth, appearance.tilt,
          start, end, intensity, color));
      }
      group.add(rings);
    }
  } else if (kind === 'vortex') {
    for (const height of [-.065, .085]) {
      const sheet = new THREE.Mesh(new THREE.PlaneGeometry(2.28, 2.28), new THREE.ShaderMaterial({
        uniforms: { time: { value: 0 }, opacity: { value: 1 }, offset: { value: height } },
        vertexShader: dustVertex, fragmentShader: dustFragment,
        side: THREE.DoubleSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      }));
      group.add(sheet);
      layers.push(sheet);
    }
    const material = new THREE.ShaderMaterial({
      uniforms: { time: { value: 0 }, opacity: { value: 1 }, ratio: { value: 1 } },
      vertexShader: vortexVertex, fragmentShader: vortexPoint, transparent: true,
      depthWrite: false, blending: THREE.AdditiveBlending,
    });
    mesh = new THREE.Points(attributes(10000, seed), material);
    mesh.frustumCulled = false;
    group.add(mesh);
  } else if (kind === 'crystal') {
    const geometry = new THREE.IcosahedronGeometry(.78, 1);
    const position = geometry.attributes.position;
    const coordinates = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i++) {
      coordinates[i*3+i%3]=1;
      const latitude = Math.abs(position.getY(i)) / .78;
      const taper = 1.11 - .17 * latitude * latitude;
      position.setXYZ(i, position.getX(i)*taper, position.getY(i), position.getZ(i)*taper);
    }
    geometry.setAttribute('corners', new THREE.BufferAttribute(coordinates, 3));
    const shell = rear => new THREE.ShaderMaterial({
      uniforms: { time: { value: 0 }, opacity: { value: 1 }, rear: { value: Number(rear) } },
      vertexShader: crystalVertex, fragmentShader: crystalFragment, transparent: true,
      side: rear ? THREE.BackSide : THREE.FrontSide, depthWrite: !rear,
    });
    mesh = new THREE.Mesh(geometry, shell(false));
    mesh.renderOrder = 2;
    mesh.scale.set(.91, 1.06, .91);
    mesh.rotation.set(.4, seed % 30, .24);
    const back = new THREE.Mesh(geometry.clone(), shell(true));
    const fractures = new THREE.LineSegments(new THREE.EdgesGeometry(geometry),
      new THREE.LineBasicMaterial({ color: 0x729cff, opacity: .31, transparent: true,
        blending: THREE.AdditiveBlending, depthWrite: false }));
    fractures.scale.set(.79, .83, .81);
    fractures.rotateY(.44);
    fractures.renderOrder = 1;
    const sparks = facetSparks(geometry);
    sparks.renderOrder = 3;
    mesh.add(back, fractures, sparks);
    layers.push(back, sparks);
    group.add(mesh);
    if (coreOnly) return { group, mesh, layers };
    const nearArc = arc(1.19,.26,.14,-3.18,.37,1.24,0xb6ccff);
    const farArc = arc(1.23,.26,.14,.06,3.27,.99,0x7198ff);
    nearArc.renderOrder = 4;
    group.add(nearArc, farArc);
    const streams = new THREE.Group();
    streams.rotation.z = .13;
    streams.add(filament(1.17,.007,3.32,2.2,1.6,0xa7c4ff,-1.27));
    streams.add(filament(1.24,.003,4.05,1.75,1.08,0x6f91ff,-1.27));
    for (const stream of streams.children) stream.renderOrder = 4;
    group.add(streams);
  } else {
    const scatter = kind === 'chaos';
    const material = new THREE.ShaderMaterial({
      uniforms: {
        time: { value: 0 }, ratio: { value: 1 }, opacity: { value: .90 },
        scatter: { value: scatter ? 1 : 0 },
      },
      vertexShader: clusterVertex, fragmentShader: vortexPoint, transparent: true,
      depthWrite: false, blending: THREE.AdditiveBlending,
    });
    mesh = new THREE.Points(clusterGeometry(seed, scatter), material);
    mesh.frustumCulled = false;
    group.add(mesh);
    if (scatter) {
      const shards = shardCloud(seed);
      group.add(shards, atmosphere(0xcc95ff, .39, .83), atmosphere(0xf0beff, .13, 1.05));
      layers.push(shards);
    } else {
      group.add(loop(1.12,.94,.02,0xff9148,.58), loop(1.19,.94,.02,0xa95525,.37));
      const segments = [[.22,.86,1.36],[1.29,.66,1.66],[2.39,.72,1.14],[3.39,1.17,1.56],[5.05,.89,1.7]];
      const calibration = [];
      for (const angle of [.02, 1.55, 3.14, 4.70]) {
        calibration.push(Math.cos(angle)*1.085, Math.sin(angle)*1.085, .003,
          Math.cos(angle)*1.175, Math.sin(angle)*1.175, .003);
      }
      const ticks = new THREE.BufferGeometry();
      ticks.setAttribute('position', new THREE.Float32BufferAttribute(calibration, 3));
      group.add(new THREE.LineSegments(ticks, new THREE.LineBasicMaterial({ color: 0xffc98e, transparent: true, opacity: .9 })));
      for (const [start, turn, strength] of segments) {
        group.add(filament(1.14,.008,start,turn,strength,0xff7e28));
      }
    }
  }
  return { group, mesh, layers, rings };
}

function makeEvolution(seed, projectSeed, appearance) {
  const group = new THREE.Group();
  const planet = makeForm('planet', projectSeed, true, appearance);
  planet.mesh.material.transparent = true;
  planet.mesh.renderOrder = 1;
  const crystal = makeForm('crystal', seed, true);
  const facets = [];
  crystal.group.traverse(object => {
    if (!object.material) return;
    if (object.isPoints) { object.visible = false; return; }
    const material = object.material;
    material.depthWrite = false;
    object.renderOrder = 2;
    facets.push({ material, strength: material.uniforms?.opacity?.value ?? material.opacity });
  });
  const particles = new THREE.Points(clusterGeometry(seed, false), new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 }, opacity: { value: 1 }, ratio: { value: 1 }, flow: { value: 0 }, shell: { value: 0 }, beam: { value: 0 } },
    vertexShader: evolutionVertex, fragmentShader: vortexPoint, transparent: true, depthWrite: false,
    blending: THREE.AdditiveBlending,
  }));
  particles.renderOrder = 3;
  particles.frustumCulled = false;
  const scan = loop(1.01, .48, -.22, 0x88c9ff, .66, .35, 3.6);
  const fault = filament(1.01, .007, .3, .92, 1.35, 0xff7945, -.80);
  const glow = atmosphere(0xc45cf6, .86, 0);
  glow.position.set(-.09, .06, -.33);
  scan.renderOrder = fault.renderOrder = 4;
  group.add(glow, planet.group, crystal.group, particles, scan, fault);
  return { group, planet, crystal, facets, particles, scan, fault, glow, appearance, time: seed % 31 };
}

const ignition = { flow: 0, shell: 0, surface: 0, facets: 0, dust: 1 };
function advanceEvolution(effect, dt, immediate, emphasis, ratio) {
  const { visual, target, facts, particles, planet, crystal, facets, scan, fault, glow, appearance } = effect;
  if (!facts.blocked) {
    effect.elapsed = immediate ? effect.duration : Math.min(effect.elapsed + dt, effect.duration);
    const progress = effect.elapsed / effect.duration;
    const eased = progress * progress * (3 - 2 * progress);
    for (const key of Object.keys(target)) visual[key] = THREE.MathUtils.lerp(effect.start[key], target[key], eased);
    effect.beam = effect.start.flow < .2 && target.flow > .7 ?
      THREE.MathUtils.smoothstep(progress, .03, .24) * (1 - THREE.MathUtils.smoothstep(progress, .4, .78)) : 0;
  }
  effect.time += dt * (facts.blocked ? .13 : 1);
  const uniforms = particles.material.uniforms;
  uniforms.time.value = effect.time;
  uniforms.flow.value = visual.flow;
  uniforms.beam.value = effect.beam;
  uniforms.shell.value = visual.shell;
  uniforms.opacity.value = visual.dust * emphasis;
  uniforms.ratio.value = ratio;
  particles.visible = visual.dust > .008;
  const cloud = visual.dust * (1 - visual.shell) * emphasis;
  glow.visible = cloud > .018;
  glow.material.uniforms.intensity.value = cloud * .37;
  if (particles.userData.ratio !== ratio) {
    particles.geometry.setDrawRange(0, Math.floor(particles.geometry.attributes.position.count * ratio));
    particles.userData.ratio = ratio;
  }

  const structure = THREE.MathUtils.smoothstep(visual.flow, .78, 1);
  const coverage = visual.surface * structure;
  const facetOpacity = visual.facets * structure;
  planet.group.visible = coverage > .03;
  planet.mesh.material.uniforms.coverage.value = coverage;
  planet.mesh.material.uniforms.opacity.value = emphasis;
  planet.mesh.material.uniforms.time.value = effect.time;
  planet.layers[0].material.uniforms.opacity.value = Math.pow(coverage, 2.7) * emphasis;
  planet.mesh.rotateY(dt * appearance.spin * (facts.blocked ? .16 : 1));
  crystal.group.visible = facetOpacity > .014;
  crystal.mesh.rotateOnWorldAxis(YAW, dt * (facts.blocked ? .025 : .17));
  for (const { material, strength } of facets) {
    if (material.uniforms?.opacity) material.uniforms.opacity.value = strength * facetOpacity * emphasis;
    else material.opacity = strength * facetOpacity * emphasis;
    if (material.uniforms?.time) material.uniforms.time.value = effect.time;
  }
  scan.visible = facts.verifying && !facts.stale && !facts.problem;
  scan.rotation.z = effect.time * .42;
  fault.visible = facts.problem;
  if (planet.rings) planet.rings.visible = facts.stage === 'delivered' && visual.surface > .95;
}

function disposalEvent(scene) {
  window.dispatchEvent(new CustomEvent('universe:disposed', { detail: scene.renderer.info.memory }));
}

export class UniverseScene {
  constructor(canvas, stage, positionLabels, select) {
    this.canvas = canvas;
    this.stage = stage;
    this.positionLabels = positionLabels;
    this.select = select;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.autoClear = false;
    this.glow = new HighlightGlow(this.renderer);
    this.ratio = Math.min(window.devicePixelRatio, 1.35);
    this.scene = new THREE.Scene();
    this.background = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(FOV, 1, .1, 270);
    this.camera.position.z = BASE_DISTANCE;
    this.center = new THREE.Vector3(0, 0, BASE_DISTANCE);
    this.sky = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: { aspect: { value: 1 }, time: { value: 0 }, drift: { value: new THREE.Vector2() } },
      vertexShader: skyVertex, fragmentShader: skyFragment, depthTest: false, depthWrite: false,
    }));
    this.sky.frustumCulled = false;
    this.background.add(this.sky);
    this.skyBuffer = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
    this.backdrop = new THREE.Scene();
    const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: { sky: { value: this.skyBuffer.texture }, shift: { value: new THREE.Vector2() } },
      vertexShader: skyVertex,
      fragmentShader: `varying vec2 vUv;uniform sampler2D sky;uniform vec2 shift;
        void main(){gl_FragColor=texture2D(sky,vec2(.5)+(vUv-.5)*.90+shift);}`,
      depthTest: false, depthWrite: false,
    }));
    backdrop.frustumCulled = false;
    this.backdrop.add(backdrop);
    this.backdropShift = backdrop.material.uniforms.shift.value;

    const clustered = new Float32Array(STAR_COUNT);
    const starShape = attributes(STAR_COUNT, 35841, (xyz, i, n) => {
      const point = i / 3;
      if (point < SKY_BEACONS.length) {
        const [x,y,z] = SKY_BEACONS[point];
        const height = FRAME_HEIGHT * (BASE_DISTANCE - z) / BASE_DISTANCE;
        xyz[i] = (x - .5) * height;
        xyz[i + 1] = (.5 - y) * height;
        xyz[i + 2] = z;
        clustered[point] = 2;
        return;
      }
      // Interleave the populations so adaptive draw ranges keep the clusters.
      if (point % 9 === 0) {
        const band = STAR_CLUSTERS[Math.floor(point / 9) % STAR_CLUSTERS.length];
        const z = band.z + (n() - .5) * 22;
        const height = FRAME_HEIGHT * (BASE_DISTANCE - z) / BASE_DISTANCE;
        const theta = n() * TAU;
        const falloff = Math.min(2.9, Math.sqrt(-2 * Math.log(Math.max(.012, n()))));
        const major = Math.cos(theta) * falloff * band.width;
        const minor = Math.sin(theta) * falloff * band.height;
        xyz[i] = (band.x - .5 + major * Math.cos(band.tilt) - minor * Math.sin(band.tilt)) * height;
        xyz[i + 1] = (.5 - band.y + major * Math.sin(band.tilt) + minor * Math.cos(band.tilt)) * height;
        xyz[i + 2] = z;
        clustered[point] = 1;
        return;
      }
      xyz[i] = (n() - .5) * 192;
      xyz[i + 1] = (n() - .5) * 120;
      xyz[i + 2] = -12 - n() * 118;
    });
    starShape.setAttribute('clustered', new THREE.BufferAttribute(clustered, 1));
    this.stars = new THREE.Points(starShape, new THREE.ShaderMaterial({
      uniforms: { time: { value: 0 }, ratio: { value: 1 }, aspect: { value: 1 } },
      vertexShader: starVertex, fragmentShader: softPoint, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.scene.add(this.stars);
    this.skyLinks = new THREE.Group();
    this.skyLinks.add(arc(13.33,.33,.18,-3.17,.05,.90,0x759bfb));
    this.skyLinks.add(arc(13.33,.33,.18,.22,2.95,.60,0x627cb8));
    this.skyLinks.add(arc(13.65,.32,.18,-1.82,-.44,.35,0x85a3de));
    this.skyLinks.position.set(-2.5, -.4, -1.1);
    this.scene.add(this.skyLinks);

    this.focusRing = new THREE.Group();
    this.focusRing.add(arc(1.48,.38,.14,-3.34,.09,.82,0x9caed0));
    this.focusRing.add(arc(1.48,.38,.14,.11,2.93,.60,0x809bc0));
    this.focusRing.add(arc(1.64,.37,.14,-2.46,-.52,.40,0x7c8ea8));
    this.focusRing.visible = false;
    this.scene.add(this.focusRing);
    this.nodes = new Map();
    this.cursor = new THREE.Vector2();
    this.ray = new THREE.Raycaster();
    this.vector = new THREE.Vector3();
    this.time = 0;
    this.samples = [];
    this.started = 0;
    this.hovered = null;
    this.selected = null;
    this.active = true;
    this.motion = matchMedia('(prefers-reduced-motion: reduce)');
    this.events = new AbortController();
    const { signal } = this.events;
    this.resize = new ResizeObserver(() => this.syncViewport());
    this.resize.observe(stage);
    this.motion.addEventListener('change', () => this.restart(), { signal });
    document.addEventListener('visibilitychange', () => this.restart(), { signal });
    stage.addEventListener('pointermove', event => {
      if (event.target === this.canvas) this.hover(this.hit(event));
      else if (!event.target.closest('.project-tag')) this.hover(null);
    }, { signal });
    stage.addEventListener('pointerleave', () => this.hover(null), { signal });
    canvas.addEventListener('click', event => {
      const id = this.hit(event);
      if (id) this.select(id);
    }, { signal });
    canvas.addEventListener('webglcontextlost', event => {
      event.preventDefault();
      this.lost = true;
      this.restart();
      window.dispatchEvent(new Event('universe:contextlost'));
    }, { signal });
    canvas.addEventListener('webglcontextrestored', () => {
      this.lost = false;
      this.skyDirty = true;
      this.restart();
      window.dispatchEvent(new Event('universe:contextrestored'));
    }, { signal });
    window.addEventListener('pagehide', event => {
      if (event.persisted) this.restart(true);
      else this.destroy();
    }, { signal });
    window.addEventListener('pageshow', event => { if (event.persisted) this.restart(); }, { signal });
    this.syncViewport();
  }

  syncViewport() {
    this.width = this.stage.clientWidth;
    this.height = this.stage.clientHeight;
    this.renderer.setPixelRatio(this.ratio);
    this.renderer.setSize(this.width, this.height, false);
    this.glow.resize(this.canvas.width, this.canvas.height);
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    this.sky.material.uniforms.aspect.value = this.camera.aspect;
    this.skyBuffer.setSize(540, Math.round(540 / this.camera.aspect));
    this.skyDirty = true;
    this.stars.material.uniforms.ratio.value = this.ratio;
    this.stars.material.uniforms.aspect.value = this.camera.aspect;
    this.placeNodes();
    this.restart();
  }

  placeNodes() {
    if (!this.width) return;
    const pane = Number.parseFloat(getComputedStyle(this.stage).getPropertyValue('--panel')) || 320;
    const aspect = this.camera.aspect;
    const skyWidth = 1 - (pane + 48) / this.width;
    this.available = skyWidth;
    for (const node of this.nodes.values()) {
      const [u, v, depth] = node.layout;
      const dist = (BASE_DISTANCE - depth) / BASE_DISTANCE;
      node.root.position.set((u * skyWidth - .5) * FRAME_HEIGHT * aspect * dist,
        (.5 - v) * FRAME_HEIGHT * dist, depth);
    }
  }

  update(projects) {
    const known = new Set(projects.map(project => project.id));
    for (const [id, node] of this.nodes) {
      if (!known.has(id)) {
        this.scene.remove(node.root);
        dispose(node.root);
        this.nodes.delete(id);
      }
    }
    const slots = [[.51,.35,1], [.21,.42,0], [.84,.39,-2], [.32,.72,0], [.74,.73,1]];
    const cols = Math.min(7, Math.max(3, Math.ceil(Math.sqrt(projects.length * 1.4))));
    const rows = Math.ceil(projects.length / cols);
    for (const [index, project] of projects.entries()) {
      let node = this.nodes.get(project.id);
      const seed = node?.seed ?? hash(project.id);
      const local = random(seed);
      const grid = () => [(.5 + index % cols + (local() - .5) * .09) / cols,
        .12 + .74 * (Math.floor(index / cols) + .5 + (local() - .5) * .10) / rows, -local() * 1.4];
      let layout = project.layout;
      if (!layout && projects.length <= slots.length) {
        const [x, y, z] = slots[index];
        layout = [x + (local() - .5) * .05, y + (local() - .5) * .05, z];
      }
      layout ??= grid();
      if (!node) {
        const root = new THREE.Group();
        const appearance = planetAppearance(project.id, project.profile ?? 0);
        node = { id: project.id, root, layout, seed, appearance, forms: new Map(), form: '', blend: 1, base: 1, emphasis: 1 };
        this.nodes.set(project.id, node);
        this.scene.add(root);
      }
      node.layout = layout;
      const form = FORMS.includes(project.form) ? project.form : 'planet';
      if (form !== node.form) {
        if (!node.forms.has(form)) {
          const value = makeForm(form, node.seed, false, node.appearance);
          node.root.add(value.group);
          node.forms.set(form, value);
        }
        if (node.prior && node.prior !== form && node.prior !== node.form) node.forms.get(node.prior).group.visible = false;
        node.prior = node.form;
        node.form = form;
        node.blend = node.prior ? 0 : 1;
      }
      const facts = project.evolution;
      if (facts && node.evolution?.facts.key !== facts.key) {
        const observedStart = node.evolution && facts.stage === 'executing' && !facts.blocked;
        if (node.evolution) {
          node.root.remove(node.evolution.group);
          dispose(node.evolution.group);
        }
        const effect = makeEvolution(hash(facts.key), node.seed, node.appearance);
        const start = observedStart ? ignition : facts.target;
        node.evolution = { ...effect, facts, duration: 3.4, elapsed: observedStart ? 0 : 3.4, beam: 0,
          visual: { ...start }, start, target: facts.target };
        node.root.add(effect.group);
      } else if (facts) {
        const effect = node.evolution;
        effect.facts = facts;
        if (effect.target !== facts.target) {
          effect.start = { ...effect.visual };
          effect.target = facts.target;
          effect.duration = facts.stage === 'executing' ? 3.4 : 1.8;
          effect.elapsed = 0;
        }
      }
      if (node.evolution) node.evolution.group.visible = Boolean(facts);
      node.deliveryView = Boolean(facts || project.evolutionPending);
      node.base = project.size ?? (projects.length > 5 ? Math.max(.55, 1.32 - projects.length * .057) : 1.26);
      node.attention = project.attention;
      if (project.attention && form !== 'energy') {
        if (!node.alert) {
          node.alert = loop(1.16, .87, .2, 0xff954a, .83, .36, 1.66);
          node.root.add(node.alert);
        }
        node.alert.visible = true;
      } else if (node.alert) node.alert.visible = false;
    }
    this.placeNodes();
    this.restart();
  }

  hit(event) {
    const bound = this.canvas.getBoundingClientRect();
    this.cursor.set((event.clientX - bound.left) / bound.width * 2 - 1, 1 - (event.clientY - bound.top) / bound.height * 2);
    this.ray.setFromCamera(this.cursor, this.camera);
    let hit = null;
    let nearest = Infinity;
    for (const node of this.nodes.values()) {
      if (this.selected && node.id !== this.selected) continue;
      const radius = node.base * 1.00;
      const distance = this.ray.ray.distanceToPoint(node.root.position);
      if (distance < radius && distance < nearest) { hit = node.id; nearest = distance; }
    }
    return hit;
  }

  hover(id) {
    if (id === this.hovered) return;
    this.hovered = id;
    this.canvas.style.cursor = id && (!this.selected || this.nodes.get(id)?.evolution?.facts.deliverable) ? 'pointer' : '';
    if (this.motion.matches) this.draw(0, true);
  }

  focus(id) {
    this.selected = id;
    this.hover(null);
    this.restart();
  }

  setPaused(value) {
    this.paused = value;
    this.restart();
  }

  restart(suspend = false) {
    cancelAnimationFrame(this.frame);
    this.last = 0;
    if (!this.active || this.lost || document.hidden || suspend) return;
    if (this.motion.matches || this.paused) this.draw(0, true);
    else this.frame = requestAnimationFrame(this.tick);
  }

  tick = now => {
    const interval = this.last ? now - this.last : 0;
    this.last = now;
    if (interval) {
      this.samples.push(interval);
      if (this.samples.length > 240) this.samples.shift();
    }
    if (++this.started % 32 === 0 && this.ratio > .66 && this.samples.slice(-24).filter(n => n > 40).length > 18) {
      this.ratio = Math.max(.65, this.ratio - .12);
      this.renderer.setPixelRatio(this.ratio);
      this.renderer.setSize(this.width, this.height, false);
      this.glow.resize(this.canvas.width, this.canvas.height);
      this.stars.material.uniforms.ratio.value = this.ratio;
      this.stars.geometry.setDrawRange(0, Math.floor(STAR_COUNT * this.ratio));
      for (const node of this.nodes.values()) {
        for (const { mesh } of node.forms.values()) {
          if (mesh.isPoints) mesh.geometry.setDrawRange(0, Math.floor(mesh.geometry.attributes.position.count * this.ratio));
        }
      }
    }
    this.draw(Math.min(interval, 210) / 1000);
    this.frame = requestAnimationFrame(this.tick);
  };

  draw(dt, immediate = false) {
    this.time += dt;
    const blend = immediate ? 1 : 1 - Math.exp(-dt * 4.8);
    const focused = this.nodes.get(this.selected);
    const projectionCenter = (this.available - 1) / 2;
    if (focused) {
      const distance = focused.base * 4.05;
      this.center.copy(focused.root.position);
      this.center.x -= 2 * projectionCenter * distance * Math.tan(FOV * Math.PI / 360) * this.camera.aspect;
      this.center.z += distance;
      this.focusRing.position.copy(focused.root.position);
      this.focusRing.scale.setScalar(focused.base);
      this.focusRing.visible = focused.deliveryView ? focused.evolution?.facts.stage === 'delivered' : focused.form === 'planet';
    } else {
      this.center.set(0, 0, BASE_DISTANCE);
      this.focusRing.visible = false;
    }
    this.camera.position.lerp(this.center, blend);
    this.camera.updateMatrixWorld();
    this.stars.material.uniforms.time.value = this.time;
    this.backdropShift.set(THREE.MathUtils.clamp(this.camera.position.x * .004,-.045,.045),
      THREE.MathUtils.clamp(this.camera.position.y * .007,-.045,.045));
    this.skyLinks.visible = !focused;

    for (const node of this.nodes.values()) {
      const emphasis = !focused || focused === node ? 1 : 0;
      node.emphasis += (emphasis - node.emphasis) * blend;
      node.blend += (1 - node.blend) * blend;
      const scale = node.base * (node.id === this.hovered && !focused ? 1.11 : 1);
      const nextScale = node.root.scale.x + (scale - node.root.scale.x) * blend;
      node.root.scale.setScalar(nextScale);
      node.root.visible = node.emphasis > .015;
      if (node.alert) {
        node.alert.visible = !node.deliveryView && node.attention && node.form !== 'energy';
        node.alert.rotation.z = this.time * -.45;
      }
      if (node.deliveryView && node.evolution?.group.visible) advanceEvolution(node.evolution, dt, immediate, node.emphasis, this.ratio);
      for (const [type, { group, mesh, layers }] of node.forms) {
        const amount = node.deliveryView ? 0 : node.emphasis * (type === node.form ? node.blend : type === node.prior ? 1 - node.blend : 0);
        group.visible = amount > .015;
        if (!group.visible) continue;
        group.scale.setScalar(.52 + .48 * amount);
        if (mesh.material.uniforms) {
          mesh.material.uniforms.time.value = this.time + node.seed % 31;
          mesh.material.uniforms.opacity.value = amount;
          if (mesh.material.uniforms.ratio) mesh.material.uniforms.ratio.value = this.ratio;
        }
        for (const layer of layers) {
          const { opacity, time, ratio } = layer.material.uniforms;
          if (opacity) opacity.value = amount;
          if (time) time.value = this.time + node.seed % 31;
          if (ratio) ratio.value = this.ratio;
        }
        if (type === 'planet') mesh.rotateY(dt * node.appearance.spin);
        else if (mesh.isMesh) mesh.rotateOnWorldAxis(YAW, dt * .20);
        if (type === 'energy') group.rotation.z = this.time * -.065;
      }
      this.vector.copy(node.root.position).project(this.camera);
      this.positionLabels(node.id, (this.vector.x + 1) * this.width / 2,
        (1 - this.vector.y) * this.height / 2);
    }
    if (this.skyDirty || this.time - (this.skyTime || 0) > .70) {
      this.skyDirty = false;
      this.skyTime = this.time;
      this.sky.material.uniforms.time.value = this.time;
      this.renderer.setRenderTarget(this.skyBuffer);
      this.renderer.render(this.background, this.camera);
      this.renderer.setRenderTarget(null);
    }
    this.renderer.setRenderTarget(this.glow.frame);
    this.renderer.clear();
    this.renderer.render(this.backdrop, this.camera);
    this.renderer.clearDepth();
    this.renderer.render(this.scene, this.camera);
    this.glow.draw(this.camera);
    this.onDraw?.();
  }

  metrics() {
    const sorted = [...this.samples].sort((a,b) => a-b);
    const average = sorted.reduce((acc, sample) => acc + sample, 0) / sorted.length;
    return {
      frames: sorted.length, fps: average ? +(1000 / average).toFixed(1) : null,
      p95Ms: sorted.length ? +sorted[Math.floor(sorted.length * .95)].toFixed(2) : null,
      pixelRatio: this.ratio, webgl: this.renderer.getContext().getParameter(this.renderer.getContext().VERSION),
      cameraZ: +this.camera.position.z.toFixed(3),
      renderScale: [this.canvas.width, this.canvas.height],
      nodes: this.nodes.size, animation: !this.motion.matches && !this.paused,
      evolution: focusedEvolution(this.nodes.get(this.selected)),
      projectForms: Object.fromEntries([...this.nodes].map(([id, node]) => [id, {
        form: node.deliveryView ? focusedEvolution(node)?.stage || 'pending' : node.form,
        profile: node.appearance.style, appearance: node.appearance.key,
        blocked: Boolean(node.deliveryView && node.evolution?.facts.blocked),
      }])),
    };
  }

  destroy() {
    if (!this.active) return;
    this.active = false;
    cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    this.events.abort();
    dispose(this.scene);
    dispose(this.background);
    dispose(this.backdrop);
    this.skyBuffer.dispose();
    this.glow.dispose();
    this.renderer.dispose();
    disposalEvent(this);
    this.renderer.forceContextLoss();
  }
}

function focusedEvolution(node) {
  if (!node?.deliveryView || !node.evolution) return null;
  const effect = node.evolution;
  return { key: effect.facts.key, object: effect.group.id, stage: effect.facts.stage, appearance: effect.appearance.key,
    position: node.root.position.toArray(), surface: effect.visual.surface, shell: effect.visual.shell, flow: effect.visual.flow,
    fault: effect.fault.visible, scanning: effect.scan.visible, beam: effect.beam, facets: effect.visual.facets };
}
