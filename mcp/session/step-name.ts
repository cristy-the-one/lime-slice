import { StepNames } from "../../src/step-name.ts";
import type { PlateObject } from "./shared.ts";

export const stepNames = new StepNames<PlateObject>(part => part);
