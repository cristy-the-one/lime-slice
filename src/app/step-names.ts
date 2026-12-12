import type { PlateObject } from "../plate.ts";
import { StepNames } from "../step-name.ts";

// The app copies a plate object when its pose changes, retaining the mesh buffer.
export const stepNames = new StepNames<PlateObject>(part => part.bytes);
