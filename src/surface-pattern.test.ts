import { readPresetSettings, DEFAULT_PRESET } from "./presets.ts";
import { surfaceSliceField } from "./surface-pattern.ts";
import { check, done } from "./test-kit.ts";

check("speed auto sends nothing", Object.keys(surfaceSliceField("auto", "single", "speed")).length === 0);
check("a blend auto sends nothing", Object.keys(surfaceSliceField("auto", "byLayer", "toughness")).length === 0);
check("toughness auto blesses monotonic", surfaceSliceField("auto", "single", "toughness").topSurfacePattern === "monotonic");
check("an explicit rectilinear stays off the request", Object.keys(surfaceSliceField("rectilinear", "single", "toughness")).length === 0);
check("concentric is sent as named", surfaceSliceField("concentric", "single", "speed").topSurfacePattern === "concentric");

const { topSurfacePattern: _later, ...old } = DEFAULT_PRESET;
const opened = readPresetSettings(old);
check("a file from before the pattern reads as auto", opened?.topSurfacePattern === "auto");

done("surface pattern: auto blesses toughness, rectilinear stays off the request");
