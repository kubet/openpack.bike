// The OpenPack wordmark (logoPaths.ts), sized by its height; the width follows.
import { LOGO_HEIGHT, LOGO_OPEN, LOGO_PACK, LOGO_VIEWBOX, LOGO_WIDTH } from "./logoPaths";

export function Logo({ height, className }: { height: number; className?: string }) {
  return <svg className={className} viewBox={LOGO_VIEWBOX} height={height} width={Math.round(height * LOGO_WIDTH / LOGO_HEIGHT * 10) / 10} role="img" aria-label="OpenPack">
    <path fill={LOGO_OPEN.fill} d={LOGO_OPEN.d} />
    <path fill={LOGO_PACK.fill} d={LOGO_PACK.d} />
  </svg>;
}
