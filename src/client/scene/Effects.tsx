// Post-process stack. Sits inside the Canvas. Order matters:
//
//   1. SMAA — antialias the rendered frame.
//   2. BrightnessContrast — small contrast lift, no brightness shift.
//   3. Vignette — gentle corner darken, keeps focus on the road ahead.
//   4. ToneMapping(ACES_FILMIC) — matches R3F's prior renderer-side default
//      so the overall image temperature/contrast stays familiar. AgX is
//      more modern but reads as "muted" against the audience's
//      ACES-trained expectations.
//
// No bloom: at threshold 0.9 it changed almost nothing on screen but cost about 10 ms of
// GPU per frame at 1.5× render scale (large mip-blur kernel). Total cost on M1 ≈ +0.8-1.2 ms. The Canvas has `flat` so the renderer's
// own tone mapping is disabled — the composer is the single source of
// truth for tone mapping.

import {
  EffectComposer,
  EffectComposerContext,
  Vignette,
  BrightnessContrast,
  HueSaturation,
  ToneMapping,
  wrapEffect,
} from "@react-three/postprocessing";
import { useContext,useEffect } from "react";
import { useThree } from "@react-three/fiber";
import { BlendFunction, EffectAttribute, SMAAEffect, ToneMappingMode } from "postprocessing";

/** SMAA on colour alone. The stock effect declares depth for its predication mode (off here), which
 *  made the composer keep a second full-size depth-stencil target and blit into it after every
 *  frame; that blit always failed (GL_INVALID_OPERATION): three r169 gives the composer's cloned
 *  depth texture the same GL image as the one it copies from. */
class ColorSMAAEffect extends SMAAEffect {
  constructor(options?: ConstructorParameters<typeof SMAAEffect>[0]) { super(options); this.setAttributes(EffectAttribute.CONVOLUTION); }
}
const SMAA = wrapEffect(ColorSMAAEffect);

export function Effects() {
  return (
    // Stencil: terrain chunks mark their pixels for the distant landscape (RealHorizon).
    <EffectComposer multisampling={0} stencilBuffer>
      <ComposerResolution />
      <SMAA />
      <BrightnessContrast brightness={0.0} contrast={0.08} />
      {/* A little more colour: the sky, foliage and water carry the low-poly look. */}
      <HueSaturation saturation={0.08} />
      <Vignette offset={0.3} darkness={0.32} blendFunction={BlendFunction.NORMAL} />
      <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
    </EffectComposer>
  );
}

// The composer library watches CSS size, but not R3F's separate pixel-ratio
// setting. Resize its internal targets too, otherwise Auto only scales the canvas.
function ComposerResolution(){
  const {composer}=useContext(EffectComposerContext);
  const size=useThree(s=>s.size),dpr=useThree(s=>s.viewport.dpr);
  useEffect(()=>{composer.setSize(size.width,size.height);},[composer,size,dpr]);
  return null;
}
