// Adapted from murk3d (github.com/anuvgupta/murk3d), src/world/Grass.js.
// Copied as written, less the game-only parts: the floating islands' turf
// caps, the Shelves' rock lips, the marsh's tall grass and the player's feet
// parting the blades (there is no player). Quality settings come in as options.
import * as THREE from 'three';
import { mulberry32 } from './noise.js';
import { TERRAIN_HEIGHT_GLSL, GRASS_REACH } from '../terrain.js';
import { GROUND_GLSL } from './ground.js';
import { WIND_GLSL } from './Wind.js';

// GPU grass that covers the whole landscape around the player.
//
// The ground around the camera is divided into square tiles. Every tile draws
// the same instanced blade layout, offset to its world position, so blades
// are stable in the world as you move. Everything else happens in the vertex
// shader: ground height (terrain height texture), where grass may grow
// (ground mask), colour, tuft shape, wind and the player pushing blades aside.
//
// Blades grow in tufts: a few blades round a shared centre, sharing a lean
// direction and height, which gives the field structure instead of an even
// stubble. Each blade is a thin tapered strip bent along a curve, dark at the
// occluded base and pale at the tip, with a specular sheen and translucency
// when backlit, so a field reads as soft and grassy rather than spiky.
//
// Distance LOD: blades carry a random rank sorted ascending. A tile at
// distance d draws only the first N·keep(d) instances, and the shader fades
// blades whose rank exceeds keep at their own distance while widening the
// rest, so density falls off smoothly with no popping. Far tiles use a
// two-segment blade.

const TILE = 16;
// The least density kept at any distance, in blades per m² (about a tenth
// of the high preset's). The far hillside is seen close up in this view, so
// it keeps enough blades to read as a lawn, not as a scatter of widened
// leaves, and the same lawn on every preset: lighter presets keep a larger
// share of their blades there. Most far blades are one triangle, so it
// costs little.
const FAR_DENSITY = 50;
const BLADES_PER_TUFT = 5;
// Far off, a blade is drawn at least this many pixels wide (at its base),
// and there are fewer of them so the field is no more covered than before:
// blades narrower than a pixel only ever showed as grain and shimmer.
// BLADE_W is a blade's usual base width in metres.
const MIN_BLADE_PX = 1.6;
const BLADE_W = 0.02;
// ...but at exactly that count the wide blades left gaps on the far hill,
// bare turf showing between them in patches (narrow blades had spread the
// same gaps evenly, a pixel at a time). So the far hill gets FAR_FILL
// times as many blades, easing in over FAR_FILL_FROM..FAR_FILL_TO metres
// (single triangles out there). More blades only: making them wider or
// taller fills as well for free, but coarsens the hill. No more than
// this: the turf under them is the blades' colour now (turf.js), so what
// gaps remain don't read as bare ground, and more blades only cost time.
const FAR_FILL = 1.7;
const FAR_FILL_FROM = 30;
const FAR_FILL_TO = 80;
// Blade shapes by distance, in multiples of the full-detail radius: three
// rows and a point close by, two past SHAPE_MID, a single triangle past
// SHAPE_FAR. A whole tile changes shape at once, so over the stretch from
// SHAPE_EASE to SHAPE_FAR each blade eases into the triangle beforehand
// (its rows slide down to its root, a flower's head going with them):
// without that the change showed as a line across the meadow along the
// tiles' edges, slimmer blades and no flowers beyond it.
const SHAPE_MID = 1.3;
const SHAPE_FAR = 4;
const SHAPE_EASE = 3;
// The hill's skyline as seen from the (fixed) viewpoint: the highest ground
// angle in each direction, out past the grass's reach. Far blades are
// capped so their tips rise at most SKY_MARGIN radians above it, so the
// crest is the hill's own clean edge with a fine, even fuzz, not a ragged
// fringe of tufts (blades just behind the crest only ever showed as tips).
const HORIZON_SIZE = 1024; // directions across the half circle in view
const HORIZON_REACH = 400; // metres
const SKY_MARGIN = 0.0012; // radians (about 0.07 degrees)
const TUFT_RADIUS = 0.14;

function bladeGeometry(segments) {
  // x in [-0.5, 0.5] across the blade, y in [0, 1] along it, ending in a tip.
  const positions = [];
  const indices = [];
  for (let i = 0; i < segments; i++) {
    const y = i / segments;
    positions.push(-0.5, y, 0, 0.5, y, 0);
  }
  positions.push(0, 1, 0);
  for (let i = 0; i < segments - 1; i++) {
    const a = i * 2;
    indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const top = (segments - 1) * 2;
  indices.push(top, top + 1, top + 2);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(positions.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(positions.map(() => 1), 3));
  g.setIndex(indices);
  return g;
}

export class Grass {
  constructor({ terrain, noise, wind, sun, settings }) {
    this.group = new THREE.Group();
    this.group.name = 'grass';

    const density = settings.grassDensity; // blades per m² at full density
    this.keepFloor = Math.min(1, FAR_DENSITY / density); // least share kept
    this.radius = GRASS_REACH;
    this.fullRadius = settings.grassFullDetail;
    const tufts = Math.round((TILE * TILE * density) / BLADES_PER_TUFT);
    this.perTile = tufts * BLADES_PER_TUFT;

    // Per-blade data: offset in the tile, rank (sorted ascending), tuft random.
    const random = mulberry32(17);
    // A jittered grid, a tuft to a cell. The grid has a few more cells than
    // there are tufts, and the spare cells are spread evenly through it:
    // filled row by row, the spares all fell in the last row, a bare lane
    // half a metre wide along every tile's edge.
    const side = Math.ceil(Math.sqrt(tufts));
    const blades = [];
    for (let i = 0; i < tufts; i++) {
      const k = Math.floor((i * side * side) / tufts);
      const cx = ((k % side) + random()) / side;
      const cz = (Math.floor(k / side) + random()) / side;
      const tuftRand = random();
      for (let b = 0; b < BLADES_PER_TUFT; b++) {
        const a = random() * Math.PI * 2;
        const r = Math.sqrt(random()) * TUFT_RADIUS;
        blades.push([cx * TILE + Math.cos(a) * r, cz * TILE + Math.sin(a) * r, random(), tuftRand]);
      }
    }
    blades.sort((a, b) => a[2] - b[2]);
    const bladeData = new Float32Array(this.perTile * 4);
    blades.forEach((b, i) => bladeData.set(b, i * 4));
    this.ranks = blades.map((b) => b[2]);
    const bladeAttr = new THREE.InstancedBufferAttribute(bladeData, 4);

    this.geometries = [bladeGeometry(3), bladeGeometry(2), bladeGeometry(1)];
    for (const g of this.geometries) g.setAttribute('aBlade', bladeAttr);

    // InstancedMesh needs an instance matrix; one identity buffer is shared by every tile.
    const identity = new Float32Array(this.perTile * 16);
    for (let i = 0; i < this.perTile; i++) {
      identity[i * 16] = identity[i * 16 + 5] = identity[i * 16 + 10] = identity[i * 16 + 15] = 1;
    }
    this.instanceMatrix = new THREE.InstancedBufferAttribute(identity, 16);

    this.uniforms = {
      uHeightMap: { value: terrain.heightTexture },
      uNoise: { value: noise },
      uFullRadius: { value: this.fullRadius },
      uPixelWiden: { value: 1 }, // blades broaden under the pixelated modes
      uPixelAngle: { value: 0.001 }, // radians one pixel spans (setPixelAngle)
      uHorizon: { value: null }, // skyline elevation per direction (see computeHorizon)
      uHorizonAz: { value: new THREE.Vector2(-Math.PI / 2, Math.PI / 2) },
      uRadius: { value: this.radius },
      uSunDir: { value: sun.direction },
      uSunColor: { value: sun.color },
      ...wind.uniforms,
    };
    this.material = this.createMaterial();

    // A fixed set of tile slots around the camera.
    this.slots = [];
    const reach = Math.ceil(this.radius / TILE) + 1;
    for (let tz = -reach; tz <= reach; tz++) {
      for (let tx = -reach; tx <= reach; tx++) {
        const nearest = Math.max(0, Math.hypot(tx, tz) - 1) * TILE;
        if (nearest > this.radius) continue;
        // Constructed with count 1 so it doesn't allocate its own matrix buffer.
        const mesh = new THREE.InstancedMesh(this.geometries[0], this.material, 1);
        mesh.instanceMatrix = this.instanceMatrix;
        mesh.count = this.perTile;
        mesh.frustumCulled = true;
        mesh.receiveShadow = true;
        mesh.castShadow = false;
        mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(TILE / 2, 0, TILE / 2), TILE * 0.72 + 10);
        mesh.matrixAutoUpdate = false;
        this.group.add(mesh);
        this.slots.push({ mesh, dx: tx, dz: tz, box: new THREE.Box3() });
      }
    }
    this.terrain = terrain;
    this.centerTile = { x: NaN, z: NaN };
    this.frustum = new THREE.Frustum();
    this.viewProj = new THREE.Matrix4();
  }

  // The angle one pixel of the drawing buffer spans, for the far blades'
  // least width; set on resize and when the resolution steps.
  setPixelAngle(radians) {
    this.uniforms.uPixelAngle.value = radians;
  }

  // Fraction of blades kept at distance d (mirrors the shader).
  keep(d) {
    if (d <= this.fullRadius) return 1;
    const k = this.fullRadius / d;
    const keep = Math.max(this.keepFloor, k * k * Math.sqrt(k));
    const widen = Math.max(1 / Math.sqrt(keep), (this.uniforms.uPixelAngle.value * d * MIN_BLADE_PX) / BLADE_W);
    const t = Math.min(1, Math.max(0, (d - FAR_FILL_FROM) / (FAR_FILL_TO - FAR_FILL_FROM)));
    return Math.min(1, (Math.sqrt(keep) / widen) * (1 + (FAR_FILL - 1) * t * t * (3 - 2 * t)));
  }

  countFor(f) {
    let lo = 0;
    let hi = this.ranks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.ranks[mid] < f) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  // The skyline's elevation angle (radians) in each direction across the
  // half circle the view faces (azimuth from -x, the view direction).
  computeHorizon(cam) {
    const data = new Float32Array(HORIZON_SIZE);
    const [a0, a1] = [this.uniforms.uHorizonAz.value.x, this.uniforms.uHorizonAz.value.y];
    for (let i = 0; i < HORIZON_SIZE; i++) {
      const a = a0 + ((a1 - a0) * (i + 0.5)) / HORIZON_SIZE;
      const dx = -Math.cos(a);
      const dz = Math.sin(a);
      let best = -Math.PI / 2;
      for (let r = 4; r <= HORIZON_REACH; r += r < 160 ? 0.5 : 2) {
        best = Math.max(best, Math.atan2(this.terrain.heightAt(cam.x + dx * r, cam.z + dz * r) - cam.y, r));
      }
      data[i] = best;
    }
    if (this.horizonTex) this.horizonTex.dispose();
    // Half float, so it can be filtered smoothly between directions (full
    // float filtering needs an extension) without stepping the crest line.
    const half = new Uint16Array(HORIZON_SIZE);
    for (let i = 0; i < HORIZON_SIZE; i++) half[i] = THREE.DataUtils.toHalfFloat(data[i]);
    this.horizonTex = new THREE.DataTexture(half, HORIZON_SIZE, 1, THREE.RedFormat, THREE.HalfFloatType);
    this.horizonTex.magFilter = this.horizonTex.minFilter = THREE.LinearFilter;
    this.horizonTex.needsUpdate = true;
    this.uniforms.uHorizon.value = this.horizonTex;
    this.horizonFrom = cam.clone();
  }

  update(camera) {
    const cam = camera.position;
    if (!this.horizonFrom || !this.horizonFrom.equals(cam)) this.computeHorizon(cam);
    const ctx = Math.floor(cam.x / TILE);
    const ctz = Math.floor(cam.z / TILE);
    const moved = ctx !== this.centerTile.x || ctz !== this.centerTile.z;
    this.centerTile.x = ctx;
    this.centerTile.z = ctz;
    // Each tile is culled by a box that hugs its ground and blades: the
    // mesh's own sphere is loose enough that the full-density tiles under
    // and beside the viewer, below the bottom of the frame, still drew.
    this.frustum.setFromProjectionMatrix(this.viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));

    for (const slot of this.slots) {
      const mesh = slot.mesh;
      const x0 = (ctx + slot.dx) * TILE;
      const z0 = (ctz + slot.dz) * TILE;
      if (moved) {
        const y = this.terrain.heightAt(x0 + TILE / 2, z0 + TILE / 2);
        mesh.position.set(x0, y, z0);
        mesh.updateMatrix();
        mesh.matrixWorld.copy(mesh.matrix);
        let lo = Infinity;
        let hi = -Infinity;
        for (let i = 0; i <= 4; i++) {
          for (let j = 0; j <= 4; j++) {
            const h = this.terrain.heightAt(x0 + (i * TILE) / 4, z0 + (j * TILE) / 4);
            lo = Math.min(lo, h);
            hi = Math.max(hi, h);
          }
        }
        slot.box.min.set(x0 - 1, lo - 1, z0 - 1);
        slot.box.max.set(x0 + TILE + 1, hi + 1.5, z0 + TILE + 1);
      }
      const nx = Math.max(x0 - cam.x, 0, cam.x - (x0 + TILE));
      const nz = Math.max(z0 - cam.z, 0, cam.z - (z0 + TILE));
      const d = Math.hypot(nx, nz);
      if (d > this.radius || !this.frustum.intersectsBox(slot.box)) {
        mesh.visible = false;
        continue;
      }
      mesh.visible = true;
      // Draw enough blades for the nearest point of the tile; the shader thins
      // each blade by its own distance, so density is continuous across tiles.
      // (Where the far hill fills in, the share kept can rise with distance
      // across a tile, so its far side is checked too.)
      const most = Math.max(this.keep(Math.max(0, d - 2)), this.keep(d + TILE * 0.75), this.keep(d + TILE * 1.5));
      mesh.count = Math.max(1, this.countFor(most * 1.05));
      mesh.geometry = d < this.fullRadius * SHAPE_MID ? this.geometries[0] : d < this.fullRadius * SHAPE_FAR ? this.geometries[1] : this.geometries[2];
    }
  }

  createMaterial() {
    const material = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    const uniforms = this.uniforms;
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform sampler2D uHeightMap;
          uniform float uFullRadius;
          uniform float uRadius;
          uniform float uPixelWiden;
          uniform float uPixelAngle;
          uniform sampler2D uHorizon;
          uniform vec2 uHorizonAz;
          uniform vec3 uSunDir;
          attribute vec4 aBlade;
          varying float vTrans;
          varying float vSheen;
          varying float vHeight;
          ${GROUND_GLSL}
          ${TERRAIN_HEIGHT_GLSL}
          ${WIND_GLSL}

          float hash1( vec2 p ) { return fract( sin( dot( p, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 ); }
          float realmSnow( vec2 p ) { float sn; realmAt( p, sn ); return clamp( sn, 0.0, 1.0 ); }`
        )
        .replace(
          '#include <beginnormal_vertex>',
          `
          // ---- Per-blade setup (shared by the normal and position code below).
          vec3 tileOrigin = modelMatrix[ 3 ].xyz;
          vec2 root = tileOrigin.xz + aBlade.xy;
          float tr = aBlade.w;                       // tuft random (shared by the tuft)
          float br = hash1( root );                  // per-blade random
          float br2 = fract( br * 31.17 + tr );
          float ground = terrainHeight( root );
          float onDisc = 0.0;
          float onLip = 0.0;
          vec4 gmask = groundMask( root );
          vec4 gn = groundNoise( root );

          // Local ground normal (0.6 m span): shades the carpet and culls blades
          // on faces too steep for turf; the baked texel is too coarse for that
          // at a one-cell cliff.
          float hL = terrainHeight( root - vec2( 0.6, 0.0 ) );
          float hR = terrainHeight( root + vec2( 0.6, 0.0 ) );
          float hD = terrainHeight( root - vec2( 0.0, 0.6 ) );
          float hU = terrainHeight( root + vec2( 0.0, 0.6 ) );
          vec3 groundN = onDisc > 0.5 ? vec3( 0.0, 1.0, 0.0 ) : normalize( vec3( hL - hR, 1.2, hD - hU ) );
          float dist = distance( vec3( root.x, ground, root.y ), cameraPosition );
          // Far off a blade is narrower than a pixel, so its dark root, bright
          // tip and own shade landed on pixels at random: a grainy speckle on
          // the hill that no MSAA (4x is the browser's most) could smooth out.
          // With distance the blades even out toward one turf tone instead.
          float farMix = smoothstep( 15.0, 70.0, dist );
          float kk = uFullRadius / max( dist, uFullRadius );
          float keep = max( ${this.keepFloor.toFixed(3)}, kk * kk * sqrt( kk ) );
          // Widened where they're thinnest, so the middle distance stays
          // covered without drawing more blades; and far off, never narrower
          // than ${MIN_BLADE_PX} pixels, with fewer of them to match (the same
          // share of ground covered, sqrt( keep )), then FAR_FILL times as
          // many on the far hill, so no turf shows between them.
          float widen = max( inversesqrt( keep ), uPixelAngle * dist * ${MIN_BLADE_PX.toFixed(2)} / ${BLADE_W.toFixed(3)} );
          float farFill = smoothstep( ${FAR_FILL_FROM.toFixed(1)}, ${FAR_FILL_TO.toFixed(1)}, dist );
          keep = min( 1.0, sqrt( keep ) / widen * ( 1.0 + ${(FAR_FILL - 1).toFixed(2)} * farFill ) );
          float thin = clamp( ( keep - aBlade.z ) / ( 0.3 * keep ), 0.0, 1.0 );
          float fade = 1.0 - smoothstep( uRadius * 0.85, uRadius, dist );

          // Tall lush patches, shorter dry patches, short at the verges.
          // (Where the mask still says grass, the earth is only worn, round a
          // structure or at a path's end, not a road: the blades grow over it.)
          float roadA = roadAmount( root, gmask.g ) * ( 1.0 - smoothstep( 0.7, 0.95, gmask.r ) );
          // Full blades right up to a road's edge, then none: tapering them
          // over the edge left a hairy fringe of stubs on bare turf.
          // Full height until the mask is nearly gone (it ramped from 0.12 to
          // 0.85, so along a plot's or a path's fading edge the ground was
          // already green turf while the blades were stubs: a bare green
          // strip, as if mown).
          // At a road's edge the sward breaks up rather than shrinking evenly
          // into a fringe of spikes: the edge wanders in and out in slow
          // bumps, and near it whole tufts drop out here and there, the rest
          // keeping most of their height.
          // (They hold on a little way onto the road, past where the ground's
          // green has faded out, so the last of them stand on bare earth.)
          float roadEdge = smoothstep( 0.2, 0.7, 1.0 - roadA + ( gn.x - 0.5 ) * 0.3 );
          float tuftKeep = step( 1.0 - roadEdge, fract( tr * 7.31 + 0.37 ) * 0.92 + 0.04 );
          // (Full out to near the sward's edge, thinning only over its last
          // stretch: thinning over the whole fading edge left a band of
          // sparse, short grass along every plot and path.)
          float density = onDisc > 0.5 ? 0.9 : smoothstep( 0.12, 0.38, max( gmask.r, roadVerge( gmask, roadA ) ) ) * mix( 0.6, 1.0, roadEdge ) * tuftKeep;
          // Nothing grows on cliff faces: thin out as the ground steepens.
          // Blades hold on until the ground is steep enough to be bare rock.
          density *= onDisc > 0.5 ? 1.0 : smoothstep( 0.5, 0.68, min( terrainSlope( root ), groundN.y ) );
          float lush = smoothstep( 0.3, 0.8, gn.y );
          {
            // Realm cover: below full cover the sward breaks into patches that
            // follow the lush noise, bare ground showing between them.
            float snowAmt;
            vec4 realm = realmAt( root, snowAmt );
            // The patch noise sits around 0.52 (quartiles 0.40 / 0.64), so a
            // threshold placed by quantile leaves roughly the realm's share of ground covered.
            float patchN = gn.z * 0.75 + gn.y * 0.25 + ( br - 0.5 ) * 0.04;
            float t = 0.52 + ( 0.5 - realm.a ) * 0.48;
            float cover = smoothstep( t - 0.03, t + 0.03, patchN );
            density *= mix( cover, 1.0, max( smoothstep( 0.9, 1.0, realm.a ), onLip ) );
          }
          float dryPatch = smoothstep( 0.62, 0.9, 1.0 - gn.x );
          float tall = 0.6 + 0.6 * lush - 0.3 * dryPatch;
          // Where the sward thins (its edges, a steepening slope, a realm's
          // patchy cover) whole tufts drop out and the rest stand near full
          // height: shrinking every blade with the density left a band of
          // short green stubble past the tall grass, a green fringe on the dirt.
          float present = step( fract( tr * 5.17 + 0.71 ) * 0.98 + 0.01, density );
          float bladeH = ( 0.42 + 0.22 * tr + 0.14 * br ) * tall * mix( 0.75, 1.0, density ) * present * thin * fade;
          // Far off, no tip rises more than SKY_MARGIN above the hill's
          // skyline (Grass.computeHorizon), so the crest stays a clean edge.
          {
            vec3 dv = vec3( root.x, ground, root.y ) - cameraPosition;
            float rr = length( dv.xz );
            float az = atan( dv.z, -dv.x );
            float sky = texture( uHorizon, vec2( ( az - uHorizonAz.x ) / ( uHorizonAz.y - uHorizonAz.x ), 0.5 ) ).r;
            float capH = max( 0.0, tan( sky + ${SKY_MARGIN} ) * rr - dv.y );
            bladeH = mix( bladeH, min( bladeH, capH ), smoothstep( 40.0, 80.0, dist ) );
          }
          float bladeW = ( 0.016 + 0.008 * br2 ) * widen * uPixelWiden * step( 0.02, bladeH );

          // Tuft lean: shared direction, per-blade spread; some blades stand, some lie over.
          float tuftYaw = tr * 6.2832 + ( br - 0.5 ) * 2.4;
          vec2 facing = vec2( cos( tuftYaw ), sin( tuftYaw ) );
          vec2 across = vec2( -facing.y, facing.x );
          float leanAmt = 0.12 + 0.22 * br2 * br2;

          // Wind: lean downwind under gust fronts, plus waves rolling across the field.
          // A little livelier than the bare wind (sheltered meadows were
          // almost still), but nowhere near the old everywhere-gale. (Raised
          // from 1.4 when the wallpaper's breeze was made lighter, so the
          // grass still leans and sways as much, only more slowly.)
          float w = windAt( root ) * 2.2 + 0.05;
          // Far off the field sways as one: each blade's own phase and
          // flutter fade out, so wide distant blades roll with the waves
          // instead of jittering against each other. (Their full lean stays;
          // the field-wide light and dark sweeps are added to their colour.)
          float calm = smoothstep( 25.0, 90.0, dist );
          // Waves roll across the field quickly where it's exposed, slowly
          // in shelter (two waves blended, so neither ever shears).
          float we = windExposure( root );
          float waveF = sin( dot( root, uWindDir ) * 0.22 - uWindTravel * 0.9 + tr * 2.0 * ( 1.0 - calm ) );
          float waveS = sin( dot( root, uWindDir ) * 0.16 - uWindTravelSlow * 0.7 + tr * 2.0 * ( 1.0 - calm ) );
          float wave = mix( waveS, waveF, we ) * 0.5 + 0.5;
          // How far the field leans here, for the far blades' group shading.
          float sweep = w * ( 0.25 + 0.55 * wave );
          // And broad sweeps for the distant hill: long bands (~85 m apart),
          // bent by soft noise into gust-shaped patches, rolling the way the
          // wind blows at its speed, stronger where and when it blows harder.
          float bigPhase = ( dot( root, uWindDir ) - uWindTravel ) * 0.074 + texture( uNoise, root * 0.0045 + 0.37 ).g * 4.0;
          float big = sin( bigPhase ) * clamp( w * 1.3, 0.35, 1.0 );
          // A passing gust front (Wind.updateGust) lays the grass over, near
          // and far, and the swath shows lighter where it presses.
          float gust = gustAt( root );
          // (Each blade's own flutter, a slow sway every 4-7 s: the game's
          // 2-3 s flicker read as frantic on a still view.)
          float flutter = sin( uTime * ( 0.9 + br * 0.6 ) + br * 6.28 + dot( root, uWindDir ) * 0.6 ) * 0.5 * ( 1.0 - calm );
          vec2 bend = facing * leanAmt;
          bend += uWindDir * ( w * ( 0.25 + 0.55 * wave ) + flutter * ( 0.03 + 0.1 * w ) );
          float blen = min( length( bend ), 1.6 );
          float keepLen = 1.0;

          // Blade curve: p(t) = root + up * t * H * (1 - c t^2) + bend * t^2 * H
          // Toward the single-triangle tiles the rows below the point slide
          // down to the root, so the blade is that triangle before its tile
          // changes shape (SHAPE_EASE..SHAPE_FAR).
          float taper = smoothstep( uFullRadius * ${SHAPE_EASE.toFixed(1)}, uFullRadius * ${SHAPE_FAR.toFixed(1)}, dist );
          float hy0 = position.y < 0.99 ? position.y * ( 1.0 - taper ) : 1.0;
          float curl = 0.12 + 0.3 * blen;
          vec3 up = vec3( 0.0, 1.0, 0.0 );
          vec3 bend3 = vec3( bend.x, 0.0, bend.y );
          vec3 tangent = up * ( 1.0 - 3.0 * curl * hy0 * hy0 ) + bend3 * ( 2.0 * hy0 );
          vec3 side3 = vec3( across.x, 0.0, across.y );
          vec3 bladeN = normalize( cross( side3, tangent ) );
          // Keep the face normal pointing up, but turn it over smoothly: a hard
          // flip as a blade swayed through upright switched it between lit and
          // shaded in one frame, so single blades twinkled dark and light.
          // Near upright it fades out, leaving the ground's normal to shade it.
          bladeN *= clamp( dot( bladeN, up ) * 5.0, -1.0, 1.0 );
          // The field shades like a soft carpet: mostly the ground's own normal,
          // a little blade shape, and a curl across the blade so it isn't a flat strip.
          vec3 objectNormal = normalize( mix( bladeN, groundN, mix( 0.62, 0.9, farMix ) ) + side3 * ( position.x * 0.35 * ( 1.0 - farMix ) ) );
          #ifdef USE_TANGENT
            vec3 objectTangent = vec3( tangent.xyz );
          #endif`
        )
        .replace(
          '#include <begin_vertex>',
          `float hy = hy0;
          // Width tapers to a rounded tip.
          // Width: nearly constant, tapering only near the tip.
          float wprof = 1.0 - smoothstep( 0.55, 1.0, hy ) * 0.9;
          // Wildflowers grow as clumps: in the lusher sweeps a few tufts flower,
          // and most blades of such a tuft carry a small head at its own height,
          // all in the tuft's colour family (daisies, buttercups, cornflowers,
          // clover, the odd poppy). The blade mesh is two or three quad rows and
          // a point: the head is the top row spread a little, with the point
          // pulled down into a short rounded cap.
          float flowerPatch = smoothstep( 0.52, 0.72, texture( uNoise, root * 0.045 + 0.61 ).r );
          float flowerTuft = step( fract( tr * 13.7 + 0.31 ), 0.03 * flowerPatch ) * step( 0.45, density );
          float isFlower = flowerTuft * step( br2, 0.72 ) * ( 1.0 - realmSnow( root ) ); // nothing flowers in the snow
          wprof = mix( wprof, 0.3 + 1.7 * smoothstep( 0.4, 0.5, hy ), isFlower );
          bladeH *= 1.0 + ( 0.12 + 0.3 * br ) * isFlower;
          float hyP = mix( hy, min( hy, 0.667 + ( hy - 0.667 ) * 0.3 ), isFlower );
          vec3 world = vec3( root.x, ground - 0.02, root.y );
          world += up * ( hyP * bladeH * keepLen * ( 1.0 - curl * hyP * hyP ) );
          world += bend3 * ( hyP * hyP * bladeH * keepLen );
          world.xz += across * ( position.x * bladeW * wprof );
          vec3 transformed = world - tileOrigin;
          vHeight = hy;

          // Sun through the blade when looking toward the sun; sheen on the tips.
          vec3 viewDir = normalize( world - cameraPosition );
          vTrans = pow( max( dot( viewDir, uSunDir ), 0.0 ), 6.0 ) * hy * hy;
          vec3 halfV = normalize( uSunDir - viewDir );
          vec3 wn = normalize( mix( bladeN, groundN, 0.5 ) );
          vSheen = pow( max( dot( wn, halfV ), 0.0 ), 30.0 ) * hy * hy * ( 1.0 - farMix );

          // Colour: dark occluded base to a pale, slightly yellow tip; some straw.
          vec3 base = meadowColor( root, gn );
          float dry = step( 0.985 - dryPatch * 0.25, br ) * density;
          vec3 tip = mix( base * vec3( 1.08, 1.1, 0.92 ), vec3( 0.62, 0.72, 0.4 ), 0.18 + 0.16 * br2 );
          // Each tuft a little lighter or darker; roots in shadow.
          float tuftTone = mix( 0.78 + 0.3 * tr, 0.93, farMix * 0.8 );
          vec3 rootCol = base * mix( 0.38, 0.8, farMix );
          vec3 col = mix( rootCol, tip * tuftTone, smoothstep( 0.0, 0.9, hy ) );
          col = mix( col, mix( vec3( 0.25, 0.2, 0.08 ), vec3( 0.62, 0.52, 0.28 ), hy ), dry );
          {
            float fh = fract( tr * 5.13 + 0.17 ); // one family per clump
            vec3 fcol = fh < 0.2 ? vec3( 0.84, 0.8, 0.68 ) : fh < 0.48 ? vec3( 0.9, 0.7, 0.16 ) : fh < 0.74 ? vec3( 0.42, 0.36, 0.8 ) : fh < 0.93 ? vec3( 0.8, 0.38, 0.52 ) : vec3( 0.75, 0.16, 0.12 );
            fcol *= 0.9 + 0.2 * br;
            col = mix( col, fcol, isFlower * smoothstep( 0.4, 0.5, hy ) );
          }
          vColor.rgb = col * ( 0.96 + 0.08 * br ) * realmGrassTint( root );
          // Olive rather than lime: ease the saturation toward a warm grey.
          { float gl = dot( vColor.rgb, vec3( 0.3, 0.59, 0.11 ) ); vColor.rgb = mix( vColor.rgb, vec3( gl ) * vec3( 1.06, 1.0, 0.8 ), 0.15 ); }
          // From afar you can't see a blade sway, only the field go lighter
          // where a wave lays it over and darker where it stands back up: the
          // same waves, as group light and dark sweeps rolling over the hill.
          // (Centred on the usual breeze, so on average the colour holds.)
          vColor.rgb *= mix( 1.0, clamp( 1.0 + 0.45 * ( sweep - 0.34 ) + 0.55 * big, 0.55, 1.5 ), calm );
          vColor.rgb *= 1.0 + 0.22 * gust;
`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform vec3 uSunColor;
          varying float vTrans;
          varying float vSheen;
          varying float vHeight;`
        )
        // Light both faces the same way; a flipped normal would turn back faces black.
        .replace(
          '#include <normal_fragment_begin>',
          THREE.ShaderChunk.normal_fragment_begin.replace('gl_FrontFacing ? 1.0 : - 1.0', '1.0')
        )
        .replace(
          '#include <opaque_fragment>',
          `outgoingLight += uSunColor * ( diffuseColor.rgb * vTrans * 0.7 + vec3( 0.9, 0.92, 0.7 ) * vSheen * 0.05 );
          // Grass never blooms (only the sun and bright cloud edges should): a
          // white flower lit through by a low sun could reach the threshold.
          outgoingLight = min( outgoingLight, vec3( 2.5 ) );
          #include <opaque_fragment>`
        );
    };
    return material;
  }
}
