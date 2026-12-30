# Stand-in rider

OpenPack's own rider and bike are not in the public source. The game uses this one, made of simple shapes, when `cyclist/cyclist-animation-suite.glb` is missing. It pedals, stands, takes the drops and wears the kit and bike colours.

Change the numbers in `bin/stand-in-rider.ts` and rebuild it:

```sh
bun bin/stand-in-rider.ts
bun test src/client/scene/standInRider.test.ts
```

To use your own model, put it at `cyclist/cyclist-animation-suite.glb` with its masks in `cyclist/appearance/`. Keep the node, material and clip names of the stand-in. See it at `/animation-lab`.
