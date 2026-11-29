import { drawTwilightStreetWalkers } from './twilight-street-walkers';
import type { CustomCanvasDrawFn } from './types';

/**
 * Explicit static registry of deterministic Canvas2D VFX actor scripts.
 * Avoids Vite-only import.meta.glob so pure Node unit tests (depthPipeline.test.ts)
 * can import and validate script IDs directly without a Vite runtime.
 */
export const CUSTOM_CANVAS_SCRIPTS: Readonly<Record<string, CustomCanvasDrawFn>> = {
  'twilight-street-walkers': drawTwilightStreetWalkers,
};

export function getCustomCanvasScript(scriptId: string): CustomCanvasDrawFn | null {
  return CUSTOM_CANVAS_SCRIPTS[scriptId] ?? null;
}

export function listCustomCanvasScriptIds(): string[] {
  return Object.keys(CUSTOM_CANVAS_SCRIPTS);
}
