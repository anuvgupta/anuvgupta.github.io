// The turf under the distant grass, in the blades' own colour. The terrain's
// material lights differently from the blades (it takes the sky's
// environment light; they take the sun through them), so its turf never
// matched them: brown between the blades at sunset, where a gap showed.
// This is the terrain's own mesh drawn a second time, in the blades'
// material (Lambert) and their average colour, so whatever shows between
// far blades is the field's colour at any hour. It only fills in behind the
// blades; they are all still drawn.
import * as THREE from 'three';
import { GROUND_GLSL } from './murk/ground.js';
import { WIND_GLSL } from './murk/Wind.js';
import { TERRAIN_HEIGHT_GLSL } from './terrain.js';

// Metres from the viewer. Close by, the ground between blades is the turf's
// own thatch (TerrainMaterial); this comes in past that, where blades thin
// out, and fades away past the hill, before the far ranges.
const TURF_IN = [22, 45];
const TURF_OUT = [350, 600];
// A far blade's brightness against its tip colour, averaged over the part
// of it you see: set so this layer alone comes out the blade-covered
// hill's colour (within about 5% from sunrise to night, a shade darker).
const BLADE_AVERAGE = 0.94;
// How much of this layer lies over the terrain's own turf. Short of all of
// it, so the ground keeps some of its own colour (the sky's light on it)
// and sits between the two.
const TURF_COVER = 0.7;

export function createTurf({ geometry, terrain, noise, wind, sun }) {
  const material = new THREE.MeshLambertMaterial({ transparent: true, depthWrite: false });
  // Drawn exactly over the terrain (the same mesh): pulled a hair toward the
  // viewer so the depth test never flickers between the two. It writes no
  // depth, so the atmosphere pass's silhouette smoothing is unaffected.
  material.polygonOffset = true;
  material.polygonOffsetFactor = -1;
  material.polygonOffsetUnits = -1;
  const uniforms = {
    uNoise: { value: noise },
    uHeightMap: { value: terrain.heightTexture },
    uSunDir: { value: sun.direction },
    uSunColor: { value: sun.color },
    ...wind.uniforms,
  };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vWPos;`)
      .replace('#include <project_vertex>', `#include <project_vertex>\nvWPos = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vWPos;
        uniform sampler2D uHeightMap;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        ${GROUND_GLSL}
        ${TERRAIN_HEIGHT_GLSL}
        ${WIND_GLSL}
        vec3 turfN;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec2 p = vWPos.xz;
        float vd = distance( vWPos, cameraPosition );
        // The ground's normal as the blades take it (Grass.js), and the same
        // slope cull, so this lies only where blades grow.
        float hL = terrainHeight( p - vec2( 0.6, 0.0 ) );
        float hR = terrainHeight( p + vec2( 0.6, 0.0 ) );
        float hD = terrainHeight( p - vec2( 0.0, 0.6 ) );
        float hU = terrainHeight( p + vec2( 0.0, 0.6 ) );
        turfN = normalize( vec3( hL - hR, 1.2, hD - hU ) );
        float grows = smoothstep( 0.5, 0.68, min( terrainSlope( p ), turfN.y ) );
        // A blade's colour as Grass.js makes it, for the average blade
        // (its randoms at their means), averaged up its length.
        float farMix = smoothstep( 15.0, 70.0, vd );
        vec3 base = meadowColor( p, groundNoise( p ) );
        vec3 tip = mix( base * vec3( 1.08, 1.1, 0.92 ), vec3( 0.62, 0.72, 0.4 ), 0.26 );
        vec3 col = mix( base * mix( 0.38, 0.8, farMix ), tip * 0.93, 0.7 ) * realmGrassTint( p ) * ${BLADE_AVERAGE.toFixed(2)};
        { float gl = dot( col, vec3( 0.3, 0.59, 0.11 ) ); col = mix( col, vec3( gl ) * vec3( 1.06, 1.0, 0.8 ), 0.15 ); }
        // The far blades' group shading (Grass.js): the field's waves and
        // broad wind sweeps as lighter and darker tones, and a passing gust.
        {
          float w = windAt( p ) * 2.2 + 0.05;
          float calm = smoothstep( 25.0, 90.0, vd );
          float waveF = sin( dot( p, uWindDir ) * 0.22 - uWindTravel * 0.9 );
          float waveS = sin( dot( p, uWindDir ) * 0.16 - uWindTravelSlow * 0.7 );
          float wave = mix( waveS, waveF, windExposure( p ) ) * 0.5 + 0.5;
          float sweep = w * ( 0.25 + 0.55 * wave );
          float bigPhase = ( dot( p, uWindDir ) - uWindTravel ) * 0.074 + texture( uNoise, p * 0.0045 + 0.37 ).g * 4.0;
          float big = sin( bigPhase ) * clamp( w * 1.3, 0.35, 1.0 );
          col *= mix( 1.0, clamp( 1.0 + 0.45 * ( sweep - 0.34 ) + 0.55 * big, 0.55, 1.5 ), calm );
          col *= 1.0 + 0.22 * gustAt( p );
        }
        diffuseColor.rgb = col;
        diffuseColor.a = smoothstep( ${TURF_IN[0].toFixed(1)}, ${TURF_IN[1].toFixed(1)}, vd )
          * ( 1.0 - smoothstep( ${TURF_OUT[0].toFixed(1)}, ${TURF_OUT[1].toFixed(1)}, vd ) ) * grows * ${TURF_COVER.toFixed(2)};
        if ( diffuseColor.a < 0.002 ) discard;`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        normal = normalize( ( viewMatrix * vec4( turfN, 0.0 ) ).xyz );`
      )
      .replace(
        '#include <opaque_fragment>',
        `// The sun through the blades when looking toward it, as on a blade
        // (Grass.js), averaged up its length; and no brighter than grass
        // ever gets, so it never blooms.
        vec3 viewDir = normalize( vWPos - cameraPosition );
        float trans = pow( max( dot( viewDir, uSunDir ), 0.0 ), 6.0 ) * 0.38;
        outgoingLight += uSunColor * diffuseColor.rgb * trans * 0.7;
        outgoingLight = min( outgoingLight, vec3( 2.5 ) );
        #include <opaque_fragment>`
      );
  };
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'turf';
  mesh.matrixAutoUpdate = false;
  mesh.renderOrder = 1;
  return mesh;
}
